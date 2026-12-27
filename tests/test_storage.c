#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "scoring.h"
#include "storage.h"

/*
 * Faithful Pebble Persistent Storage fake:
 * - Enforces PERSIST_DATA_MAX_LENGTH == 256 bytes per key
 * - Enforces total app persist capacity (4096 bytes)
 * - Tracks max key write size observed and live key count
 */
#define MOCK_MAX_KEYS 64
#define MOCK_TOTAL_CAPACITY 4096U

typedef struct {
  bool used;
  uint32_t key;
  size_t size;
  uint8_t data[STORAGE_MAX_KEY_BYTES];
} MockKeySlot;

typedef struct {
  MockKeySlot slots[MOCK_MAX_KEYS];
  size_t max_write_seen;
  size_t total_bytes_used;
  size_t live_key_count;
} MockFlash;

static void mock_flash_init(MockFlash *flash) {
  memset(flash, 0, sizeof(*flash));
}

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
  return slot ? (int)slot->size : -9; /* E_DOES_NOT_EXIST */
}

static int mock_read_data(uint32_t key, void *buf, size_t buf_size, void *ctx) {
  MockKeySlot *slot = mock_find((MockFlash *)ctx, key);
  if (!slot) {
    return -9; /* E_DOES_NOT_EXIST */
  }
  size_t n = slot->size < buf_size ? slot->size : buf_size;
  memcpy(buf, slot->data, n);
  return (int)n;
}

static int mock_write_data(uint32_t key, const void *data, size_t size, void *ctx) {
  MockFlash *flash = (MockFlash *)ctx;
  if (!data || size == 0 || size > STORAGE_MAX_KEY_BYTES) {
    return -4; /* E_INVALID_ARGUMENT */
  }
  if (size > flash->max_write_seen) {
    flash->max_write_seen = size;
  }

  MockKeySlot *slot = mock_find(flash, key);
  size_t old_size = slot ? slot->size : 0;
  if (flash->total_bytes_used - old_size + size > MOCK_TOTAL_CAPACITY) {
    return -6; /* E_OUT_OF_STORAGE */
  }

  if (!slot) {
    for (size_t i = 0; i < MOCK_MAX_KEYS; i++) {
      if (!flash->slots[i].used) {
        slot = &flash->slots[i];
        slot->used = true;
        slot->key = key;
        flash->live_key_count++;
        break;
      }
    }
  }
  if (!slot) {
    return -6;
  }

  memcpy(slot->data, data, size);
  flash->total_bytes_used = flash->total_bytes_used - old_size + size;
  slot->size = size;
  return (int)size;
}

static int mock_delete_key(uint32_t key, void *ctx) {
  MockFlash *flash = (MockFlash *)ctx;
  MockKeySlot *slot = mock_find(flash, key);
  if (!slot) {
    return -9;
  }
  flash->total_bytes_used -= slot->size;
  flash->live_key_count--;
  memset(slot, 0, sizeof(*slot));
  return 1; /* S_TRUE */
}

static StorageBackend mock_make_backend(MockFlash *flash) {
  return (StorageBackend) {
    .exists = mock_exists,
    .get_size = mock_get_size,
    .read_data = mock_read_data,
    .write_data = mock_write_data,
    .delete_key = mock_delete_key,
    .ctx = flash
  };
}

