#include "sync.h"

#include <string.h>

#ifdef PBL_SDK_3
#include <pebble.h>
#include "watch_settings.h"
#endif

static void notify_state_changed(SyncManager *mgr) {
  if (mgr && mgr->transport && mgr->transport->on_state_changed) {
    mgr->transport->on_state_changed(sync_pending_count(mgr), mgr->state,
                                     mgr->transport->ctx);
  }
}

static void cancel_ack_timeout(SyncManager *mgr) {
  if (mgr && mgr->transport && mgr->transport->cancel_timeout) {
    mgr->transport->cancel_timeout(mgr->transport->ctx);
  }
}

static void arm_ack_timeout(SyncManager *mgr) {
  if (mgr && mgr->transport && mgr->transport->arm_timeout) {
    mgr->transport->arm_timeout(SYNC_ACK_TIMEOUT_MS, mgr->transport->ctx);
  }
}

void sync_init(SyncManager *mgr, StorageStore *store, const SyncTransport *transport) {
  if (!mgr) {
    return;
  }
  memset(mgr, 0, sizeof(*mgr));
  mgr->store = store;
  mgr->transport = transport;
  mgr->state = SYNC_IDLE;
  mgr->in_flight_match_id = 0;
  mgr->last_result = SYNC_RESULT_NONE;
}

uint8_t sync_pending_count(const SyncManager *mgr) {
  if (!mgr || !mgr->store) {
    return 0;
  }
  return storage_queue_count(mgr->store);
}

bool sync_is_in_flight(const SyncManager *mgr) {
  return mgr ? (mgr->state == SYNC_IN_FLIGHT) : false;
}

bool sync_flush(SyncManager *mgr) {
  if (!mgr || !mgr->store || !mgr->transport || !mgr->transport->send_match) {
    return false;
  }
  if (mgr->state == SYNC_IN_FLIGHT) {
    return false;
  }
  if (storage_queue_count(mgr->store) == 0) {
    return false;
  }
  if (mgr->transport->is_connected && !mgr->transport->is_connected(mgr->transport->ctx)) {
    mgr->last_result = SYNC_RESULT_OFFLINE;
    notify_state_changed(mgr);
    return false;
  }

  MatchRecord rec;
  if (storage_queue_peek_oldest(mgr->store, &rec) != STORAGE_OK) {
    mgr->last_result = SYNC_RESULT_SEND_FAILED;
    notify_state_changed(mgr);
    return false;
  }

  mgr->state = SYNC_IN_FLIGHT;
  mgr->in_flight_match_id = rec.match_id;
  arm_ack_timeout(mgr);

  if (!mgr->transport->send_match(&rec, mgr->transport->ctx)) {
    cancel_ack_timeout(mgr);
    mgr->state = SYNC_IDLE;
    mgr->in_flight_match_id = 0;
    mgr->last_result = SYNC_RESULT_SEND_FAILED;
    notify_state_changed(mgr);
    return false;
  }

  notify_state_changed(mgr);
  return true;
}

void sync_on_outbox_sent(SyncManager *mgr) {
  /*
   * Transport delivery succeeded, but we intentionally keep the record in flash
   * until an explicit ACK matching match_id arrives from pkjs.
   */
  (void)mgr;
}

void sync_on_outbox_failed(SyncManager *mgr) {
  if (!mgr) {
    return;
  }
  cancel_ack_timeout(mgr);
  mgr->state = SYNC_IDLE;
  mgr->in_flight_match_id = 0;
  mgr->last_result = SYNC_RESULT_SEND_FAILED;
  notify_state_changed(mgr);
}

bool sync_on_ack_received(SyncManager *mgr, uint32_t match_id) {
  if (!mgr || !mgr->store || match_id == 0) {
    return false;
  }

  StorageResult res = storage_queue_ack(mgr->store, match_id);
  if (res != STORAGE_OK) {
    return false;
  }

  if (mgr->state == SYNC_IN_FLIGHT && mgr->in_flight_match_id == match_id) {
    cancel_ack_timeout(mgr);
    mgr->state = SYNC_IDLE;
    mgr->in_flight_match_id = 0;
  }
  mgr->last_result = SYNC_RESULT_OK;
  notify_state_changed(mgr);

  if (storage_queue_count(mgr->store) > 0 && mgr->state == SYNC_IDLE) {
    sync_flush(mgr);
  }
  return true;
}

void sync_on_ack_timeout(SyncManager *mgr) {
  if (!mgr || mgr->state != SYNC_IN_FLIGHT) {
    return;
  }
  mgr->state = SYNC_IDLE;
  mgr->in_flight_match_id = 0;
  mgr->last_result = SYNC_RESULT_ACK_TIMEOUT;
  notify_state_changed(mgr);
}

