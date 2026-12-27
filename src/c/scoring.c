#include "scoring.h"

#include <string.h>

static void set_packed_outcome(ActiveMatchLog *log, uint16_t index, PointOutcome outcome) {
  uint16_t byte_idx = (uint16_t)(index >> 1);
  uint8_t nibble = (uint8_t)(outcome & 0x0F);
  if ((index & 1U) == 0U) {
    log->packed_history[byte_idx] = (uint8_t)((log->packed_history[byte_idx] & 0xF0U) | nibble);
  } else {
    log->packed_history[byte_idx] = (uint8_t)((log->packed_history[byte_idx] & 0x0FU) | (nibble << 4));
  }
}

void scoring_log_init(ActiveMatchLog *log, uint32_t match_id, uint32_t start_timestamp,
                      MatchFormat format, DeuceRule deuce_rule) {
  memset(log, 0, sizeof(*log));
  log->match_id = match_id;
  log->start_timestamp = start_timestamp;
  log->format = format;
  log->deuce_rule = deuce_rule;
}

PointOutcome scoring_log_get(const ActiveMatchLog *log, uint16_t index) {
  uint8_t byte = log->packed_history[index >> 1];
  uint8_t nibble = ((index & 1U) == 0U) ? (byte & 0x0FU) : ((byte >> 4) & 0x0FU);
  return (PointOutcome)nibble;
}

bool scoring_is_our_team_point(PointOutcome outcome) {
  return outcome == OUTCOME_ME_WINNER ||
         outcome == OUTCOME_PARTNER_WINNER ||
         outcome == OUTCOME_OPP_UE;
}

static void count_sets_won(const DerivedMatchState *state, uint8_t completed_sets,
                           uint8_t *my_sets_out, uint8_t *opp_sets_out) {
  uint8_t my_sets = 0;
  uint8_t opp_sets = 0;
  for (uint8_t i = 0; i < completed_sets && i < MAX_SETS; i++) {
    if (state->sets[i].my_games > state->sets[i].opp_games) {
      my_sets++;
    } else if (state->sets[i].opp_games > state->sets[i].my_games) {
      opp_sets++;
    }
  }
  *my_sets_out = my_sets;
  *opp_sets_out = opp_sets;
}

static PointMilestone finish_set(DerivedMatchState *state, MatchFormat format) {
  state->my_points = 0;
  state->opp_points = 0;
  state->is_tiebreak = false;
  state->is_super_tiebreak = false;

  uint8_t completed_sets = (uint8_t)(state->current_set + 1);
  uint8_t my_sets = 0;
  uint8_t opp_sets = 0;
  count_sets_won(state, completed_sets, &my_sets, &opp_sets);

  if (format == FORMAT_BEST_OF_3 || format == FORMAT_SUPER_TIEBREAK) {
    if (my_sets >= 2 || opp_sets >= 2) {
      state->is_complete = true;
      state->our_team_won = (my_sets > opp_sets);
      return MILESTONE_MATCH_WON;
    }
    if (format == FORMAT_SUPER_TIEBREAK && my_sets == 1 && opp_sets == 1) {
      if (state->current_set + 1 < MAX_SETS) {
        state->current_set++;
      }
      state->is_super_tiebreak = true;
      return MILESTONE_SET_WON;
    }
  }

  if (state->current_set + 1 < MAX_SETS) {
    state->current_set++;
  } else {
    state->is_complete = true;
    state->our_team_won = false;
  }
  return MILESTONE_SET_WON;
}

static PointMilestone award_game(DerivedMatchState *state, MatchFormat format, bool our_game) {
  SetScore *cur = &state->sets[state->current_set];
  if (our_game) {
    cur->my_games++;
  } else {
    cur->opp_games++;
  }
  state->my_points = 0;
  state->opp_points = 0;

  if ((cur->my_games >= 6 && cur->my_games >= cur->opp_games + 2) ||
      (cur->opp_games >= 6 && cur->opp_games >= cur->my_games + 2)) {
    return finish_set(state, format);
  }

  if (cur->my_games == 6 && cur->opp_games == 6) {
    state->is_tiebreak = true;
  }

  return MILESTONE_NONE;
}

static PointMilestone apply_tiebreak_point(DerivedMatchState *state, MatchFormat format,
                                           bool our_point) {
  if (our_point) {
    state->my_points++;
  } else {
    state->opp_points++;
  }

  if ((state->my_points >= 7 && state->my_points >= state->opp_points + 2) ||
      (state->opp_points >= 7 && state->opp_points >= state->my_points + 2)) {
    SetScore *cur = &state->sets[state->current_set];
    if (state->my_points > state->opp_points) {
      cur->my_games++;
    } else {
      cur->opp_games++;
    }
    return finish_set(state, format);
  }

  return MILESTONE_NONE;
}

