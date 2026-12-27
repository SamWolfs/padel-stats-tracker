#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "app_state.h"
#include "scoring.h"
#include "ui_format.h"

static void test_deuce_badges_and_labels(void) {
  assert(strcmp(ui_format_deuce_badge(DEUCE_GOLDEN_POINT), "GP") == 0);
  assert(strcmp(ui_format_deuce_badge(DEUCE_ADVANTAGE), "AD") == 0);
  assert(strcmp(ui_format_deuce_rule_label(DEUCE_GOLDEN_POINT), "Golden Point") == 0);
  assert(strcmp(ui_format_deuce_rule_label(DEUCE_ADVANTAGE), "Advantage") == 0);
  assert(strcmp(ui_format_match_format_label(FORMAT_BEST_OF_3), "Best of 3") == 0);
  assert(strcmp(ui_format_match_format_label(FORMAT_SUPER_TIEBREAK), "Super-Tiebreak") == 0);
  assert(strcmp(ui_format_match_format_label(FORMAT_OPEN_ENDED), "Open-Ended") == 0);
  assert(strcmp(ui_format_match_format_short(FORMAT_BEST_OF_3), "Bo3") == 0);
  assert(strcmp(ui_format_match_format_short(FORMAT_SUPER_TIEBREAK), "STB") == 0);
  assert(strcmp(ui_format_match_format_short(FORMAT_OPEN_ENDED), "Open") == 0);
  printf("PASS test_deuce_badges_and_labels\n");
}

static void test_score_line_formatting(void) {
  ActiveMatchLog log;
  DerivedMatchState st;
  char buf[32];

  scoring_log_init(&log, 1, 0, FORMAT_BEST_OF_3, DEUCE_ADVANTAGE);
  scoring_replay(&log, &st);
  ui_format_score_line(&log, &st, buf, sizeof(buf));
  assert(strcmp(buf, "0 - 0") == 0);

  /* Advantage: AD - 40 and 40 - AD */
  st.my_points = 4;
  st.opp_points = 3;
  ui_format_score_line(&log, &st, buf, sizeof(buf));
  assert(strcmp(buf, "AD - 40") == 0);

  st.my_points = 3;
  st.opp_points = 4;
  ui_format_score_line(&log, &st, buf, sizeof(buf));
  assert(strcmp(buf, "40 - AD") == 0);

  /* Tiebreak */
  st.is_tiebreak = true;
  st.my_points = 6;
  st.opp_points = 5;
  ui_format_score_line(&log, &st, buf, sizeof(buf));
  assert(strcmp(buf, "TB 6 - 5") == 0);

  /* Super-Tiebreak */
  st.is_tiebreak = false;
  st.is_super_tiebreak = true;
  st.my_points = 9;
  st.opp_points = 8;
  ui_format_score_line(&log, &st, buf, sizeof(buf));
  assert(strcmp(buf, "STB 9 - 8") == 0);

  /* Complete states */
  st.is_super_tiebreak = false;
  st.is_complete = true;
  st.our_team_won = true;
  ui_format_score_line(&log, &st, buf, sizeof(buf));
  assert(strcmp(buf, "MATCH WON") == 0);

  st.our_team_won = false;
  ui_format_score_line(&log, &st, buf, sizeof(buf));
  assert(strcmp(buf, "MATCH LOST") == 0);

  log.format = FORMAT_OPEN_ENDED;
  ui_format_score_line(&log, &st, buf, sizeof(buf));
  assert(strcmp(buf, "5 SETS DONE") == 0);

  printf("PASS test_score_line_formatting\n");
}