void sync_on_connection_changed(SyncManager *mgr, bool connected) {
  if (!mgr) {
    return;
  }
  if (!connected) {
    if (mgr->state == SYNC_IN_FLIGHT) {
      cancel_ack_timeout(mgr);
      mgr->state = SYNC_IDLE;
      mgr->in_flight_match_id = 0;
    }
    mgr->last_result = SYNC_RESULT_OFFLINE;
    notify_state_changed(mgr);
    return;
  }

  sync_flush(mgr);
}

void sync_on_pkjs_ready(SyncManager *mgr) {
  if (!mgr) {
    return;
  }
  /*
   * If the watch attempted a launch flush before pkjs attached its listener,
   * reset the stale in-flight state and flush cleanly now that pkjs is ready.
   */
  if (mgr->state == SYNC_IN_FLIGHT) {
    cancel_ack_timeout(mgr);
    mgr->state = SYNC_IDLE;
    mgr->in_flight_match_id = 0;
  }
  sync_flush(mgr);
}

#ifdef PBL_SDK_3

typedef struct {
  SyncManager *mgr;
  SyncStateChangedCallback on_changed;
  void *cb_ctx;
  SyncSettingsCallback settings_cb;
  void *settings_ctx;
  AppTimer *ack_timer;
  bool initialized;
} PebbleSyncContext;

static PebbleSyncContext s_pbl_sync;

static bool read_tuple_int32(const Tuple *t, int32_t *out) {
  if (!t || !out) {
    return false;
  }
  if (t->type == TUPLE_INT) {
    if (t->length == 1) {
      *out = (int32_t)t->value->int8;
      return true;
    }
    if (t->length == 2) {
      *out = (int32_t)t->value->int16;
      return true;
    }
    if (t->length == 4) {
      *out = t->value->int32;
      return true;
    }
    return false;
  }
  if (t->type == TUPLE_UINT) {
    if (t->length == 1) {
      *out = (int32_t)t->value->uint8;
      return true;
    }
    if (t->length == 2) {
      *out = (int32_t)t->value->uint16;
      return true;
    }
    if (t->length == 4) {
      if (t->value->uint32 > 0x7FFFFFFFU) {
        return false;
      }
      *out = (int32_t)t->value->uint32;
      return true;
    }
    return false;
  }
  return false;
}

static bool pebble_is_connected(void *ctx) {
  (void)ctx;
  return connection_service_peek_pebble_app_connection();
}

static bool pebble_send_match(const MatchRecord *record, void *ctx) {
  (void)ctx;
  if (!record || record->history_len == 0 || record->history_len > MAX_HISTORY) {
    return false;
  }

  DictionaryIterator *iter = NULL;
  AppMessageResult begin_res = app_message_outbox_begin(&iter);
  if (begin_res != APP_MSG_OK || !iter) {
    APP_LOG(APP_LOG_LEVEL_WARNING, "sync: outbox_begin failed res=%d", (int)begin_res);
    return false;
  }

  size_t packed_bytes = ((size_t)record->history_len + 1U) / 2U;
  bool ok = true;
  ok = ok && (dict_write_int32(iter, MESSAGE_KEY_MATCH_ID, (int32_t)record->match_id) == DICT_OK);
  ok = ok && (dict_write_uint32(iter, MESSAGE_KEY_START_TS, record->start_timestamp) == DICT_OK);
  ok = ok && (dict_write_uint32(iter, MESSAGE_KEY_END_TS, record->end_timestamp) == DICT_OK);
  ok = ok && (dict_write_uint8(iter, MESSAGE_KEY_MATCH_FORMAT, (uint8_t)record->format) == DICT_OK);
  ok = ok && (dict_write_uint8(iter, MESSAGE_KEY_DEUCE_RULE, (uint8_t)record->deuce_rule) == DICT_OK);
  ok = ok && (dict_write_uint8(iter, MESSAGE_KEY_MATCH_STATUS, (uint8_t)record->status) == DICT_OK);
  ok = ok && (dict_write_uint16(iter, MESSAGE_KEY_HISTORY_LEN, record->history_len) == DICT_OK);
  ok = ok && (dict_write_data(iter, MESSAGE_KEY_PACKED_HISTORY,
                              record->packed_history, packed_bytes) == DICT_OK);
  if (!ok) {
    APP_LOG(APP_LOG_LEVEL_ERROR, "sync: dict_write failed id=%u bytes=%u",
            (unsigned)record->match_id, (unsigned)packed_bytes);
    return false;
  }

  dict_write_end(iter);
  AppMessageResult send_res = app_message_outbox_send();
  if (send_res != APP_MSG_OK) {
    APP_LOG(APP_LOG_LEVEL_WARNING, "sync: outbox_send failed res=%d id=%u",
            (int)send_res, (unsigned)record->match_id);
    return false;
  }

  APP_LOG(APP_LOG_LEVEL_INFO, "sync: sent id=%u len=%u bytes=%u",
          (unsigned)record->match_id,
          (unsigned)record->history_len,
          (unsigned)packed_bytes);
  return true;
}