static void test_settings_defaults_and_roundtrip(void) {
  MockFlash flash;
  mock_flash_init(&flash);
  StorageBackend backend = mock_make_backend(&flash);

  StorageStore store;
  storage_init(&store, &backend);

  /* Fresh flash: load returns false and populates canonical defaults */
  WatchSettings loaded;
  assert(!storage_load_settings(&store, &loaded));
  assert(loaded.default_format == FORMAT_BEST_OF_3);
  assert(loaded.default_deuce_rule == DEUCE_GOLDEN_POINT);
  assert(loaded.haptics_enabled == true);
  assert(loaded.button_map[GESTURE_UP_SINGLE] == OUTCOME_ME_WINNER);
  assert(loaded.button_map[GESTURE_DOWN_LONG] == OUTCOME_OPP_WINNER);

  /* Modify settings including a custom 1-to-1 button mapping permutation */
  WatchSettings custom = loaded;
  custom.default_format = FORMAT_SUPER_TIEBREAK;
  custom.default_deuce_rule = DEUCE_ADVANTAGE;
  custom.haptics_enabled = false;
  custom.button_map[GESTURE_UP_SINGLE] = OUTCOME_OPP_UE;
  custom.button_map[GESTURE_UP_LONG] = OUTCOME_ME_WINNER;
  assert(storage_save_settings(&store, &custom) == STORAGE_OK);

  /* Simulated watchapp restart: brand-new StorageStore against same flash */
  StorageStore restarted;
  storage_init(&restarted, &backend);
  WatchSettings restored;
  memset(&restored, 0xFF, sizeof(restored));
  assert(storage_load_settings(&restarted, &restored));
  assert(restored.default_format == FORMAT_SUPER_TIEBREAK);
  assert(restored.default_deuce_rule == DEUCE_ADVANTAGE);
  assert(restored.haptics_enabled == false);
  for (int i = 0; i < GESTURE_COUNT; i++) {
    assert(restored.button_map[i] == custom.button_map[i]);
  }

  /* Reject duplicate button mapping permutation */
  WatchSettings bad_map = custom;
  bad_map.button_map[GESTURE_DOWN_SINGLE] = bad_map.button_map[GESTURE_UP_SINGLE];
  assert(!storage_validate_button_map(bad_map.button_map));
  assert(storage_save_settings(&restarted, &bad_map) == STORAGE_ERR_INVALID_ARG);

  printf("PASS test_settings_defaults_and_roundtrip\n");
}

static void test_active_match_roundtrip_and_512_cap(void) {
  MockFlash flash;
  mock_flash_init(&flash);
  StorageBackend backend = mock_make_backend(&flash);

  StorageStore store;
  storage_init(&store, &backend);

  /* Fresh flash has no active match */
  ActiveMatchLog restored;
  assert(!storage_load_active_match(&store, &restored));

  /* Save an empty 0-0 match (Advantage + Super-Tiebreak) */
  ActiveMatchLog log;
  DerivedMatchState st;
  scoring_log_init(&log, 42, 1770001000U, FORMAT_SUPER_TIEBREAK, DEUCE_ADVANTAGE);
  scoring_replay(&log, &st);
  assert(storage_save_active_match(&store, &log) == STORAGE_OK);

  StorageStore restarted;
  storage_init(&restarted, &backend);
  assert(storage_load_active_match(&restarted, &restored));
  assert(restored.match_id == 42);
  assert(restored.start_timestamp == 1770001000U);
  assert(restored.format == FORMAT_SUPER_TIEBREAK);
  assert(restored.deuce_rule == DEUCE_ADVANTAGE);
  assert(restored.history_len == 0);

  /* Record 7 points (odd count, crossing a game boundary and reaching 30-15) */
  static const PointOutcome seq[7] = {
    OUTCOME_ME_WINNER, OUTCOME_PARTNER_WINNER, OUTCOME_OPP_UE, OUTCOME_ME_WINNER, /* 1-0 games */
    OUTCOME_ME_UE, OUTCOME_PARTNER_WINNER, OUTCOME_OPP_UE                         /* 30-15 */
  };
  for (int i = 0; i < 7; i++) {
    assert(scoring_record_point(&log, &st, seq[i], NULL));
  }
  assert(storage_save_active_match(&store, &log) == STORAGE_OK);

  /* Restart and verify exact score + Undo history */
  storage_init(&restarted, &backend);
  memset(&restored, 0xAA, sizeof(restored));
  assert(storage_load_active_match(&restarted, &restored));
  assert(restored.history_len == 7);
  DerivedMatchState restored_st;
  scoring_replay(&restored, &restored_st);
  assert(restored_st.sets[0].my_games == 1);
  assert(restored_st.sets[0].opp_games == 0);
  assert(restored_st.my_points == 2); /* 30 */
  assert(restored_st.opp_points == 1); /* 15 */
  for (uint16_t i = 0; i < 7; i++) {
    assert(scoring_log_get(&restored, i) == seq[i]);
  }
  assert(scoring_undo_point(&restored, &restored_st));
  assert(restored.history_len == 6);
  assert(restored_st.my_points == 1); /* 15-15 */
  assert(restored_st.opp_points == 1);

  /* Full 512-point active match fits within Pebble's 256-byte per-key persist limit */
  ActiveMatchLog marathon;
  DerivedMatchState marathon_st;
  scoring_log_init(&marathon, 99, 1770002000U, FORMAT_OPEN_ENDED, DEUCE_ADVANTAGE);
  scoring_replay(&marathon, &marathon_st);
  /* Alternate won/lost points in an Advantage game so match never ends early before 512 pts */
  for (uint16_t i = 0; i < MAX_HISTORY; i++) {
    PointOutcome o = (i % 2 == 0)
                         ? (PointOutcome)(i % 3)        /* 0, 1, 2 (Our Team) */
                         : (PointOutcome)(3 + (i % 3)); /* 3, 4, 5 (Opponents) */
    assert(scoring_record_point(&marathon, &marathon_st, o, NULL));
  }
  assert(marathon.history_len == MAX_HISTORY);
  assert(storage_save_active_match(&store, &marathon) == STORAGE_OK);
  assert(flash.max_write_seen == STORAGE_MAX_KEY_BYTES);

  storage_init(&restarted, &backend);
  memset(&restored, 0, sizeof(restored));
  assert(storage_load_active_match(&restarted, &restored));
  assert(restored.history_len == MAX_HISTORY);
  assert(restored.match_id == 99);
  for (uint16_t i = 0; i < MAX_HISTORY; i++) {
    PointOutcome expected = (i % 2 == 0)
                                ? (PointOutcome)(i % 3)
                                : (PointOutcome)(3 + (i % 3));
    assert(scoring_log_get(&restored, i) == expected);
  }
  DerivedMatchState marathon_restored_st;
  scoring_replay(&restored, &marathon_restored_st);
  assert(memcmp(&marathon_restored_st, &marathon_st, sizeof(marathon_st)) == 0);

  /* Clear active match */
  assert(storage_clear_active_match(&restarted) == STORAGE_OK);
  assert(!storage_load_active_match(&restarted, &restored));

  printf("PASS test_active_match_roundtrip_and_512_cap\n");
}

