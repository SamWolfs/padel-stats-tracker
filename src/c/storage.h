#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "app_state.h"
#include "scoring.h"

#define STORAGE_MAX_KEY_BYTES 256U

typedef enum {
  STORAGE_OK = 0,
  STORAGE_ERR_INVALID_ARG = -1,
  STORAGE_ERR_IO = -2,
  STORAGE_ERR_QUEUE_FULL = -3,
  STORAGE_ERR_NOT_FOUND = -4,
  STORAGE_ERR_EMPTY_MATCH = -5
} StorageResult;

typedef struct {
  uint32_t match_id;
  uint32_t start_timestamp;
  uint32_t end_timestamp;
  MatchFormat format;
  DeuceRule deuce_rule;
  MatchStatus status;
  uint16_t history_len;
  uint8_t packed_history[MAX_HISTORY / 2];
} MatchRecord;

typedef struct {
  bool (*exists)(uint32_t key, void *ctx);
  int (*read_data)(uint32_t key, void *buf, size_t buf_size, void *ctx);
  int (*write_data)(uint32_t key, const void *data, size_t size, void *ctx);
  int (*delete_key)(uint32_t key, void *ctx);
  void *ctx;
} StorageBackend;

typedef struct {
  uint32_t match_id;
  uint32_t start_timestamp;
  uint32_t end_timestamp;
  uint16_t history_len;
  uint8_t format;
  uint8_t deuce_rule;
  uint8_t status;
  uint8_t data_slot;
} StorageQueueEntry;

typedef struct {
  const StorageBackend *backend;
  uint8_t queue_count;
  uint32_t last_match_id;
  StorageQueueEntry entries[MAX_SYNC_QUEUE];
} StorageStore;

void storage_default_settings(WatchSettings *out_settings);
bool storage_is_valid_format(int32_t fmt);
bool storage_is_valid_deuce_rule(int32_t rule);
bool storage_validate_button_map(const PointOutcome map[GESTURE_COUNT]);

void storage_init(StorageStore *store, const StorageBackend *backend);

#ifdef PBL_SDK_3
const StorageBackend *storage_pebble_backend(void);
#endif

uint32_t storage_next_match_id(StorageStore *store, uint32_t now_timestamp);

bool storage_load_settings(StorageStore *store, WatchSettings *out_settings);
StorageResult storage_save_settings(StorageStore *store, const WatchSettings *settings);

bool storage_load_active_match(StorageStore *store, ActiveMatchLog *out_log);
StorageResult storage_save_active_match(StorageStore *store, const ActiveMatchLog *log);
StorageResult storage_clear_active_match(StorageStore *store);

uint8_t storage_queue_count(const StorageStore *store);
bool storage_queue_is_full(const StorageStore *store);

StorageResult storage_queue_enqueue(StorageStore *store, const ActiveMatchLog *log,
                                    MatchStatus status, uint32_t end_timestamp,
                                    bool drop_oldest);
StorageResult storage_queue_peek_oldest(const StorageStore *store, MatchRecord *out_record);
StorageResult storage_queue_peek_at(const StorageStore *store, uint8_t index,
                                    MatchRecord *out_record);
StorageResult storage_queue_ack(StorageStore *store, uint32_t match_id);