static void pebble_ack_timeout_cb(void *context) {
  (void)context;
  s_pbl_sync.ack_timer = NULL;
  if (s_pbl_sync.mgr) {
    APP_LOG(APP_LOG_LEVEL_WARNING, "sync: ack timeout id=%u",
            (unsigned)s_pbl_sync.mgr->in_flight_match_id);
    sync_on_ack_timeout(s_pbl_sync.mgr);
  }
}

static void pebble_cancel_timeout(void *ctx) {
  (void)ctx;
  if (s_pbl_sync.ack_timer) {
    app_timer_cancel(s_pbl_sync.ack_timer);
    s_pbl_sync.ack_timer = NULL;
  }
}

static void pebble_arm_timeout(uint32_t delay_ms, void *ctx) {
  pebble_cancel_timeout(ctx);
  s_pbl_sync.ack_timer = app_timer_register(delay_ms, pebble_ack_timeout_cb, NULL);
}

static void pebble_on_state_changed(uint8_t pending_count, SyncState state, void *ctx) {
  (void)ctx;
  if (s_pbl_sync.on_changed) {
    s_pbl_sync.on_changed(pending_count, state, s_pbl_sync.cb_ctx);
  }
}

static const SyncTransport s_pebble_transport = {
  .is_connected = pebble_is_connected,
  .send_match = pebble_send_match,
  .arm_timeout = pebble_arm_timeout,
  .cancel_timeout = pebble_cancel_timeout,
  .on_state_changed = pebble_on_state_changed,
  .ctx = NULL
};

static void pebble_inbox_received(DictionaryIterator *iterator, void *context) {
  (void)context;
  if (!iterator || !s_pbl_sync.mgr) {
    return;
  }

  Tuple *ack_tuple = dict_find(iterator, MESSAGE_KEY_ACK_MATCH_ID);
  int32_t ack_val = 0;
  if (read_tuple_int32(ack_tuple, &ack_val) && ack_val > 0) {
    bool removed = sync_on_ack_received(s_pbl_sync.mgr, (uint32_t)ack_val);
    APP_LOG(APP_LOG_LEVEL_INFO, "sync: ack_rx id=%ld removed=%d pending=%u",
            (long)ack_val, (int)removed,
            (unsigned)sync_pending_count(s_pbl_sync.mgr));
  }

  Tuple *ready_tuple = dict_find(iterator, MESSAGE_KEY_PKJS_READY);
  if (ready_tuple) {
    APP_LOG(APP_LOG_LEVEL_INFO, "sync: pkjs_ready pending=%u",
            (unsigned)sync_pending_count(s_pbl_sync.mgr));
    sync_on_pkjs_ready(s_pbl_sync.mgr);
  }

  Tuple *t_fmt = dict_find(iterator, MESSAGE_KEY_CFG_FORMAT);
  Tuple *t_deuce = dict_find(iterator, MESSAGE_KEY_CFG_DEUCE);
  Tuple *t_hap = dict_find(iterator, MESSAGE_KEY_CFG_HAPTICS);
  Tuple *t_map = dict_find(iterator, MESSAGE_KEY_CFG_BUTTON_MAP);
  if (t_fmt || t_deuce || t_hap || t_map) {
    int32_t fmt = -1;
    int32_t deuce = -1;
    int32_t hap = -1;
    WatchSettings incoming;
    bool valid = read_tuple_int32(t_fmt, &fmt) &&
                 read_tuple_int32(t_deuce, &deuce) &&
                 read_tuple_int32(t_hap, &hap) &&
                 t_map && t_map->type == TUPLE_BYTE_ARRAY &&
                 watch_settings_decode_and_validate(fmt, deuce, hap,
                                                    t_map->value->data,
                                                    (size_t)t_map->length,
                                                    &incoming);
    if (!valid) {
      APP_LOG(APP_LOG_LEVEL_WARNING, "sync: settings_rx rejected invalid payload");
    } else if (s_pbl_sync.settings_cb) {
      s_pbl_sync.settings_cb(&incoming, s_pbl_sync.settings_ctx);
    }
  }
}

static void pebble_inbox_dropped(AppMessageResult reason, void *context) {
  (void)context;
  APP_LOG(APP_LOG_LEVEL_WARNING, "sync: inbox_dropped reason=%d", (int)reason);
}

