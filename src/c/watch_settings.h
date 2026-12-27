#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "app_state.h"
#include "scoring.h"
#include "storage.h"

/*
 * Decodes and validates incoming WatchSettings fields from AppMessage.
 * Verifies Match Format bounds, Deuce Rule bounds, Haptics boolean (0/1),
 * and strict 1-to-1 permutation across all 6 Button Mapping gestures.
 * Leaves out_settings untouched when returning false.
 */
bool watch_settings_decode_and_validate(int32_t format,
                                        int32_t deuce_rule,
                                        int32_t haptics_enabled,
                                        const uint8_t *button_map_bytes,
                                        size_t button_map_len,
                                        WatchSettings *out_settings);

/*
 * Validates, persists, and applies incoming WatchSettings to live watch state.
 * - Button Mapping and Haptics take effect immediately (even mid-Match).
 * - Default Match Format and Deuce Rule apply immediately iff history_len == 0,
 *   otherwise they wait until the next Match.
 * Returns false if incoming settings are invalid without mutating state or flash.
 */
bool watch_settings_apply(StorageStore *store,
                          WatchSettings *current_settings,
                          ActiveMatchLog *match_log,
                          DerivedMatchState *match_state,
                          const WatchSettings *incoming,
                          bool *out_rules_applied_now);