static void test_set_scores_and_net_diff(void) {
  DerivedMatchState st;
  memset(&st, 0, sizeof(st));
  char buf[40];

  st.current_set = 2;
  st.sets[0] = (SetScore){ 6, 4 };
  st.sets[1] = (SetScore){ 4, 6 };
  st.sets[2] = (SetScore){ 10, 8 };
  ui_format_set_scores(&st, buf, sizeof(buf));
  assert(strcmp(buf, "6-4  4-6  10-8") == 0);

  st.current_set = 4;
  st.sets[2] = (SetScore){ 6, 3 };
  st.sets[3] = (SetScore){ 2, 6 };
  st.sets[4] = (SetScore){ 5, 4 };
  ui_format_set_scores(&st, buf, sizeof(buf));
  assert(strcmp(buf, "6-4 4-6 6-3 2-6 5-4") == 0);

  ui_format_net_diff(7, buf, sizeof(buf));
  assert(strcmp(buf, "+7") == 0);
  ui_format_net_diff(0, buf, sizeof(buf));
  assert(strcmp(buf, "0") == 0);
  ui_format_net_diff(-4, buf, sizeof(buf));
  assert(strcmp(buf, "-4") == 0);

  printf("PASS test_set_scores_and_net_diff\n");
}

static void test_column_headers_and_polarity(void) {
  /* Default mapping: all Won on UP (0..2), all Lost on DOWN (3..5) */
  PointOutcome default_map[GESTURE_COUNT] = {
    OUTCOME_ME_WINNER,
    OUTCOME_PARTNER_WINNER,
    OUTCOME_OPP_UE,
    OUTCOME_ME_UE,
    OUTCOME_PARTNER_UE,
    OUTCOME_OPP_WINNER
  };
  assert(!ui_format_mapping_crosses_polarity(default_map));
  assert(strcmp(ui_format_won_column_header(default_map), "+ WON (UP)") == 0);
  assert(strcmp(ui_format_lost_column_header(default_map), "- LOST (DN)") == 0);

  /* Custom permutation that preserves UP=Won and DOWN=Lost keeps (UP)/(DN) subtitles */
  PointOutcome same_polarity[GESTURE_COUNT] = {
    OUTCOME_OPP_UE,
    OUTCOME_ME_WINNER,
    OUTCOME_PARTNER_WINNER,
    OUTCOME_OPP_WINNER,
    OUTCOME_ME_UE,
    OUTCOME_PARTNER_UE
  };
  assert(!ui_format_mapping_crosses_polarity(same_polarity));
  assert(strcmp(ui_format_won_column_header(same_polarity), "+ WON (UP)") == 0);
  assert(strcmp(ui_format_lost_column_header(same_polarity), "- LOST (DN)") == 0);

  /* Single cross-polarity swap drops (UP)/(DN) subtitles */
  PointOutcome swapped_one[GESTURE_COUNT] = {
    OUTCOME_ME_UE,           /* Lost outcome on UP */
    OUTCOME_PARTNER_WINNER,
    OUTCOME_OPP_UE,
    OUTCOME_ME_WINNER,       /* Won outcome on DOWN */
    OUTCOME_PARTNER_UE,
    OUTCOME_OPP_WINNER
  };
  assert(ui_format_mapping_crosses_polarity(swapped_one));
  assert(strcmp(ui_format_won_column_header(swapped_one), "+ WON") == 0);
  assert(strcmp(ui_format_lost_column_header(swapped_one), "- LOST") == 0);

  /* Full polarity inversion drops (UP)/(DN) subtitles */
  PointOutcome inverted[GESTURE_COUNT] = {
    OUTCOME_ME_UE,
    OUTCOME_PARTNER_UE,
    OUTCOME_OPP_WINNER,
    OUTCOME_ME_WINNER,
    OUTCOME_PARTNER_WINNER,
    OUTCOME_OPP_UE
  };
  assert(ui_format_mapping_crosses_polarity(inverted));
  assert(strcmp(ui_format_won_column_header(inverted), "+ WON") == 0);
  assert(strcmp(ui_format_lost_column_header(inverted), "- LOST") == 0);

  printf("PASS test_column_headers_and_polarity\n");
}

int main(void) {
  test_deuce_badges_and_labels();
  test_score_line_formatting();
  test_set_scores_and_net_diff();
  test_column_headers_and_polarity();
  printf("\nC ui_format tests: 4 passed, 0 failed\n");
  return 0;
}
