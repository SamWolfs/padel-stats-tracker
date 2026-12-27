#include "ui_format.h"

#include <stdio.h>

const char *ui_format_deuce_badge(DeuceRule rule) {
  return rule == DEUCE_ADVANTAGE ? "AD" : "GP";
}

const char *ui_format_deuce_rule_label(DeuceRule rule) {
  return rule == DEUCE_ADVANTAGE ? "Advantage" : "Golden Point";
}

const char *ui_format_match_format_label(MatchFormat format) {
  switch (format) {
    case FORMAT_SUPER_TIEBREAK: return "Super-Tiebreak";
    case FORMAT_OPEN_ENDED: return "Open-Ended";
    case FORMAT_BEST_OF_3:
    default: return "Best of 3";
  }
}

const char *ui_format_match_format_short(MatchFormat format) {
  switch (format) {
    case FORMAT_SUPER_TIEBREAK: return "STB";
    case FORMAT_OPEN_ENDED: return "Open";
    case FORMAT_BEST_OF_3:
    default: return "Bo3";
  }
}

const char *ui_format_point_label(uint8_t pts) {
  switch (pts) {
    case 0: return "0";
    case 1: return "15";
    case 2: return "30";
    case 3: return "40";
    default: return "AD";
  }
}

void ui_format_set_scores(const DerivedMatchState *state, char *buf, size_t buf_size) {
  if (buf_size == 0) {
    return;
  }
  buf[0] = '\0';
  size_t pos = 0;
  uint8_t last_set = state->current_set;
  const char *sep = (last_set >= 3) ? " " : "  ";
  for (uint8_t i = 0; i <= last_set && i < MAX_SETS; i++) {
    int written = snprintf(buf + pos, buf_size - pos, "%s%u-%u",
                           i > 0 ? sep : "",
                           (unsigned)state->sets[i].my_games,
                           (unsigned)state->sets[i].opp_games);
    if (written <= 0 || (size_t)written >= buf_size - pos) {
      break;
    }
    pos += (size_t)written;
  }
}

void ui_format_score_line(const ActiveMatchLog *log, const DerivedMatchState *state,
                          char *buf, size_t buf_size) {
  if (buf_size == 0) {
    return;
  }
  if (state->is_complete) {
    if (log->format == FORMAT_OPEN_ENDED) {
      snprintf(buf, buf_size, "5 SETS DONE");
    } else {
      snprintf(buf, buf_size, "%s", state->our_team_won ? "MATCH WON" : "MATCH LOST");
    }
    return;
  }
  if (state->is_super_tiebreak) {
    snprintf(buf, buf_size, "STB %u - %u",
             (unsigned)state->my_points, (unsigned)state->opp_points);
    return;
  }
  if (state->is_tiebreak) {
    snprintf(buf, buf_size, "TB %u - %u",
             (unsigned)state->my_points, (unsigned)state->opp_points);
    return;
  }
  snprintf(buf, buf_size, "%s - %s",
           ui_format_point_label(state->my_points),
           ui_format_point_label(state->opp_points));
}

void ui_format_net_diff(int16_t diff, char *buf, size_t buf_size) {
  if (buf_size == 0) {
    return;
  }
  if (diff > 0) {
    snprintf(buf, buf_size, "+%d", (int)diff);
  } else {
    snprintf(buf, buf_size, "%d", (int)diff);
  }
}

bool ui_format_mapping_crosses_polarity(const PointOutcome button_map[GESTURE_COUNT]) {
  if (!button_map) {
    return false;
  }
  for (int i = GESTURE_UP_SINGLE; i <= GESTURE_UP_LONG; i++) {
    if (!scoring_is_our_team_point(button_map[i])) {
      return true;
    }
  }
  for (int i = GESTURE_DOWN_SINGLE; i <= GESTURE_DOWN_LONG; i++) {
    if (scoring_is_our_team_point(button_map[i])) {
      return true;
    }
  }
  return false;
}

const char *ui_format_won_column_header(const PointOutcome button_map[GESTURE_COUNT]) {
  return ui_format_mapping_crosses_polarity(button_map) ? "+ WON" : "+ WON (UP)";
}

const char *ui_format_lost_column_header(const PointOutcome button_map[GESTURE_COUNT]) {
  return ui_format_mapping_crosses_polarity(button_map) ? "- LOST" : "- LOST (DN)";
}