static void test_unique_match_id_across_restarts_and_same_second(void) {
  MockFlash flash;
  mock_flash_init(&flash);
  StorageBackend backend = mock_make_backend(&flash);

  StorageStore store;
  storage_init(&store, &backend);

  /* Same timestamp yields strictly increasing positive IDs */
  uint32_t id1 = storage_next_match_id(&store, 1770005000U);
  uint32_t id2 = storage_next_match_id(&store, 1770005000U);
  uint32_t id3 = storage_next_match_id(&store, 1770004000U); /* clock went backwards */
  assert(id1 == 1770005000U);
  assert(id2 == 1770005001U);
  assert(id3 == 1770005002U);
  assert(id1 > 0 && id3 <= 0x7FFFFFFFU);

  /* Simulated restart preserves monotonic counter even without queued matches */
  StorageStore restarted;
  storage_init(&restarted, &backend);
  uint32_t id4 = storage_next_match_id(&restarted, 1770005000U);
  assert(id4 == 1770005003U);

  /* Future timestamp jumps forward cleanly */
  uint32_t id5 = storage_next_match_id(&restarted, 1770009000U);
  assert(id5 == 1770009000U);

  /* Zero timestamp still produces a valid non-zero ID */
  MockFlash fresh_flash;
  mock_flash_init(&fresh_flash);
  StorageBackend fresh_backend = mock_make_backend(&fresh_flash);
  StorageStore fresh_store;
  storage_init(&fresh_store, &fresh_backend);
  uint32_t id_zero_ts = storage_next_match_id(&fresh_store, 0);
  assert(id_zero_ts == 1U);

  printf("PASS test_unique_match_id_across_restarts_and_same_second\n");
}

