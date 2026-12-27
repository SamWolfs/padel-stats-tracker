#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define MAX_HISTORY 512
#define MAX_SETS 5
#define MAX_SYNC_QUEUE 10

typedef enum {
  OUTCOME_ME_WINNER = 0,       // +1 Our Team (Default UP: Single Click)
  OUTCOME_PARTNER_WINNER = 1,  // +1 Our Team (Default UP: Double Click)
  OUTCOME_OPP_UE = 2,          // +1 Our Team (Default UP: Long Press)
  OUTCOME_ME_UE = 3,           // +1 Opponents (Default DOWN: Single Click)
  OUTCOME_PARTNER_UE = 4,      // +1 Opponents (Default DOWN: Double Click)
  OUTCOME_OPP_WINNER = 5,      // +1 Opponents (Default DOWN: Long Press)
  OUTCOME_COUNT = 6
} PointOutcome;

typedef enum {
  FORMAT_BEST_OF_3 = 0,        // Default: first to 2 sets
  FORMAT_SUPER_TIEBREAK = 1,   // Best of 3 with 10-pt Super-Tiebreak 3rd set
  FORMAT_OPEN_ENDED = 2        // Continuous sets (capped cleanly at 5 sets)
} MatchFormat;

typedef enum {
  DEUCE_GOLDEN_POINT = 0,      // Default: 40-40 decided by next point
  DEUCE_ADVANTAGE = 1          // Standard Ad-In / Ad-Out
} DeuceRule;

typedef enum {
  STATUS_COMPLETED = 0,        // Win condition satisfied (W/L + averages)
  STATUS_INCOMPLETE = 1,       // Ended early via Finish & Save (averages only)
  STATUS_OPEN_ENDED = 2        // Saved from Open-Ended format (averages only)
} MatchStatus;

typedef enum {
  MILESTONE_NONE = 0,
  MILESTONE_SET_WON = 1,
  MILESTONE_MATCH_WON = 2
} PointMilestone;

typedef struct {
  uint8_t my_games;
  uint8_t opp_games;
} SetScore;

/*
 * Nibble-packed point log:
 *   index i -> byte (i >> 1):
 *     even i -> low nibble  (byte & 0x0F)
 *     odd  i -> high nibble ((byte >> 4) & 0x0F)
 */
typedef struct {
  uint32_t match_id;
  uint32_t start_timestamp;
  MatchFormat format;
  DeuceRule deuce_rule;
  uint16_t history_len;
  uint8_t packed_history[MAX_HISTORY / 2];
} ActiveMatchLog;

typedef struct {
  uint16_t stats[OUTCOME_COUNT];
  uint8_t my_points;           // 0=0, 1=15, 2=30, 3=40, 4=Ad (or integer in tiebreak)
  uint8_t opp_points;
  bool is_tiebreak;
  bool is_super_tiebreak;
  bool is_complete;
  bool our_team_won;
  SetScore sets[MAX_SETS];
  uint8_t current_set;         // 0-indexed
} DerivedMatchState;

void scoring_log_init(ActiveMatchLog *log, uint32_t match_id, uint32_t start_timestamp,
                      MatchFormat format, DeuceRule deuce_rule);
PointOutcome scoring_log_get(const ActiveMatchLog *log, uint16_t index);
bool scoring_is_our_team_point(PointOutcome outcome);

void scoring_replay(const ActiveMatchLog *log, DerivedMatchState *state);
bool scoring_record_point(ActiveMatchLog *log, DerivedMatchState *state,
                          PointOutcome outcome, PointMilestone *milestone_out);
bool scoring_undo_point(ActiveMatchLog *log, DerivedMatchState *state);

/*
 * Applies default Match Format / Deuce Rule immediately when history_len == 0.
 * Returns true if applied immediately, false if locked for the active match.
 */
bool scoring_apply_rule_defaults(ActiveMatchLog *log, DerivedMatchState *state,
                                 MatchFormat default_format, DeuceRule default_deuce_rule);

MatchStatus scoring_get_match_status(const ActiveMatchLog *log, const DerivedMatchState *state);
bool scoring_is_at_capacity(const ActiveMatchLog *log);

int16_t scoring_net_diff_me(const DerivedMatchState *state);
int16_t scoring_net_diff_partner(const DerivedMatchState *state);
int16_t scoring_net_diff_team(const DerivedMatchState *state);
