#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "app_state.h"
#include "haptics.h"
#include "scoring.h"
#include "storage.h"
#include "watch_settings.h"

#define MOCK_MAX_KEYS 16

typedef struct {
  bool used;
  uint32_t key;
  size_t size;
  uint8_t data[STORAGE_MAX_KEY_BYTES];
} MockKey;

typedef struct {
  MockKey keys[MOCK_MAX_KEYS];
} MockFlash;

static MockKey *find_key(MockFlash *flash, uint32_t key) {
  for (int i = 0; i < MOCK_MAX_KEYS; i++) {
    if (flash->keys[i].used && flash->keys[i].key == key) {
      return &flash->keys[i];
    }
  }
  return NULL;
}

static bool mock_exists(uint32_t key, void *ctx) {
  return find_key((MockFlash *)ctx, key) != NULL;
}

static int mock_get_size(uint32_t key, void *ctx) {
  MockKey *k = find_key((MockFlash *)ctx, key);
  return k ? (int)k->size : -9;
}

static int mock_read(uint32_t key, void *buf, size_t buf_size, void *ctx) {
  MockKey *k = find_key((MockFlash *)ctx, key);
  if (!k) {
    return -9;
  }
  size_t n = k->size < buf_size ? k->size : buf_size;
  memcpy(buf, k->data, n);
  return (int)n;
}

static int mock_write(uint32_t key, const void *data, size_t size, void *ctx) {
  MockFlash *flash = (MockFlash *)ctx;
  if (!data || size == 0 || size > STORAGE_MAX_KEY_BYTES) {
    return -4;
  }
  MockKey *k = find_key(flash, key);
  if (!k) {
    for (int i = 0; i < MOCK_MAX_KEYS; i++) {
      if (!flash->keys[i].used) {
        k = &flash->keys[i];
        k->used = true;
        k->key = key;
        break;
      }
    }
  }
  if (!k) {
    return -6;
  }
  memcpy(k->data, data, size);
  k->size = size;
  return (int)size;
}

static int mock_delete(uint32_t key, void *ctx) {
  MockKey *k = find_key((MockFlash *)ctx, key);
  if (!k) {
    return -9;
  }
  memset(k, 0, sizeof(*k));
  return 1;
}

static StorageBackend make_backend(MockFlash *flash) {
  return (StorageBackend) {
    .exists = mock_exists,
    .get_size = mock_get_size,
    .read_data = mock_read,
    .write_data = mock_write,
    .delete_key = mock_delete,
    .ctx = flash
  };
}

static void test_decode_and_validate_settings_payload(void) {
  WatchSettings out;
  storage_default_settings(&out);

  /* Valid custom cross-polarity 1-to-1 permutation */
  const uint8_t valid_map[GESTURE_COUNT] = { 3, 4, 5, 0, 1, 2 };
  assert(watch_settings_decode_and_validate(
      FORMAT_SUPER_TIEBREAK, DEUCE_ADVANTAGE, 0,
      valid_map, sizeof(valid_map), &out));
  assert(out.default_format == FORMAT_SUPER_TIEBREAK);
  assert(out.default_deuce_rule == DEUCE_ADVANTAGE);
  assert(out.haptics_enabled == false);
  for (int i = 0; i < GESTURE_COUNT; i++) {
    assert(out.button_map[i] == (PointOutcome)valid_map[i]);
  }

  /* Snapshot before invalid decode attempts: out must remain untouched on failure */
  WatchSettings snapshot = out;

  /* Reject invalid format bounds */
  assert(!watch_settings_decode_and_validate(-1, 0, 1, valid_map, 6, &out));
  assert(!watch_settings_decode_and_validate(3, 0, 1, valid_map, 6, &out));

  /* Reject invalid deuce_rule bounds */
  assert(!watch_settings_decode_and_validate(0, -1, 1, valid_map, 6, &out));
  assert(!watch_settings_decode_and_validate(0, 2, 1, valid_map, 6, &out));

  /* Reject invalid haptics bounds */
  assert(!watch_settings_decode_and_validate(0, 0, -1, valid_map, 6, &out));
  assert(!watch_settings_decode_and_validate(0, 0, 2, valid_map, 6, &out));

  /* Reject wrong button map lengths or NULL */
  assert(!watch_settings_decode_and_validate(0, 0, 1, NULL, 6, &out));
  assert(!watch_settings_decode_and_validate(0, 0, 1, valid_map, 5, &out));
  assert(!watch_settings_decode_and_validate(0, 0, 1, valid_map, 7, &out));

  /* Reject duplicate outcome (missing OUTCOME_PARTNER_WINNER) */
  const uint8_t dup_map[GESTURE_COUNT] = { 0, 0, 2, 3, 4, 5 };
  assert(!watch_settings_decode_and_validate(0, 0, 1, dup_map, 6, &out));

  /* Reject out-of-range outcome */
  const uint8_t oob_map[GESTURE_COUNT] = { 0, 1, 2, 3, 4, 6 };
  assert(!watch_settings_decode_and_validate(0, 0, 1, oob_map, 6, &out));

  assert(memcmp(&out, &snapshot, sizeof(out)) == 0);
  printf("PASS test_decode_and_validate_settings_payload\n");
}

