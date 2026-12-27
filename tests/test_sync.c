#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "scoring.h"
#include "storage.h"
#include "sync.h"

#define MOCK_MAX_KEYS 64

typedef struct {
  bool used;
  uint32_t key;
  size_t size;
  uint8_t data[STORAGE_MAX_KEY_BYTES];
} MockKeySlot;

typedef struct {
  MockKeySlot slots[MOCK_MAX_KEYS];
} MockFlash;

static MockKeySlot *mock_find(MockFlash *flash, uint32_t key) {
  for (size_t i = 0; i < MOCK_MAX_KEYS; i++) {
    if (flash->slots[i].used && flash->slots[i].key == key) {
      return &flash->slots[i];
    }
  }
  return NULL;
}

static bool mock_exists(uint32_t key, void *ctx) {
  return mock_find((MockFlash *)ctx, key) != NULL;
}

static int mock_get_size(uint32_t key, void *ctx) {
  MockKeySlot *slot = mock_find((MockFlash *)ctx, key);
  return slot ? (int)slot->size : -9;
}

static int mock_read_data(uint32_t key, void *buf, size_t buf_size, void *ctx) {
  MockKeySlot *slot = mock_find((MockFlash *)ctx, key);
  if (!slot) {
    return -9;
  }
  size_t n = slot->size < buf_size ? slot->size : buf_size;
  memcpy(buf, slot->data, n);
  return (int)n;
}

static int mock_write_data(uint32_t key, const void *data, size_t size, void *ctx) {
  MockFlash *flash = (MockFlash *)ctx;
  if (!data || size == 0 || size > STORAGE_MAX_KEY_BYTES) {
    return -4;
  }
  MockKeySlot *slot = mock_find(flash, key);
  if (!slot) {
    for (size_t i = 0; i < MOCK_MAX_KEYS; i++) {
      if (!flash->slots[i].used) {
        slot = &flash->slots[i];
        slot->used = true;
        slot->key = key;
        break;
      }
    }
  }
  if (!slot) {
    return -6;
  }
  memcpy(slot->data, data, size);
  slot->size = size;
  return (int)size;
}

static int mock_delete_key(uint32_t key, void *ctx) {
  MockFlash *flash = (MockFlash *)ctx;
  MockKeySlot *slot = mock_find(flash, key);
  if (!slot) {
    return -9;
  }
  memset(slot, 0, sizeof(*slot));
  return 1;
}

static StorageBackend make_flash_backend(MockFlash *flash) {
  return (StorageBackend) {
    .exists = mock_exists,
    .get_size = mock_get_size,
    .read_data = mock_read_data,
    .write_data = mock_write_data,
    .delete_key = mock_delete_key,
    .ctx = flash
  };
}

typedef struct {
  bool connected;
  bool fail_next_send;
  int send_calls;
  MatchRecord sent_records[16];
  int timeout_armed_count;
  int timeout_cancelled_count;
  uint32_t last_timeout_ms;
  int state_change_calls;
  uint8_t last_pending_count;
  SyncState last_state;
} MockTransport;

static bool transport_is_connected(void *ctx) {
  return ((MockTransport *)ctx)->connected;
}

static bool transport_send_match(const MatchRecord *record, void *ctx) {
  MockTransport *t = (MockTransport *)ctx;
  if (t->fail_next_send) {
    t->fail_next_send = false;
    return false;
  }
  if (t->send_calls < 16) {
    t->sent_records[t->send_calls] = *record;
  }
  t->send_calls++;
  return true;
}

static void transport_arm_timeout(uint32_t delay_ms, void *ctx) {
  MockTransport *t = (MockTransport *)ctx;
  t->timeout_armed_count++;
  t->last_timeout_ms = delay_ms;
}

static void transport_cancel_timeout(void *ctx) {
  MockTransport *t = (MockTransport *)ctx;
  t->timeout_cancelled_count++;
}

static void transport_on_state_changed(uint8_t pending_count, SyncState state, void *ctx) {
  MockTransport *t = (MockTransport *)ctx;
  t->state_change_calls++;
  t->last_pending_count = pending_count;
  t->last_state = state;
}

