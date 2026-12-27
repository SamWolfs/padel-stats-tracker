#include "storage.h"

#include <string.h>

#ifdef PBL_SDK_3
#include <pebble.h>
#endif

enum {
  PERSIST_KEY_SETTINGS = 1,
  PERSIST_KEY_ACTIVE_META = 2,
  PERSIST_KEY_ACTIVE_POINTS = 3,
  PERSIST_KEY_QUEUE_INDEX = 4,
  PERSIST_KEY_QUEUE_POINTS_BASE = 10
};

#define STORAGE_SCHEMA_VERSION 1U

#define SETTINGS_BLOB_SIZE 12U
#define ACTIVE_META_BLOB_SIZE 16U
#define QUEUE_HEADER_SIZE 8U
#define QUEUE_ENTRY_SIZE 18U
#define QUEUE_INDEX_MAX_SIZE (QUEUE_HEADER_SIZE + MAX_SYNC_QUEUE * QUEUE_ENTRY_SIZE)

static void write_u16_le(uint8_t *dst, uint16_t v) {
  dst[0] = (uint8_t)(v & 0xFFU);
  dst[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static uint16_t read_u16_le(const uint8_t *src) {
  return (uint16_t)((uint16_t)src[0] | ((uint16_t)src[1] << 8));
}

static void write_u32_le(uint8_t *dst, uint32_t v) {
  dst[0] = (uint8_t)(v & 0xFFU);
  dst[1] = (uint8_t)((v >> 8) & 0xFFU);
  dst[2] = (uint8_t)((v >> 16) & 0xFFU);
  dst[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static uint32_t read_u32_le(const uint8_t *src) {
  return (uint32_t)src[0]
         | ((uint32_t)src[1] << 8)
         | ((uint32_t)src[2] << 16)
         | ((uint32_t)src[3] << 24);
}

static size_t packed_history_bytes(uint16_t history_len) {
  return ((size_t)history_len + 1U) / 2U;
}

static bool validate_packed_points(const uint8_t *packed, uint16_t history_len) {
  if (history_len > MAX_HISTORY) {
    return false;
  }
  for (uint16_t i = 0; i < history_len; i++) {
    uint8_t byte = packed[i >> 1];
    uint8_t val = (i & 1U) ? (uint8_t)((byte >> 4) & 0x0FU) : (uint8_t)(byte & 0x0FU);
    if (val >= (uint8_t)OUTCOME_COUNT) {
      return false;
    }
  }
  return true;
}

bool storage_is_valid_format(int32_t fmt) {
  return fmt >= (int32_t)FORMAT_BEST_OF_3 && fmt <= (int32_t)FORMAT_OPEN_ENDED;
}

bool storage_is_valid_deuce_rule(int32_t rule) {
  return rule >= (int32_t)DEUCE_GOLDEN_POINT && rule <= (int32_t)DEUCE_ADVANTAGE;
}

static bool is_valid_status(uint8_t status) {
  return status <= (uint8_t)STATUS_OPEN_ENDED;
}

static StorageResult save_queue_index(StorageStore *store) {
  if (!store || !store->backend || !store->backend->write_data) {
    return STORAGE_ERR_INVALID_ARG;
  }

  uint8_t buf[QUEUE_INDEX_MAX_SIZE];
  size_t total = QUEUE_HEADER_SIZE + (size_t)store->queue_count * QUEUE_ENTRY_SIZE;
  buf[0] = 'P';
  buf[1] = 'Q';
  buf[2] = STORAGE_SCHEMA_VERSION;
  buf[3] = store->queue_count;
  write_u32_le(&buf[4], store->last_match_id);

  for (uint8_t i = 0; i < store->queue_count; i++) {
    uint8_t *p = &buf[QUEUE_HEADER_SIZE + (size_t)i * QUEUE_ENTRY_SIZE];
    const StorageQueueEntry *e = &store->entries[i];
    write_u32_le(&p[0], e->match_id);
    write_u32_le(&p[4], e->start_timestamp);
    write_u32_le(&p[8], e->end_timestamp);
    write_u16_le(&p[12], e->history_len);
    p[14] = e->format;
    p[15] = e->deuce_rule;
    p[16] = e->status;
    p[17] = e->data_slot;
  }

  int written = store->backend->write_data(PERSIST_KEY_QUEUE_INDEX, buf, total,
                                           store->backend->ctx);
  return (written == (int)total) ? STORAGE_OK : STORAGE_ERR_IO;
}

static void load_queue_index(StorageStore *store) {
  if (!store || !store->backend || !store->backend->exists || !store->backend->read_data) {
    return;
  }
  if (!store->backend->exists(PERSIST_KEY_QUEUE_INDEX, store->backend->ctx)) {
    return;
  }

  uint8_t buf[QUEUE_INDEX_MAX_SIZE];
  int read = store->backend->read_data(PERSIST_KEY_QUEUE_INDEX, buf, sizeof(buf),
                                       store->backend->ctx);
  if (read < (int)QUEUE_HEADER_SIZE) {
    return;
  }
  if (buf[0] != 'P' || buf[1] != 'Q' || buf[2] != STORAGE_SCHEMA_VERSION) {
    return;
  }
  uint8_t count = buf[3];
  if (count > MAX_SYNC_QUEUE) {
    return;
  }
  size_t expected = QUEUE_HEADER_SIZE + (size_t)count * QUEUE_ENTRY_SIZE;
  if (read != (int)expected) {
    return;
  }

  uint32_t last_id = read_u32_le(&buf[4]);
  uint16_t slot_mask = 0;
  StorageQueueEntry parsed[MAX_SYNC_QUEUE];
  memset(parsed, 0, sizeof(parsed));

  for (uint8_t i = 0; i < count; i++) {
    const uint8_t *p = &buf[QUEUE_HEADER_SIZE + (size_t)i * QUEUE_ENTRY_SIZE];
    StorageQueueEntry *e = &parsed[i];
    e->match_id = read_u32_le(&p[0]);
    e->start_timestamp = read_u32_le(&p[4]);
    e->end_timestamp = read_u32_le(&p[8]);
    e->history_len = read_u16_le(&p[12]);
    e->format = p[14];
    e->deuce_rule = p[15];
    e->status = p[16];
    e->data_slot = p[17];

    if (e->match_id == 0 || e->history_len == 0 || e->history_len > MAX_HISTORY ||
        !storage_is_valid_format((int32_t)e->format) ||
        !storage_is_valid_deuce_rule((int32_t)e->deuce_rule) ||
        !is_valid_status(e->status) || e->data_slot >= MAX_SYNC_QUEUE) {
      return;
    }
    uint16_t bit = (uint16_t)(1U << e->data_slot);
    if ((slot_mask & bit) != 0) {
      return;
    }
    slot_mask |= bit;

    if (e->match_id > last_id && e->match_id <= 0x7FFFFFFFU) {
      last_id = e->match_id;
    }
  }

  store->queue_count = count;
  store->last_match_id = last_id;
  memcpy(store->entries, parsed, sizeof(parsed));
}

void storage_default_settings(WatchSettings *out_settings) {
  if (!out_settings) {
    return;
  }
  out_settings->default_format = FORMAT_BEST_OF_3;
  out_settings->default_deuce_rule = DEUCE_GOLDEN_POINT;
  out_settings->haptics_enabled = true;
  out_settings->button_map[GESTURE_UP_SINGLE] = OUTCOME_ME_WINNER;
  out_settings->button_map[GESTURE_UP_DOUBLE] = OUTCOME_PARTNER_WINNER;
  out_settings->button_map[GESTURE_UP_LONG] = OUTCOME_OPP_UE;
  out_settings->button_map[GESTURE_DOWN_SINGLE] = OUTCOME_ME_UE;
  out_settings->button_map[GESTURE_DOWN_DOUBLE] = OUTCOME_PARTNER_UE;
  out_settings->button_map[GESTURE_DOWN_LONG] = OUTCOME_OPP_WINNER;
}

bool storage_validate_button_map(const PointOutcome map[GESTURE_COUNT]) {
  if (!map) {
    return false;
  }
  uint8_t seen_mask = 0;
  for (int i = 0; i < GESTURE_COUNT; i++) {
    int v = (int)map[i];
    if (v < 0 || v >= OUTCOME_COUNT) {
      return false;
    }
    uint8_t bit = (uint8_t)(1U << v);
    if ((seen_mask & bit) != 0) {
      return false;
    }
    seen_mask |= bit;
  }
  return seen_mask == (uint8_t)((1U << OUTCOME_COUNT) - 1U);
}

void storage_init(StorageStore *store, const StorageBackend *backend) {
  if (!store) {
    return;
  }
  memset(store, 0, sizeof(*store));
  store->backend = backend;
  load_queue_index(store);
}

uint32_t storage_next_match_id(StorageStore *store, uint32_t now_timestamp) {
  uint32_t candidate = now_timestamp & 0x7FFFFFFFU;
  if (candidate == 0) {
    candidate = 1U;
  }
  if (store) {
    if (candidate <= store->last_match_id) {
      candidate = store->last_match_id + 1U;
      if (candidate > 0x7FFFFFFFU || candidate == 0) {
        candidate = 1U;
      }
    }
    store->last_match_id = candidate;
    save_queue_index(store);
  }
  return candidate;
}

bool storage_load_settings(StorageStore *store, WatchSettings *out_settings) {
  if (!out_settings) {
    return false;
  }
  storage_default_settings(out_settings);
  if (!store || !store->backend || !store->backend->exists || !store->backend->read_data) {
    return false;
  }
  if (!store->backend->exists(PERSIST_KEY_SETTINGS, store->backend->ctx)) {
    return false;
  }

  uint8_t buf[SETTINGS_BLOB_SIZE];
  int read = store->backend->read_data(PERSIST_KEY_SETTINGS, buf, sizeof(buf),
                                       store->backend->ctx);
  if (read != (int)sizeof(buf)) {
    return false;
  }
  if (buf[0] != 'P' || buf[1] != 'G' || buf[2] != STORAGE_SCHEMA_VERSION) {
    return false;
  }
  if (!storage_is_valid_format((int32_t)buf[3]) ||
      !storage_is_valid_deuce_rule((int32_t)buf[4])) {
    return false;
  }

  WatchSettings parsed;
  parsed.default_format = (MatchFormat)buf[3];
  parsed.default_deuce_rule = (DeuceRule)buf[4];
  parsed.haptics_enabled = (buf[5] != 0);
  for (int i = 0; i < GESTURE_COUNT; i++) {
    parsed.button_map[i] = (PointOutcome)buf[6 + i];
  }
  if (!storage_validate_button_map(parsed.button_map)) {
    return false;
  }

  *out_settings = parsed;
  return true;
}

StorageResult storage_save_settings(StorageStore *store, const WatchSettings *settings) {
  if (!store || !store->backend || !store->backend->write_data || !settings) {
    return STORAGE_ERR_INVALID_ARG;
  }
  if (!storage_is_valid_format((int32_t)settings->default_format) ||
      !storage_is_valid_deuce_rule((int32_t)settings->default_deuce_rule) ||
      !storage_validate_button_map(settings->button_map)) {
    return STORAGE_ERR_INVALID_ARG;
  }

  uint8_t buf[SETTINGS_BLOB_SIZE];
  buf[0] = 'P';
  buf[1] = 'G';
  buf[2] = STORAGE_SCHEMA_VERSION;
  buf[3] = (uint8_t)settings->default_format;
  buf[4] = (uint8_t)settings->default_deuce_rule;
  buf[5] = settings->haptics_enabled ? 1U : 0U;
  for (int i = 0; i < GESTURE_COUNT; i++) {
    buf[6 + i] = (uint8_t)settings->button_map[i];
  }

  int written = store->backend->write_data(PERSIST_KEY_SETTINGS, buf, sizeof(buf),
                                           store->backend->ctx);
  return (written == (int)sizeof(buf)) ? STORAGE_OK : STORAGE_ERR_IO;
}

bool storage_load_active_match(StorageStore *store, ActiveMatchLog *out_log) {
  if (!store || !store->backend || !store->backend->exists || !store->backend->read_data ||
      !out_log) {
    return false;
  }
  if (!store->backend->exists(PERSIST_KEY_ACTIVE_META, store->backend->ctx)) {
    return false;
  }

  uint8_t meta[ACTIVE_META_BLOB_SIZE];
  int read = store->backend->read_data(PERSIST_KEY_ACTIVE_META, meta, sizeof(meta),
                                       store->backend->ctx);
  if (read != (int)sizeof(meta)) {
    return false;
  }
  if (meta[0] != 'P' || meta[1] != 'A' || meta[2] != STORAGE_SCHEMA_VERSION) {
    return false;
  }
  if (!storage_is_valid_format((int32_t)meta[3]) ||
      !storage_is_valid_deuce_rule((int32_t)meta[4])) {
    return false;
  }

  uint16_t history_len = read_u16_le(&meta[6]);
  uint32_t match_id = read_u32_le(&meta[8]);
  uint32_t start_timestamp = read_u32_le(&meta[12]);
  if (history_len > MAX_HISTORY || match_id == 0) {
    return false;
  }

  ActiveMatchLog parsed;
  memset(&parsed, 0, sizeof(parsed));
  parsed.match_id = match_id;
  parsed.start_timestamp = start_timestamp;
  parsed.format = (MatchFormat)meta[3];
  parsed.deuce_rule = (DeuceRule)meta[4];
  parsed.history_len = history_len;

  if (history_len > 0) {
    size_t expected_bytes = packed_history_bytes(history_len);
    if (!store->backend->exists(PERSIST_KEY_ACTIVE_POINTS, store->backend->ctx)) {
      return false;
    }
    int pts_read = store->backend->read_data(PERSIST_KEY_ACTIVE_POINTS,
                                             parsed.packed_history,
                                             expected_bytes,
                                             store->backend->ctx);
    if (pts_read != (int)expected_bytes) {
      return false;
    }
    if (!validate_packed_points(parsed.packed_history, history_len)) {
      return false;
    }
  }

  if (match_id > store->last_match_id && match_id <= 0x7FFFFFFFU) {
    store->last_match_id = match_id;
  }

  *out_log = parsed;
  return true;
}

StorageResult storage_save_active_match(StorageStore *store, const ActiveMatchLog *log) {
  if (!store || !store->backend || !store->backend->write_data || !log) {
    return STORAGE_ERR_INVALID_ARG;
  }
  if (log->match_id == 0 || log->history_len > MAX_HISTORY ||
      !storage_is_valid_format((int32_t)log->format) ||
      !storage_is_valid_deuce_rule((int32_t)log->deuce_rule)) {
    return STORAGE_ERR_INVALID_ARG;
  }
  if (!validate_packed_points(log->packed_history, log->history_len)) {
    return STORAGE_ERR_INVALID_ARG;
  }

  if (log->history_len > 0) {
    size_t byte_len = packed_history_bytes(log->history_len);
    int pts_written = store->backend->write_data(PERSIST_KEY_ACTIVE_POINTS,
                                                 log->packed_history,
                                                 byte_len,
                                                 store->backend->ctx);
    if (pts_written != (int)byte_len) {
      return STORAGE_ERR_IO;
    }
  } else if (store->backend->exists && store->backend->delete_key &&
             store->backend->exists(PERSIST_KEY_ACTIVE_POINTS, store->backend->ctx)) {
    store->backend->delete_key(PERSIST_KEY_ACTIVE_POINTS, store->backend->ctx);
  }

  uint8_t meta[ACTIVE_META_BLOB_SIZE];
  meta[0] = 'P';
  meta[1] = 'A';
  meta[2] = STORAGE_SCHEMA_VERSION;
  meta[3] = (uint8_t)log->format;
  meta[4] = (uint8_t)log->deuce_rule;
  meta[5] = 0;
  write_u16_le(&meta[6], log->history_len);
  write_u32_le(&meta[8], log->match_id);
  write_u32_le(&meta[12], log->start_timestamp);

  int written = store->backend->write_data(PERSIST_KEY_ACTIVE_META, meta, sizeof(meta),
                                           store->backend->ctx);
  if (written != (int)sizeof(meta)) {
    return STORAGE_ERR_IO;
  }

  if (log->match_id > store->last_match_id && log->match_id <= 0x7FFFFFFFU) {
    store->last_match_id = log->match_id;
  }
  return STORAGE_OK;
}

StorageResult storage_clear_active_match(StorageStore *store) {
  if (!store || !store->backend || !store->backend->delete_key) {
    return STORAGE_ERR_INVALID_ARG;
  }
  if (!store->backend->exists ||
      store->backend->exists(PERSIST_KEY_ACTIVE_META, store->backend->ctx)) {
    store->backend->delete_key(PERSIST_KEY_ACTIVE_META, store->backend->ctx);
  }
  if (!store->backend->exists ||
      store->backend->exists(PERSIST_KEY_ACTIVE_POINTS, store->backend->ctx)) {
    store->backend->delete_key(PERSIST_KEY_ACTIVE_POINTS, store->backend->ctx);
  }
  return STORAGE_OK;
}

uint8_t storage_queue_count(const StorageStore *store) {
  return store ? store->queue_count : 0;
}

bool storage_queue_is_full(const StorageStore *store) {
  return store ? (store->queue_count >= MAX_SYNC_QUEUE) : false;
}

static uint8_t find_free_data_slot(const StorageStore *store) {
  uint16_t used_mask = 0;
  for (uint8_t i = 0; i < store->queue_count; i++) {
    used_mask |= (uint16_t)(1U << store->entries[i].data_slot);
  }
  for (uint8_t slot = 0; slot < MAX_SYNC_QUEUE; slot++) {
    if ((used_mask & (uint16_t)(1U << slot)) == 0) {
      return slot;
    }
  }
  return 0;
}

StorageResult storage_queue_enqueue(StorageStore *store, const ActiveMatchLog *log,
                                    MatchStatus status, uint32_t end_timestamp,
                                    bool drop_oldest) {
  if (!store || !store->backend || !store->backend->write_data || !log) {
    return STORAGE_ERR_INVALID_ARG;
  }
  if (log->history_len == 0) {
    return STORAGE_ERR_EMPTY_MATCH;
  }
  if (log->match_id == 0 || log->history_len > MAX_HISTORY ||
      !storage_is_valid_format((int32_t)log->format) ||
      !storage_is_valid_deuce_rule((int32_t)log->deuce_rule) ||
      !is_valid_status((uint8_t)status) ||
      !validate_packed_points(log->packed_history, log->history_len)) {
    return STORAGE_ERR_INVALID_ARG;
  }

  bool dropping = false;
  uint8_t target_slot = 0;
  if (store->queue_count >= MAX_SYNC_QUEUE) {
    if (!drop_oldest) {
      return STORAGE_ERR_QUEUE_FULL;
    }
    dropping = true;
    target_slot = store->entries[0].data_slot;
  } else {
    target_slot = find_free_data_slot(store);
  }

  size_t byte_len = packed_history_bytes(log->history_len);
  uint32_t data_key = PERSIST_KEY_QUEUE_POINTS_BASE + (uint32_t)target_slot;
  int pts_written = store->backend->write_data(data_key, log->packed_history,
                                               byte_len, store->backend->ctx);
  if (pts_written != (int)byte_len) {
    return STORAGE_ERR_IO;
  }

  StorageQueueEntry next_entries[MAX_SYNC_QUEUE];
  uint8_t next_count = store->queue_count;
  uint32_t prev_last_id = store->last_match_id;
  memcpy(next_entries, store->entries, sizeof(next_entries));

  if (dropping) {
    memmove(&next_entries[0], &next_entries[1],
            (MAX_SYNC_QUEUE - 1) * sizeof(StorageQueueEntry));
    next_count = MAX_SYNC_QUEUE - 1;
  }

  StorageQueueEntry *entry = &next_entries[next_count];
  entry->match_id = log->match_id;
  entry->start_timestamp = log->start_timestamp;
  entry->end_timestamp = end_timestamp;
  entry->history_len = log->history_len;
  entry->format = (uint8_t)log->format;
  entry->deuce_rule = (uint8_t)log->deuce_rule;
  entry->status = (uint8_t)status;
  entry->data_slot = target_slot;
  next_count++;

  StorageQueueEntry saved_entries[MAX_SYNC_QUEUE];
  uint8_t saved_count = store->queue_count;
  memcpy(saved_entries, store->entries, sizeof(saved_entries));

  memcpy(store->entries, next_entries, sizeof(next_entries));
  store->queue_count = next_count;
  if (log->match_id > store->last_match_id && log->match_id <= 0x7FFFFFFFU) {
    store->last_match_id = log->match_id;
  }

  StorageResult res = save_queue_index(store);
  if (res != STORAGE_OK) {
    memcpy(store->entries, saved_entries, sizeof(saved_entries));
    store->queue_count = saved_count;
    store->last_match_id = prev_last_id;
    return res;
  }
  return STORAGE_OK;
}

StorageResult storage_queue_peek_at(const StorageStore *store, uint8_t index,
                                    MatchRecord *out_record) {
  if (!store || !store->backend || !store->backend->read_data || !out_record) {
    return STORAGE_ERR_INVALID_ARG;
  }
  if (index >= store->queue_count) {
    return STORAGE_ERR_NOT_FOUND;
  }

  const StorageQueueEntry *e = &store->entries[index];
  MatchRecord rec;
  memset(&rec, 0, sizeof(rec));
  rec.match_id = e->match_id;
  rec.start_timestamp = e->start_timestamp;
  rec.end_timestamp = e->end_timestamp;
  rec.format = (MatchFormat)e->format;
  rec.deuce_rule = (DeuceRule)e->deuce_rule;
  rec.status = (MatchStatus)e->status;
  rec.history_len = e->history_len;

  size_t expected_bytes = packed_history_bytes(e->history_len);
  uint32_t data_key = PERSIST_KEY_QUEUE_POINTS_BASE + (uint32_t)e->data_slot;
  int read = store->backend->read_data(data_key, rec.packed_history, expected_bytes,
                                       store->backend->ctx);
  if (read != (int)expected_bytes) {
    return STORAGE_ERR_IO;
  }
  if (!validate_packed_points(rec.packed_history, rec.history_len)) {
    return STORAGE_ERR_IO;
  }

  *out_record = rec;
  return STORAGE_OK;
}

StorageResult storage_queue_peek_oldest(const StorageStore *store, MatchRecord *out_record) {
  return storage_queue_peek_at(store, 0, out_record);
}

StorageResult storage_queue_ack(StorageStore *store, uint32_t match_id) {
  if (!store || !store->backend || !store->backend->write_data || match_id == 0) {
    return STORAGE_ERR_INVALID_ARG;
  }

  int found = -1;
  for (uint8_t i = 0; i < store->queue_count; i++) {
    if (store->entries[i].match_id == match_id) {
      found = (int)i;
      break;
    }
  }
  if (found < 0) {
    return STORAGE_ERR_NOT_FOUND;
  }

  StorageQueueEntry saved_entries[MAX_SYNC_QUEUE];
  uint8_t saved_count = store->queue_count;
  memcpy(saved_entries, store->entries, sizeof(saved_entries));

  uint8_t freed_slot = store->entries[found].data_slot;
  uint8_t tail_count = (uint8_t)(store->queue_count - 1U - (uint8_t)found);
  if (tail_count > 0) {
    memmove(&store->entries[found], &store->entries[found + 1],
            (size_t)tail_count * sizeof(StorageQueueEntry));
  }
  store->queue_count--;
  memset(&store->entries[store->queue_count], 0, sizeof(StorageQueueEntry));

  StorageResult res = save_queue_index(store);
  if (res != STORAGE_OK) {
    memcpy(store->entries, saved_entries, sizeof(saved_entries));
    store->queue_count = saved_count;
    return res;
  }

  if (store->backend->delete_key) {
    uint32_t data_key = PERSIST_KEY_QUEUE_POINTS_BASE + (uint32_t)freed_slot;
    if (!store->backend->exists || store->backend->exists(data_key, store->backend->ctx)) {
      store->backend->delete_key(data_key, store->backend->ctx);
    }
  }
  return STORAGE_OK;
}

#ifdef PBL_SDK_3
static bool pebble_exists(uint32_t key, void *ctx) {
  (void)ctx;
  return persist_exists(key);
}

static int pebble_read_data(uint32_t key, void *buf, size_t buf_size, void *ctx) {
  (void)ctx;
  return persist_read_data(key, buf, buf_size);
}

static int pebble_write_data(uint32_t key, const void *data, size_t size, void *ctx) {
  (void)ctx;
  return persist_write_data(key, data, size);
}

static int pebble_delete_key(uint32_t key, void *ctx) {
  (void)ctx;
  return (int)persist_delete(key);
}

static const StorageBackend s_pebble_backend = {
  .exists = pebble_exists,
  .read_data = pebble_read_data,
  .write_data = pebble_write_data,
  .delete_key = pebble_delete_key,
  .ctx = NULL
};

const StorageBackend *storage_pebble_backend(void) {
  return &s_pebble_backend;
}
#endif