static void build_sample_match(ActiveMatchLog *log, DerivedMatchState *st,
                               uint32_t match_id, uint32_t start_ts,
                               MatchFormat fmt, DeuceRule deuce, uint16_t num_pts) {
  scoring_log_init(log, match_id, start_ts, fmt, deuce);
  scoring_replay(log, st);
  for (uint16_t i = 0; i < num_pts; i++) {
    PointOutcome o = (PointOutcome)(i % OUTCOME_COUNT);
    assert(scoring_record_point(log, st, o, NULL));
  }
}

static void test_sync_queue_fifo_and_restart_persistence(void) {
  MockFlash flash;
  mock_flash_init(&flash);
  StorageBackend backend = mock_make_backend(&flash);

  StorageStore store;
  storage_init(&store, &backend);
  assert(storage_queue_count(&store) == 0);
  assert(!storage_queue_is_full(&store));

  /* Empty match (history_len == 0) cannot be archived */
  ActiveMatchLog empty_log;
  DerivedMatchState empty_st;
  uint32_t empty_id = storage_next_match_id(&store, 1770010000U);
  scoring_log_init(&empty_log, empty_id, 1770010000U, FORMAT_BEST_OF_3, DEUCE_GOLDEN_POINT);
  scoring_replay(&empty_log, &empty_st);
  assert(storage_queue_enqueue(&store, &empty_log, STATUS_INCOMPLETE, 1770010100U, false) ==
         STORAGE_ERR_EMPTY_MATCH);
  assert(storage_queue_count(&store) == 0);

  /* Enqueue 10 distinct matches covering Completed, Incomplete, and Open-Ended */
  uint32_t expected_ids[MAX_SYNC_QUEUE];
  MatchStatus expected_statuses[MAX_SYNC_QUEUE];
  MatchFormat expected_formats[MAX_SYNC_QUEUE];
  DeuceRule expected_deuces[MAX_SYNC_QUEUE];
  uint16_t expected_lens[MAX_SYNC_QUEUE];

  for (uint8_t i = 0; i < MAX_SYNC_QUEUE; i++) {
    ActiveMatchLog log;
    DerivedMatchState st;
    uint32_t start_ts = 1770011000U + (uint32_t)i * 600U;
    uint32_t id = storage_next_match_id(&store, start_ts);
    MatchFormat fmt = (MatchFormat)(i % 3);
    DeuceRule deuce = (i % 2 == 0) ? DEUCE_GOLDEN_POINT : DEUCE_ADVANTAGE;
    MatchStatus status = (i % 3 == 0)
                             ? STATUS_COMPLETED
                             : ((i % 3 == 1) ? STATUS_INCOMPLETE : STATUS_OPEN_ENDED);
    uint16_t pts = (uint16_t)(5U + i * 7U); /* Mix of odd & even lengths */

    build_sample_match(&log, &st, id, start_ts, fmt, deuce, pts);
    assert(storage_queue_enqueue(&store, &log, status, start_ts + 300U, false) == STORAGE_OK);

    expected_ids[i] = id;
    expected_statuses[i] = status;
    expected_formats[i] = fmt;
    expected_deuces[i] = deuce;
    expected_lens[i] = pts;
    assert(storage_queue_count(&store) == (uint8_t)(i + 1));
  }
  assert(storage_queue_is_full(&store));
  assert(flash.max_write_seen <= STORAGE_MAX_KEY_BYTES);

  /* Simulated watchapp restart: verify all 10 Match Records persist in exact FIFO order */
  StorageStore restarted;
  storage_init(&restarted, &backend);
  assert(storage_queue_count(&restarted) == MAX_SYNC_QUEUE);
  assert(storage_queue_is_full(&restarted));

  MatchRecord oldest;
  assert(storage_queue_peek_oldest(&restarted, &oldest) == STORAGE_OK);
  assert(oldest.match_id == expected_ids[0]);

  for (uint8_t i = 0; i < MAX_SYNC_QUEUE; i++) {
    MatchRecord rec;
    memset(&rec, 0xCC, sizeof(rec));
    assert(storage_queue_peek_at(&restarted, i, &rec) == STORAGE_OK);
    assert(rec.match_id == expected_ids[i]);
    assert(rec.start_timestamp == 1770011000U + (uint32_t)i * 600U);
    assert(rec.end_timestamp == rec.start_timestamp + 300U);
    assert(rec.format == expected_formats[i]);
    assert(rec.deuce_rule == expected_deuces[i]);
    assert(rec.status == expected_statuses[i]);
    assert(rec.history_len == expected_lens[i]);

    /* Verify every single nibble-packed point round-tripped identically */
    ActiveMatchLog check_log;
    memset(&check_log, 0, sizeof(check_log));
    check_log.history_len = rec.history_len;
    memcpy(check_log.packed_history, rec.packed_history, sizeof(rec.packed_history));
    for (uint16_t p = 0; p < rec.history_len; p++) {
      assert(scoring_log_get(&check_log, p) == (PointOutcome)(p % OUTCOME_COUNT));
    }
  }

  printf("PASS test_sync_queue_fifo_and_restart_persistence\n");
}