static PointMilestone apply_super_tiebreak_point(DerivedMatchState *state, MatchFormat format,
                                                 bool our_point) {
  if (our_point) {
    state->my_points++;
  } else {
    state->opp_points++;
  }

  if ((state->my_points >= 10 && state->my_points >= state->opp_points + 2) ||
      (state->opp_points >= 10 && state->opp_points >= state->my_points + 2)) {
    SetScore *cur = &state->sets[state->current_set];
    cur->my_games = state->my_points;
    cur->opp_games = state->opp_points;
    return finish_set(state, format);
  }

  return MILESTONE_NONE;
}

static PointMilestone apply_outcome(DerivedMatchState *state, MatchFormat format,
                                    DeuceRule deuce_rule, PointOutcome outcome) {
  if (state->is_complete || outcome >= OUTCOME_COUNT) {
    return MILESTONE_NONE;
  }

  state->stats[outcome]++;
  bool our_point = scoring_is_our_team_point(outcome);

  if (state->is_super_tiebreak) {
    return apply_super_tiebreak_point(state, format, our_point);
  }

  if (state->is_tiebreak) {
    return apply_tiebreak_point(state, format, our_point);
  }

  if (deuce_rule == DEUCE_ADVANTAGE) {
    if (our_point) {
      if (state->my_points == 4) {
        return award_game(state, format, true);
      }
      if (state->opp_points == 4) {
        state->opp_points = 3;
        return MILESTONE_NONE;
      }
      if (state->my_points == 3) {
        if (state->opp_points == 3) {
          state->my_points = 4;
          return MILESTONE_NONE;
        }
        return award_game(state, format, true);
      }
      state->my_points++;
    } else {
      if (state->opp_points == 4) {
        return award_game(state, format, false);
      }
      if (state->my_points == 4) {
        state->my_points = 3;
        return MILESTONE_NONE;
      }
      if (state->opp_points == 3) {
        if (state->my_points == 3) {
          state->opp_points = 4;
          return MILESTONE_NONE;
        }
        return award_game(state, format, false);
      }
      state->opp_points++;
    }
    return MILESTONE_NONE;
  }

  if (our_point) {
    if (state->my_points >= 3) {
      return award_game(state, format, true);
    }
    state->my_points++;
  } else {
    if (state->opp_points >= 3) {
      return award_game(state, format, false);
    }
    state->opp_points++;
  }

  return MILESTONE_NONE;
}

void scoring_replay(const ActiveMatchLog *log, DerivedMatchState *state) {
  memset(state, 0, sizeof(*state));
  for (uint16_t i = 0; i < log->history_len; i++) {
    apply_outcome(state, log->format, log->deuce_rule, scoring_log_get(log, i));
  }
}

bool scoring_record_point(ActiveMatchLog *log, DerivedMatchState *state,
                          PointOutcome outcome, PointMilestone *milestone_out) {
  if (milestone_out) {
    *milestone_out = MILESTONE_NONE;
  }
  if (state->is_complete || log->history_len >= MAX_HISTORY || outcome >= OUTCOME_COUNT) {
    return false;
  }

  set_packed_outcome(log, log->history_len, outcome);
  log->history_len++;

  PointMilestone ms = apply_outcome(state, log->format, log->deuce_rule, outcome);
  if (milestone_out) {
    *milestone_out = ms;
  }
  return true;
}

bool scoring_undo_point(ActiveMatchLog *log, DerivedMatchState *state) {
  if (log->history_len == 0) {
    return false;
  }
  log->history_len--;
  set_packed_outcome(log, log->history_len, (PointOutcome)0);
  scoring_replay(log, state);
  return true;
}

bool scoring_apply_rule_defaults(ActiveMatchLog *log, DerivedMatchState *state,
                                 MatchFormat default_format, DeuceRule default_deuce_rule) {
  if (log->history_len > 0) {
    return false;
  }
  log->format = default_format;
  log->deuce_rule = default_deuce_rule;
  scoring_replay(log, state);
  return true;
}

MatchStatus scoring_get_match_status(const ActiveMatchLog *log, const DerivedMatchState *state) {
  if (log->format == FORMAT_OPEN_ENDED) {
    return STATUS_OPEN_ENDED;
  }
  return state->is_complete ? STATUS_COMPLETED : STATUS_INCOMPLETE;
}

bool scoring_is_at_capacity(const ActiveMatchLog *log) {
  return log->history_len >= MAX_HISTORY;
}

int16_t scoring_net_diff_me(const DerivedMatchState *state) {
  return (int16_t)state->stats[OUTCOME_ME_WINNER] - (int16_t)state->stats[OUTCOME_ME_UE];
}

int16_t scoring_net_diff_partner(const DerivedMatchState *state) {
  return (int16_t)state->stats[OUTCOME_PARTNER_WINNER] - (int16_t)state->stats[OUTCOME_PARTNER_UE];
}

int16_t scoring_net_diff_team(const DerivedMatchState *state) {
  return scoring_net_diff_me(state) + scoring_net_diff_partner(state);
}
