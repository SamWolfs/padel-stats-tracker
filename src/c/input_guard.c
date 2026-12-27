#include "input_guard.h"

#include <string.h>

void input_guard_init(InputGuard *guard) {
  memset(guard, 0, sizeof(*guard));
}

bool input_guard_allow_point(const InputGuard *guard) {
  return !guard->point_cooldown_active;
}

void input_guard_start_point_cooldown(InputGuard *guard) {
  guard->point_cooldown_active = true;
}

void input_guard_clear_point_cooldown(InputGuard *guard) {
  guard->point_cooldown_active = false;
}

BackPressAction input_guard_on_back_press(InputGuard *guard) {
  if (guard->back_armed) {
    guard->back_armed = false;
    return BACK_ACTION_EXIT;
  }

  guard->back_armed = true;
  return BACK_ACTION_SHOW_HINT;
}

void input_guard_disarm_back(InputGuard *guard) {
  guard->back_armed = false;
}