static void test_apply_settings_at_zero_vs_mid_match(void) {
  MockFlash flash;
  memset(&flash, 0, sizeof(flash));
  StorageBackend backend = make_backend(&flash);
  StorageStore store;
  storage_init(&store, &backend);

  WatchSettings current;
  storage_default_settings(&current);

  ActiveMatchLog log;
  DerivedMatchState state;
  scoring_log_init(&log, 1001, 1770000000U, current.default_format, current.default_deuce_rule);
  scoring_replay(&log, &state);
  assert(storage_save_active_match(&store, &log) == STORAGE_OK);

  /* At history_len == 0: default format and deuce rule apply immediately */
  WatchSettings incoming_zero = current;
  incoming_zero.default_format = FORMAT_SUPER_TIEBREAK;
  incoming_zero.default_deuce_rule = DEUCE_ADVANTAGE;
  incoming_zero.haptics_enabled = false;
  incoming_zero.button_map[GESTURE_UP_SINGLE] = OUTCOME_OPP_UE;
  incoming_zero.button_map[GESTURE_UP_LONG] = OUTCOME_ME_WINNER;

  bool rules_applied_now = false;
  assert(watch_settings_apply(&store, &current, &log, &state, &incoming_zero, &rules_applied_now));
  assert(rules_applied_now == true);
  assert(log.format == FORMAT_SUPER_TIEBREAK);
  assert(log.deuce_rule == DEUCE_ADVANTAGE);
  assert(current.haptics_enabled == false);
  assert(current.button_map[GESTURE_UP_SINGLE] == OUTCOME_OPP_UE);

  /* Persisted to flash across restart */
  StorageStore restarted;
  storage_init(&restarted, &backend);
  WatchSettings persisted_cfg;
  ActiveMatchLog persisted_log;
  assert(storage_load_settings(&restarted, &persisted_cfg));
  assert(persisted_cfg.default_format == FORMAT_SUPER_TIEBREAK);
  assert(persisted_cfg.default_deuce_rule == DEUCE_ADVANTAGE);
  assert(persisted_cfg.haptics_enabled == false);
  assert(persisted_cfg.button_map[GESTURE_UP_SINGLE] == OUTCOME_OPP_UE);
  assert(storage_load_active_match(&restarted, &persisted_log));
  assert(persisted_log.format == FORMAT_SUPER_TIEBREAK);
  assert(persisted_log.deuce_rule == DEUCE_ADVANTAGE);

  /* Record 2 points -> rules are now locked for this active match */
  assert(scoring_record_point(&log, &state, current.button_map[GESTURE_UP_SINGLE], NULL));
  assert(scoring_record_point(&log, &state, current.button_map[GESTURE_DOWN_SINGLE], NULL));
  assert(log.history_len == 2);
  assert(scoring_log_get(&log, 0) == OUTCOME_OPP_UE);
  assert(scoring_log_get(&log, 1) == OUTCOME_ME_UE);

  /* Mid-match push: button mapping + haptics apply immediately, format/deuce wait for next match */
  WatchSettings incoming_mid;
  storage_default_settings(&incoming_mid);
  incoming_mid.default_format = FORMAT_OPEN_ENDED;
  incoming_mid.default_deuce_rule = DEUCE_GOLDEN_POINT;
  incoming_mid.haptics_enabled = true;
  /* Cross-polarity swap: UP_SINGLE -> ME_UE, DOWN_SINGLE -> ME_WINNER */
  incoming_mid.button_map[GESTURE_UP_SINGLE] = OUTCOME_ME_UE;
  incoming_mid.button_map[GESTURE_DOWN_SINGLE] = OUTCOME_ME_WINNER;

  rules_applied_now = true;
  assert(watch_settings_apply(&store, &current, &log, &state, &incoming_mid, &rules_applied_now));
  assert(rules_applied_now == false);

  /* Active match rules remain locked and prior history is untouched */
  assert(log.format == FORMAT_SUPER_TIEBREAK);
  assert(log.deuce_rule == DEUCE_ADVANTAGE);
  assert(log.history_len == 2);
  assert(scoring_log_get(&log, 0) == OUTCOME_OPP_UE);
  assert(scoring_log_get(&log, 1) == OUTCOME_ME_UE);

  /* Defaults for next match, haptics, and button map updated immediately */
  assert(current.default_format == FORMAT_OPEN_ENDED);
  assert(current.default_deuce_rule == DEUCE_GOLDEN_POINT);
  assert(current.haptics_enabled == true);
  assert(current.button_map[GESTURE_UP_SINGLE] == OUTCOME_ME_UE);
  assert(current.button_map[GESTURE_DOWN_SINGLE] == OUTCOME_ME_WINNER);

  /* Haptic pattern follows the mapped Point Outcome (ME_UE), not the physical UP button */
  uint32_t mapped_pat[HAPTICS_MAX_SEGMENTS];
  uint32_t expected_ue_pat[HAPTICS_MAX_SEGMENTS];
  size_t mapped_len = haptics_build_outcome_pattern(
      current.button_map[GESTURE_UP_SINGLE], MILESTONE_NONE, mapped_pat, HAPTICS_MAX_SEGMENTS);
  size_t expected_len = haptics_build_outcome_pattern(
      OUTCOME_ME_UE, MILESTONE_NONE, expected_ue_pat, HAPTICS_MAX_SEGMENTS);
  assert(mapped_len == expected_len);
  assert(memcmp(mapped_pat, expected_ue_pat, mapped_len * sizeof(uint32_t)) == 0);

  /* Invalid settings push is rejected without altering live settings or flash */
  WatchSettings invalid = current;
  invalid.button_map[GESTURE_UP_DOUBLE] = invalid.button_map[GESTURE_UP_SINGLE];
  assert(!watch_settings_apply(&store, &current, &log, &state, &invalid, &rules_applied_now));
  assert(current.button_map[GESTURE_UP_DOUBLE] == OUTCOME_PARTNER_WINNER);

  printf("PASS test_apply_settings_at_zero_vs_mid_match\n");
}

int main(void) {
  test_decode_and_validate_settings_payload();
  test_apply_settings_at_zero_vs_mid_match();
  printf("\nC watch_settings tests: 2 passed, 0 failed\n");
  return 0;
}