static void test_queue_full_warning_and_drop_oldest_flow(void) {
  MockFlash flash;
  mock_flash_init(&flash);
  StorageBackend backend = mock_make_backend(&flash);

  StorageStore store;
  storage_init(&store, &backend);

  uint32_t ids[11];
  for (uint8_t i = 0; i < MAX_SYNC_QUEUE; i++) {
    ActiveMatchLog log;
    DerivedMatchState st;
    ids[i] = storage_next_match_id(&store, 1770020000U + (uint32_t)i * 10U);
    build_sample_match(&log, &st, ids[i], 1770020000U + (uint32_t)i * 10U,
                       FORMAT_BEST_OF_3, DEUCE_GOLDEN_POINT, (uint16_t)(4U + i));
    assert(storage_queue_enqueue(&store, &log, STATUS_INCOMPLETE,
                                 1770020005U + (uint32_t)i * 10U, false) == STORAGE_OK);
  }

  /* 11th match with drop_oldest=false fails with STORAGE_ERR_QUEUE_FULL without losing any data */
  ActiveMatchLog eleventh;
  DerivedMatchState eleventh_st;
  ids[10] = storage_next_match_id(&store, 1770020500U);
  build_sample_match(&eleventh, &eleventh_st, ids[10], 1770020500U,
                     FORMAT_SUPER_TIEBREAK, DEUCE_ADVANTAGE, 19);

  assert(storage_queue_enqueue(&store, &eleventh, STATUS_COMPLETED, 1770020900U, false) ==
         STORAGE_ERR_QUEUE_FULL);
  assert(storage_queue_count(&store) == MAX_SYNC_QUEUE);
  MatchRecord head;
  assert(storage_queue_peek_oldest(&store, &head) == STORAGE_OK);
  assert(head.match_id == ids[0]); /* Oldest untouched! */

  /* Confirmed drop_oldest=true drops ids[0] and appends ids[10] at tail */
  assert(storage_queue_enqueue(&store, &eleventh, STATUS_COMPLETED, 1770020900U, true) ==
         STORAGE_OK);
  assert(storage_queue_count(&store) == MAX_SYNC_QUEUE);

  /* Restart and verify FIFO is now ids[1] .. ids[10] */
  StorageStore restarted;
  storage_init(&restarted, &backend);
  assert(storage_queue_count(&restarted) == MAX_SYNC_QUEUE);

  for (uint8_t i = 0; i < MAX_SYNC_QUEUE; i++) {
    MatchRecord rec;
    assert(storage_queue_peek_at(&restarted, i, &rec) == STORAGE_OK);
    assert(rec.match_id == ids[i + 1]);
  }
  MatchRecord tail;
  assert(storage_queue_peek_at(&restarted, MAX_SYNC_QUEUE - 1, &tail) == STORAGE_OK);
  assert(tail.match_id == ids[10]);
  assert(tail.status == STATUS_COMPLETED);
  assert(tail.format == FORMAT_SUPER_TIEBREAK);
  assert(tail.deuce_rule == DEUCE_ADVANTAGE);
  assert(tail.history_len == 19);

  printf("PASS test_queue_full_warning_and_drop_oldest_flow\n");
}

