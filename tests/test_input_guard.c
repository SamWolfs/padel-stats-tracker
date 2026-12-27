#include <assert.h>
#include <stdio.h>

#include "input_guard.h"

static void test_point_cooldown_state_machine(void) {
  InputGuard g;
  input_guard_init(&g);

  assert(POINT_COOLDOWN_MS == 400U);
  assert(input_guard_allow_point(&g) == true);

  input_guard_start_point_cooldown(&g);
  assert(input_guard_allow_point(&g) == false);

  input_guard_clear_point_cooldown(&g);
  assert(input_guard_allow_point(&g) == true);

  printf("PASS test_point_cooldown_state_machine\n");
}

static void test_back_double_press_exit_guard(void) {
  InputGuard g;
  input_guard_init(&g);

  /* First BACK shows hint, does not exit */
  assert(input_guard_on_back_press(&g) == BACK_ACTION_SHOW_HINT);

  /* Second BACK while armed exits */
  assert(input_guard_on_back_press(&g) == BACK_ACTION_EXIT);

  /* Disarming (timer expiry) requires two BACK presses again */
  input_guard_init(&g);
  assert(input_guard_on_back_press(&g) == BACK_ACTION_SHOW_HINT);
  input_guard_disarm_back(&g);
  assert(input_guard_on_back_press(&g) == BACK_ACTION_SHOW_HINT);
  assert(input_guard_on_back_press(&g) == BACK_ACTION_EXIT);

  printf("PASS test_back_double_press_exit_guard\n");
}

int main(void) {
  test_point_cooldown_state_machine();
  test_back_double_press_exit_guard();
  printf("\nC input_guard tests: 2 passed, 0 failed\n");
  return 0;
}
