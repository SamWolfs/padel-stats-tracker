#include <assert.h>
#include <stdio.h>
#include <string.h>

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

int main(void) {
  test_deuce_badges_and_labels();
  test_score_line_formatting();
  test_set_scores_and_net_diff();
  printf("\nC ui_format tests: 3 passed, 0 failed\n");
  return 0;
}