static void test_queue_ack_frees_slots_and_persists(void) {
  MockFlash flash;
  mock_flash_init(&flash);
  StorageBackend backend = mock_make_backend(&flash);

  StorageStore store;
  storage_init(&store, &backend);

  uint32_t ids[3];
  for (uint8_t i = 0; i < 3; i++) {
    ActiveMatchLog log;
    DerivedMatchState st;
    ids[i] = storage_next_match_id(&store, 1770030000U + (uint32_t)i * 60U);
    build_sample_match(&log, &st, ids[i], 1770030000U + (uint32_t)i * 60U,
                       FORMAT_BEST_OF_3, DEUCE_GOLDEN_POINT, (uint16_t)(6U + i * 2U));
    assert(storage_queue_enqueue(&store, &log, STATUS_COMPLETED,
                                 1770030050U + (uint32_t)i * 60U, false) == STORAGE_OK);
  }
  size_t bytes_with_3 = flash.total_bytes_used;
  assert(storage_queue_count(&store) == 3);

  /* Unknown match_id returns NOT_FOUND without mutating queue */
  assert(storage_queue_ack(&store, 999999U) == STORAGE_ERR_NOT_FOUND);
  assert(storage_queue_count(&store) == 3);

  /* ACK oldest (ids[0]): frees its flash data key and shifts FIFO */
  assert(storage_queue_ack(&store, ids[0]) == STORAGE_OK);
  assert(storage_queue_count(&store) == 2);
  assert(flash.total_bytes_used < bytes_with_3);

  /* Duplicate ACK of already-removed match_id returns NOT_FOUND */
  assert(storage_queue_ack(&store, ids[0]) == STORAGE_ERR_NOT_FOUND);

  /* ACK tail (ids[2]) leaving middle (ids[1]) */
  assert(storage_queue_ack(&store, ids[2]) == STORAGE_OK);
  assert(storage_queue_count(&store) == 1);

  /* Restart and verify only ids[1] remains */
  StorageStore restarted;
  storage_init(&restarted, &backend);
  assert(storage_queue_count(&restarted) == 1);
  MatchRecord rec;
  assert(storage_queue_peek_oldest(&restarted, &rec) == STORAGE_OK);
  assert(rec.match_id == ids[1]);
  assert(rec.history_len == 8);

  /* ACK last remaining record leaves queue empty */
  assert(storage_queue_ack(&restarted, ids[1]) == STORAGE_OK);
  assert(storage_queue_count(&restarted) == 0);
  assert(storage_queue_peek_oldest(&restarted, &rec) == STORAGE_ERR_NOT_FOUND);

  /* Can enqueue again after draining */
  ActiveMatchLog fresh;
  DerivedMatchState fresh_st;
  uint32_t id4 = storage_next_match_id(&restarted, 1770039999U);
  build_sample_match(&fresh, &fresh_st, id4, 1770039999U,
                     FORMAT_OPEN_ENDED, DEUCE_ADVANTAGE, 11);
  assert(storage_queue_enqueue(&restarted, &fresh, STATUS_OPEN_ENDED, 1770040100U, false) ==
         STORAGE_OK);
  assert(storage_queue_count(&restarted) == 1);
  assert(storage_queue_peek_oldest(&restarted, &rec) == STORAGE_OK);
  assert(rec.match_id == id4);
  assert(rec.status == STATUS_OPEN_ENDED);

  printf("PASS test_queue_ack_frees_slots_and_persists\n");
}

