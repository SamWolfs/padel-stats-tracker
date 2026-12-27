#pragma once

#include <stdbool.h>
#include <stdint.h>

#define POINT_COOLDOWN_MS 400U
#define BACK_EXIT_WINDOW_MS 2000U

typedef enum {
  BACK_ACTION_SHOW_HINT = 0,
  BACK_ACTION_EXIT = 1
} BackPressAction;

/*
 * Timer-driven input guard state machine.
 * Driven by Pebble AppTimer expirations (monotonic RTOS ticks) rather than
 * wall-clock time_ms() to avoid BLE clock sync jumps and sub-second rollovers.
 */
typedef struct {
  bool point_cooldown_active;
  bool back_armed;
} InputGuard;

void input_guard_init(InputGuard *guard);

/* Returns true if UP/DOWN point input is allowed; false while in 400ms cooldown. */
bool input_guard_allow_point(const InputGuard *guard);

/* Marks the 400ms point cooldown active (caller starts POINT_COOLDOWN_MS timer). */
void input_guard_start_point_cooldown(InputGuard *guard);

/* Clears the point cooldown (on timer expiry or after Undo). */
void input_guard_clear_point_cooldown(InputGuard *guard);

/* Handles a BACK press: first arms exit window, second while armed exits. */
BackPressAction input_guard_on_back_press(InputGuard *guard);

/* Disarms pending BACK exit confirmation (when BACK_EXIT_WINDOW_MS timer expires). */
void input_guard_disarm_back(InputGuard *guard);