static void pebble_outbox_sent(DictionaryIterator *iterator, void *context) {
  (void)iterator;
  (void)context;
  if (s_pbl_sync.mgr) {
    APP_LOG(APP_LOG_LEVEL_INFO, "sync: outbox_sent id=%u",
            (unsigned)s_pbl_sync.mgr->in_flight_match_id);
    sync_on_outbox_sent(s_pbl_sync.mgr);
  }
}

static void pebble_outbox_failed(DictionaryIterator *iterator, AppMessageResult reason,
                                 void *context) {
  (void)iterator;
  (void)context;
  if (s_pbl_sync.mgr && s_pbl_sync.mgr->state == SYNC_IN_FLIGHT) {
    APP_LOG(APP_LOG_LEVEL_WARNING, "sync: outbox_failed reason=%d id=%u",
            (int)reason, (unsigned)s_pbl_sync.mgr->in_flight_match_id);
    sync_on_outbox_failed(s_pbl_sync.mgr);
  } else {
    APP_LOG(APP_LOG_LEVEL_INFO, "sync: ping outbox_failed reason=%d", (int)reason);
  }
}

bool sync_pebble_send_watch_ready(void) {
  if (!s_pbl_sync.initialized || !s_pbl_sync.mgr) {
    return false;
  }
  if (s_pbl_sync.mgr->state == SYNC_IN_FLIGHT) {
    return false;
  }
  if (!connection_service_peek_pebble_app_connection()) {
    return false;
  }
  DictionaryIterator *iter = NULL;
  AppMessageResult begin_res = app_message_outbox_begin(&iter);
  if (begin_res != APP_MSG_OK || !iter) {
    return false;
  }
  if (dict_write_uint8(iter, MESSAGE_KEY_WATCH_READY, 1) != DICT_OK) {
    return false;
  }
  dict_write_end(iter);
  AppMessageResult send_res = app_message_outbox_send();
  if (send_res != APP_MSG_OK) {
    return false;
  }
  APP_LOG(APP_LOG_LEVEL_INFO, "sync: sent watch_ready ping");
  return true;
}

static void pebble_connection_handler(bool connected) {
  APP_LOG(APP_LOG_LEVEL_INFO, "sync: conn_changed connected=%d pending=%u",
          (int)connected,
          s_pbl_sync.mgr ? (unsigned)sync_pending_count(s_pbl_sync.mgr) : 0U);
  if (s_pbl_sync.mgr) {
    sync_on_connection_changed(s_pbl_sync.mgr, connected);
    if (connected && s_pbl_sync.mgr->state == SYNC_IDLE) {
      sync_pebble_send_watch_ready();
    }
  }
}

void sync_pebble_init(SyncManager *mgr, StorageStore *store,
                      SyncStateChangedCallback on_changed, void *cb_ctx) {
  memset(&s_pbl_sync, 0, sizeof(s_pbl_sync));
  s_pbl_sync.mgr = mgr;
  s_pbl_sync.on_changed = on_changed;
  s_pbl_sync.cb_ctx = cb_ctx;
  s_pbl_sync.initialized = true;

  sync_init(mgr, store, &s_pebble_transport);

  app_message_register_inbox_received(pebble_inbox_received);
  app_message_register_inbox_dropped(pebble_inbox_dropped);
  app_message_register_outbox_sent(pebble_outbox_sent);
  app_message_register_outbox_failed(pebble_outbox_failed);

  AppMessageResult open_res = app_message_open(SYNC_APP_MESSAGE_INBOX_SIZE,
                                               SYNC_APP_MESSAGE_OUTBOX_SIZE);
  APP_LOG(APP_LOG_LEVEL_INFO, "sync: app_message_open in=%u out=%u res=%d",
          (unsigned)SYNC_APP_MESSAGE_INBOX_SIZE,
          (unsigned)SYNC_APP_MESSAGE_OUTBOX_SIZE,
          (int)open_res);

  connection_service_subscribe((ConnectionHandlers) {
    .pebble_app_connection_handler = pebble_connection_handler,
    .pebblekit_connection_handler = NULL
  });
}

void sync_pebble_set_settings_callback(SyncSettingsCallback cb, void *ctx) {
  s_pbl_sync.settings_cb = cb;
  s_pbl_sync.settings_ctx = ctx;
}

void sync_pebble_deinit(void) {
  if (!s_pbl_sync.initialized) {
    return;
  }
  pebble_cancel_timeout(NULL);
  connection_service_unsubscribe();
  app_message_deregister_callbacks();
  memset(&s_pbl_sync, 0, sizeof(s_pbl_sync));
}
#endif