static SyncTransport make_transport(MockTransport *t) {
  return (SyncTransport) {
    .is_connected = transport_is_connected,
    .send_match = transport_send_match,
    .arm_timeout = transport_arm_timeout,
    .cancel_timeout = transport_cancel_timeout,
    .on_state_changed = transport_on_state_changed,
    .ctx = t
  };
}

static uint32_t enqueue_sample_match(StorageStore *store, uint32_t start_ts,
                                     uint16_t num_points, MatchStatus status) {
  ActiveMatchLog log;
  DerivedMatchState state;
  uint32_t id = storage_next_match_id(store, start_ts);
  scoring_log_init(&log, id, start_ts, FORMAT_BEST_OF_3, DEUCE_GOLDEN_POINT);
  scoring_replay(&log, &state);
  for (uint16_t i = 0; i < num_points; i++) {
    PointMilestone ms = MILESTONE_NONE;
    PointOutcome o = (PointOutcome)(i % OUTCOME_COUNT);
    scoring_record_point(&log, &state, o, &ms);
  }
  StorageResult res = storage_queue_enqueue(store, &log, status, start_ts + 600, false);
  assert(res == STORAGE_OK);
  return id;
}

static void test_flush_waits_for_explicit_ack_and_drains_fifo(void) {
  MockFlash flash;
  memset(&flash, 0, sizeof(flash));
  StorageBackend sb = make_flash_backend(&flash);
  StorageStore store;
  storage_init(&store, &sb);

  uint32_t id1 = enqueue_sample_match(&store, 1700000100U, 4, STATUS_INCOMPLETE);
  uint32_t id2 = enqueue_sample_match(&store, 1700000900U, 6, STATUS_COMPLETED);
  assert(storage_queue_count(&store) == 2);

  MockTransport mt;
  memset(&mt, 0, sizeof(mt));
  mt.connected = true;
  SyncTransport tr = make_transport(&mt);
  SyncManager mgr;
  sync_init(&mgr, &store, &tr);

  /* First flush sends oldest match only */
  assert(sync_flush(&mgr) == true);
  assert(sync_is_in_flight(&mgr) == true);
  assert(mt.send_calls == 1);
  assert(mt.sent_records[0].match_id == id1);
  assert(mt.sent_records[0].history_len == 4);
  assert(mt.timeout_armed_count == 1);

  /* Duplicate flush while in-flight is a no-op */
  assert(sync_flush(&mgr) == false);
  assert(mt.send_calls == 1);

  /* BLE outbox_sent alone MUST NOT remove the match from flash */
  sync_on_outbox_sent(&mgr);
  assert(storage_queue_count(&store) == 2);
  assert(sync_is_in_flight(&mgr) == true);

  /* Mismatched ACK_MATCH_ID MUST NOT remove in-flight match */
  assert(sync_on_ack_received(&mgr, 999999U) == false);
  assert(storage_queue_count(&store) == 2);
  assert(sync_is_in_flight(&mgr) == true);

  /* Explicit ACK for id1 removes id1 and immediately flushes id2 */
  assert(sync_on_ack_received(&mgr, id1) == true);
  assert(storage_queue_count(&store) == 1);
  assert(mt.send_calls == 2);
  assert(mt.sent_records[1].match_id == id2);
  assert(mt.sent_records[1].history_len == 6);
  assert(sync_is_in_flight(&mgr) == true);

  /* Explicit ACK for id2 empties queue and returns to idle */
  assert(sync_on_ack_received(&mgr, id2) == true);
  assert(storage_queue_count(&store) == 0);
  assert(sync_is_in_flight(&mgr) == false);
  assert(sync_pending_count(&mgr) == 0);
  assert(mt.last_pending_count == 0);
  assert(mt.last_state == SYNC_IDLE);
  printf("PASS test_flush_waits_for_explicit_ack_and_drains_fifo\n");
}

