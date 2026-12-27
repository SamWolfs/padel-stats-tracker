#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "haptics.h"

static void assert_pattern(const uint32_t *got, size_t got_len,
                           const uint32_t *exp, size_t exp_len) {
  assert(got_len == exp_len);
  for (size_t i = 0; i < exp_len; i++) {
    assert(got[i] == exp[i]);
  }
}

int main(void) {
  uint32_t buf[HAPTICS_MAX_SEGMENTS];
  size_t len;

  const uint32_t exp_me_w[] = { 50 };
  len = haptics_build_outcome_pattern(OUTCOME_ME_WINNER, MILESTONE_NONE, buf, HAPTICS_MAX_SEGMENTS);
  assert_pattern(buf, len, exp_me_w, 1);

  const uint32_t exp_ptr_w[] = { 45, 50, 45 };
  len = haptics_build_outcome_pattern(OUTCOME_PARTNER_WINNER, MILESTONE_NONE, buf, HAPTICS_MAX_SEGMENTS);
  assert_pattern(buf, len, exp_ptr_w, 3);

  const uint32_t exp_opp_ue[] = { 110, 50, 45 };
  len = haptics_build_outcome_pattern(OUTCOME_OPP_UE, MILESTONE_NONE, buf, HAPTICS_MAX_SEGMENTS);
  assert_pattern(buf, len, exp_opp_ue, 3);

  const uint32_t exp_me_ue[] = { 200 };
  len = haptics_build_outcome_pattern(OUTCOME_ME_UE, MILESTONE_NONE, buf, HAPTICS_MAX_SEGMENTS);
  assert_pattern(buf, len, exp_me_ue, 1);

  const uint32_t exp_ptr_ue[] = { 150, 60, 150 };
  len = haptics_build_outcome_pattern(OUTCOME_PARTNER_UE, MILESTONE_NONE, buf, HAPTICS_MAX_SEGMENTS);
  assert_pattern(buf, len, exp_ptr_ue, 3);

  const uint32_t exp_opp_w[] = { 220, 60, 120 };
  len = haptics_build_outcome_pattern(OUTCOME_OPP_WINNER, MILESTONE_NONE, buf, HAPTICS_MAX_SEGMENTS);
  assert_pattern(buf, len, exp_opp_w, 3);

  const uint32_t exp_undo[] = { 30, 35, 30, 35, 30 };
  len = haptics_build_undo_pattern(buf, HAPTICS_MAX_SEGMENTS);
  assert_pattern(buf, len, exp_undo, 5);

  /* Set and Match milestones append a subtle double-tap pulse (odd total length preserved) */
  len = haptics_build_outcome_pattern(OUTCOME_ME_WINNER, MILESTONE_SET_WON, buf, HAPTICS_MAX_SEGMENTS);
  assert(len == 5);
  assert(buf[0] == 50);

  len = haptics_build_outcome_pattern(OUTCOME_PARTNER_WINNER, MILESTONE_MATCH_WON, buf, HAPTICS_MAX_SEGMENTS);
  assert(len == 7);
  assert(buf[0] == 45 && buf[1] == 50 && buf[2] == 45);

  const uint32_t exp_warning[] = { 120, 60, 120, 60, 120 };
  len = haptics_build_warning_pattern(buf, HAPTICS_MAX_SEGMENTS);
  assert_pattern(buf, len, exp_warning, 5);

  /* Silenced calls are clean no-ops */
  haptics_play_outcome(OUTCOME_ME_WINNER, MILESTONE_MATCH_WON, false);
  haptics_play_undo(false);
  haptics_play_warning(false);

  printf("PASS test_haptics (all 8 patterns + Set/Match milestones + mute)\n");
  return 0;
}
