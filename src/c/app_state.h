#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "scoring.h"

typedef enum {
  GESTURE_UP_SINGLE = 0,
  GESTURE_UP_DOUBLE = 1,
  GESTURE_UP_LONG = 2,
  GESTURE_DOWN_SINGLE = 3,
  GESTURE_DOWN_DOUBLE = 4,
  GESTURE_DOWN_LONG = 5,
  GESTURE_COUNT = 6
} ButtonGesture;

typedef struct {
  MatchFormat default_format;
  DeuceRule default_deuce_rule;
  bool haptics_enabled;
  PointOutcome button_map[GESTURE_COUNT];
} WatchSettings;

/*
 * Shared context passed to watch UI screens.
 * Action callbacks provide clean hooks for persistence & sync queue integration.
 */
typedef struct {
  ActiveMatchLog *match_log;
  DerivedMatchState *match_state;
  WatchSettings *settings;
  uint8_t (*get_pending_sync_count)(void);
  void (*on_undo_match_point)(void);
  void (*on_save_and_new_match)(void);
  void (*on_finish_and_save)(void);
  void (*on_discard_and_reset)(void);
  void (*on_settings_changed)(void);
  void (*on_sync_now)(void);
} AppContext;