static void test_failure_and_timeout_retain_record_in_flash(void) {
  MockFlash flash;
  memset(&flash, 0, sizeof(flash));
  StorageBackend sb = make_flash_backend(&flash);
  StorageStore store;
  storage_init(&store, &sb);

  uint32_t id1 = enqueue_sample_match(&store, 1700001000U, 5, STATUS_INCOMPLETE);

  MockTransport mt;
  memset(&mt, 0, sizeof(mt));
  mt.connected = true;
  mt.fail_next_send = true;
  SyncTransport tr = make_transport(&mt);
  SyncManager mgr;
  sync_init(&mgr, &store, &tr);

  /* Immediate outbox begin/send failure retains record */
  assert(sync_flush(&mgr) == false);
  assert(storage_queue_count(&store) == 1);
  assert(sync_is_in_flight(&mgr) == false);
  assert(mgr.last_result == SYNC_RESULT_SEND_FAILED);

  /* Second attempt succeeds sending, then async outbox_failed arrives */
  assert(sync_flush(&mgr) == true);
  assert(mt.send_calls == 1);
  sync_on_outbox_failed(&mgr);
  assert(storage_queue_count(&store) == 1);
  assert(sync_is_in_flight(&mgr) == false);
  assert(mgr.last_result == SYNC_RESULT_SEND_FAILED);

  /* Third attempt sends, then ACK never arrives -> timeout retains record */
  assert(sync_flush(&mgr) == true);
  assert(mt.send_calls == 2);
  sync_on_outbox_sent(&mgr);
  sync_on_ack_timeout(&mgr);
  assert(storage_queue_count(&store) == 1);
  assert(sync_is_in_flight(&mgr) == false);
  assert(mgr.last_result == SYNC_RESULT_ACK_TIMEOUT);

  /* Fourth attempt retries and receives ACK -> now cleared */
  assert(sync_flush(&mgr) == true);
  assert(mt.send_calls == 3);
  assert(sync_on_ack_received(&mgr, id1) == true);
  assert(storage_queue_count(&store) == 0);
  assert(mgr.last_result == SYNC_RESULT_OK);
  printf("PASS test_failure_and_timeout_retain_record_in_flash\n");
}

static void test_offline_reconnect_and_pkjs_ready_auto_flush(void) {
  MockFlash flash;
  memset(&flash, 0, sizeof(flash));
  StorageBackend sb = make_flash_backend(&flash);
  StorageStore store;
  storage_init(&store, &sb);

  uint32_t id1 = enqueue_sample_match(&store, 1700002000U, 8, STATUS_OPEN_ENDED);

  MockTransport mt;
  memset(&mt, 0, sizeof(mt));
  mt.connected = false;
  SyncTransport tr = make_transport(&mt);
  SyncManager mgr;
  sync_init(&mgr, &store, &tr);

  /* Disconnected flush does not send and retains record */
  assert(sync_flush(&mgr) == false);
  assert(mt.send_calls == 0);
  assert(storage_queue_count(&store) == 1);
  assert(mgr.last_result == SYNC_RESULT_OFFLINE);

  /* Phone reconnects -> automatically flushes */
  mt.connected = true;
  sync_on_connection_changed(&mgr, true);
  assert(mt.send_calls == 1);
  assert(mt.sent_records[0].match_id == id1);
  assert(sync_is_in_flight(&mgr) == true);

  /* Disconnect mid-flight -> clears in-flight and retains record */
  mt.connected = false;
  sync_on_connection_changed(&mgr, false);
  assert(sync_is_in_flight(&mgr) == false);
  assert(storage_queue_count(&store) == 1);

  /* PKJS_READY arrives after reconnect -> flushes even if previously un-ACKed */
  mt.connected = true;
  sync_on_pkjs_ready(&mgr);
  assert(mt.send_calls == 2);
  assert(sync_is_in_flight(&mgr) == true);

  /* Late PKJS_READY while still un-ACKed re-sends cleanly */
  sync_on_pkjs_ready(&mgr);
  assert(mt.send_calls == 3);
  assert(sync_on_ack_received(&mgr, id1) == true);
  assert(storage_queue_count(&store) == 0);
  printf("PASS test_offline_reconnect_and_pkjs_ready_auto_flush\n");
}

int main(void) {
  test_flush_waits_for_explicit_ack_and_drains_fifo();
  test_failure_and_timeout_retain_record_in_flash();
  test_offline_reconnect_and_pkjs_ready_auto_flush();
  printf("\nC sync tests: 3 passed, 0 failed\n");
  return 0;
}
