#include "watch_settings.h"

static bool is_valid_format_value(int32_t fmt) {
  return fmt >= (int32_t)FORMAT_BEST_OF_3 && fmt <= (int32_t)FORMAT_OPEN_ENDED;
}

static bool is_valid_deuce_value(int32_t rule) {
  return rule >= (int32_t)DEUCE_GOLDEN_POINT && rule <= (int32_t)DEUCE_ADVANTAGE;
}

bool watch_settings_decode_and_validate(int32_t format,
                                        int32_t deuce_rule,
                                        int32_t haptics_enabled,
                                        const uint8_t *button_map_bytes,
                                        size_t button_map_len,
                                        WatchSettings *out_settings) {
  if (!out_settings || !button_map_bytes || button_map_len != GESTURE_COUNT) {
    return false;
  }
  if (!is_valid_format_value(format) || !is_valid_deuce_value(deuce_rule)) {
    return false;
  }
  if (haptics_enabled != 0 && haptics_enabled != 1) {
    return false;
  }

  WatchSettings parsed;
  parsed.default_format = (MatchFormat)format;
  parsed.default_deuce_rule = (DeuceRule)deuce_rule;
  parsed.haptics_enabled = (haptics_enabled == 1);
  for (int i = 0; i < GESTURE_COUNT; i++) {
    parsed.button_map[i] = (PointOutcome)button_map_bytes[i];
  }

  if (!storage_validate_button_map(parsed.button_map)) {
    return false;
  }

  *out_settings = parsed;
  return true;
}

bool watch_settings_apply(StorageStore *store,
                          WatchSettings *current_settings,
                          ActiveMatchLog *match_log,
                          DerivedMatchState *match_state,
                          const WatchSettings *incoming,
                          bool *out_rules_applied_now) {
  if (!current_settings || !incoming) {
    return false;
  }
  if (!is_valid_format_value((int32_t)incoming->default_format) ||
      !is_valid_deuce_value((int32_t)incoming->default_deuce_rule) ||
      !storage_validate_button_map(incoming->button_map)) {
    return false;
  }

  if (store) {
    StorageResult save_res = storage_save_settings(store, incoming);
    if (save_res == STORAGE_ERR_INVALID_ARG) {
      return false;
    }
  }

  *current_settings = *incoming;

  bool applied_now = false;
  if (match_log && match_state) {
    applied_now = scoring_apply_rule_defaults(match_log, match_state,
                                              incoming->default_format,
                                              incoming->default_deuce_rule);
    if (applied_now && store) {
      storage_save_active_match(store, match_log);
    }
  }

  if (out_rules_applied_now) {
    *out_rules_applied_now = applied_now;
  }
  return true;
}