static void test_ten_marathon_512pt_matches_within_4kb_budget(void) {
  MockFlash flash;
  mock_flash_init(&flash);
  StorageBackend backend = mock_make_backend(&flash);

  StorageStore store;
  storage_init(&store, &backend);

  WatchSettings cfg;
  storage_default_settings(&cfg);
  assert(storage_save_settings(&store, &cfg) == STORAGE_OK);

  /* Enqueue 10 full 512-point matches + 1 active 512-point match */
  for (uint8_t m = 0; m < MAX_SYNC_QUEUE; m++) {
    ActiveMatchLog log;
    DerivedMatchState st;
    uint32_t id = storage_next_match_id(&store, 1770050000U + m);
    scoring_log_init(&log, id, 1770050000U + m, FORMAT_OPEN_ENDED, DEUCE_ADVANTAGE);
    scoring_replay(&log, &st);
    for (uint16_t p = 0; p < MAX_HISTORY; p++) {
      PointOutcome o = (p % 2 == 0)
                           ? (PointOutcome)((p + m) % 3)
                           : (PointOutcome)(3 + ((p + m) % 3));
      assert(scoring_record_point(&log, &st, o, NULL));
    }
    assert(storage_queue_enqueue(&store, &log, STATUS_OPEN_ENDED,
                                 1770055000U + m, false) == STORAGE_OK);
  }

  /* Plus active 512-pt match */
  ActiveMatchLog active;
  DerivedMatchState active_st;
  uint32_t active_id = storage_next_match_id(&store, 1770060000U);
  scoring_log_init(&active, active_id, 1770060000U, FORMAT_OPEN_ENDED, DEUCE_ADVANTAGE);
  scoring_replay(&active, &active_st);
  for (uint16_t p = 0; p < MAX_HISTORY; p++) {
    PointOutcome o = (p % 2 == 0) ? OUTCOME_ME_WINNER : OUTCOME_ME_UE;
    assert(scoring_record_point(&active, &active_st, o, NULL));
  }
  assert(storage_save_active_match(&store, &active) == STORAGE_OK);

  assert(flash.max_write_seen == STORAGE_MAX_KEY_BYTES);
  assert(flash.total_bytes_used <= MOCK_TOTAL_CAPACITY);

  /* Restart and verify every single record and active match intact */
  StorageStore restarted;
  storage_init(&restarted, &backend);
  assert(storage_queue_count(&restarted) == MAX_SYNC_QUEUE);
  MatchRecord rec;
  assert(storage_queue_peek_at(&restarted, MAX_SYNC_QUEUE - 1, &rec) == STORAGE_OK);
  assert(rec.history_len == MAX_HISTORY);

  ActiveMatchLog restored_active;
  assert(storage_load_active_match(&restarted, &restored_active));
  assert(restored_active.history_len == MAX_HISTORY);

  printf("PASS test_ten_marathon_512pt_matches_within_4kb_budget (total=%u bytes)\n",
         (unsigned)flash.total_bytes_used);
}

static void test_corrupt_flash_recovery(void) {
  MockFlash flash;
  mock_flash_init(&flash);
  StorageBackend backend = mock_make_backend(&flash);

  /* Write garbage to settings (key 1), active meta (key 2), and queue index (key 4) */
  uint8_t junk[16] = { 0xDE, 0xAD, 0xBE, 0xEF, 99, 99, 99, 99, 0, 0, 0, 0, 0, 0, 0, 0 };
  backend.write_data(1, junk, 12, backend.ctx);
  backend.write_data(2, junk, 16, backend.ctx);
  backend.write_data(4, junk, 16, backend.ctx);

  StorageStore store;
  storage_init(&store, &backend);
  assert(storage_queue_count(&store) == 0);

  WatchSettings cfg;
  assert(!storage_load_settings(&store, &cfg));
  assert(cfg.default_format == FORMAT_BEST_OF_3);
  assert(cfg.default_deuce_rule == DEUCE_GOLDEN_POINT);
  assert(cfg.haptics_enabled == true);

  ActiveMatchLog log;
  assert(!storage_load_active_match(&store, &log));

  printf("PASS test_corrupt_flash_recovery\n");
}

int main(void) {
  test_settings_defaults_and_roundtrip();
  test_active_match_roundtrip_and_512_cap();
  test_unique_match_id_across_restarts_and_same_second();
  test_sync_queue_fifo_and_restart_persistence();
  test_queue_full_warning_and_drop_oldest_flow();
  test_queue_ack_frees_slots_and_persists();
  test_ten_marathon_512pt_matches_within_4kb_budget();
  test_corrupt_flash_recovery();
  printf("\nC storage tests: 8 passed, 0 failed\n");
  return 0;
}
