#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "storage.h"

#define SYNC_APP_MESSAGE_INBOX_SIZE 256U
#define SYNC_APP_MESSAGE_OUTBOX_SIZE 1024U
#define SYNC_ACK_TIMEOUT_MS 5000U

typedef enum {
  SYNC_IDLE = 0,
  SYNC_IN_FLIGHT = 1
} SyncState;

typedef enum {
  SYNC_RESULT_NONE = 0,
  SYNC_RESULT_OK = 1,
  SYNC_RESULT_OFFLINE = 2,
  SYNC_RESULT_SEND_FAILED = 3,
  SYNC_RESULT_ACK_TIMEOUT = 4
} SyncResult;

typedef struct {
  bool (*is_connected)(void *ctx);
  bool (*send_match)(const MatchRecord *record, void *ctx);
  void (*arm_timeout)(uint32_t delay_ms, void *ctx);
  void (*cancel_timeout)(void *ctx);
  void (*on_state_changed)(uint8_t pending_count, SyncState state, void *ctx);
  void *ctx;
} SyncTransport;

typedef struct {
  StorageStore *store;
  const SyncTransport *transport;
  SyncState state;
  uint32_t in_flight_match_id;
  SyncResult last_result;
} SyncManager;

void sync_init(SyncManager *mgr, StorageStore *store, const SyncTransport *transport);
bool sync_flush(SyncManager *mgr);
void sync_on_outbox_sent(SyncManager *mgr);
void sync_on_outbox_failed(SyncManager *mgr);
bool sync_on_ack_received(SyncManager *mgr, uint32_t match_id);
void sync_on_ack_timeout(SyncManager *mgr);
void sync_on_connection_changed(SyncManager *mgr, bool connected);
void sync_on_pkjs_ready(SyncManager *mgr);

uint8_t sync_pending_count(const SyncManager *mgr);
bool sync_is_in_flight(const SyncManager *mgr);
SyncResult sync_last_result(const SyncManager *mgr);

#ifdef PBL_SDK_3
#include <pebble.h>

typedef void (*SyncStateChangedCallback)(uint8_t pending_count, SyncState state, void *ctx);
typedef void (*SyncInboxCallback)(DictionaryIterator *iterator, void *ctx);

void sync_pebble_init(SyncManager *mgr, StorageStore *store,
                      SyncStateChangedCallback on_changed, void *cb_ctx);
void sync_pebble_set_inbox_callback(SyncInboxCallback cb, void *ctx);
bool sync_pebble_send_watch_ready(void);
void sync_pebble_deinit(void);
#endif
