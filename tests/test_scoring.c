#include <ctype.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "scoring.h"

/* Minimal self-contained JSON cursor for tests/golden_vectors.json */
typedef struct {
  const char *p;
} JsonCursor;

static void skip_ws(JsonCursor *c) {
  while (*c->p && isspace((unsigned char)*c->p)) {
    c->p++;
  }
}

static bool expect_char(JsonCursor *c, char ch) {
  skip_ws(c);
  if (*c->p != ch) {
    fprintf(stderr, "JSON parse error: expected '%c', got '%c' near '%.24s'\n", ch, *c->p, c->p);
    return false;
  }
  c->p++;
  return true;
}

static bool parse_string(JsonCursor *c, char *buf, size_t buf_size) {
  skip_ws(c);
  if (*c->p != '"') {
    fprintf(stderr, "JSON parse error: expected string near '%.24s'\n", c->p);
    return false;
  }
  c->p++;
  size_t len = 0;
  while (*c->p && *c->p != '"') {
    if (*c->p == '\\' && c->p[1]) {
      c->p++;
    }
    if (len + 1 < buf_size) {
      buf[len++] = *c->p;
    }
    c->p++;
  }
  if (*c->p != '"') {
    fprintf(stderr, "JSON parse error: unterminated string\n");
    return false;
  }
  c->p++;
  buf[len] = '\0';
  return true;
}

static bool parse_int(JsonCursor *c, int *out) {
  skip_ws(c);
  char *end = NULL;
  long val = strtol(c->p, &end, 10);
  if (end == c->p) {
    fprintf(stderr, "JSON parse error: expected integer near '%.24s'\n", c->p);
    return false;
  }
  *out = (int)val;
  c->p = end;
  return true;
}

static bool parse_bool(JsonCursor *c, bool *out) {
  skip_ws(c);
  if (strncmp(c->p, "true", 4) == 0) {
    *out = true;
    c->p += 4;
    return true;
  }
  if (strncmp(c->p, "false", 5) == 0) {
    *out = false;
    c->p += 5;
    return true;
  }
  fprintf(stderr, "JSON parse error: expected bool near '%.24s'\n", c->p);
  return false;
}

static MatchFormat parse_format(const char *s) {
  if (strcmp(s, "best_of_3") == 0) return FORMAT_BEST_OF_3;
  if (strcmp(s, "super_tiebreak") == 0) return FORMAT_SUPER_TIEBREAK;
  if (strcmp(s, "open_ended") == 0) return FORMAT_OPEN_ENDED;
  fprintf(stderr, "Unknown format: %s\n", s);
  exit(2);
}

static DeuceRule parse_deuce_rule(const char *s) {
  if (strcmp(s, "golden_point") == 0) return DEUCE_GOLDEN_POINT;
  if (strcmp(s, "advantage") == 0) return DEUCE_ADVANTAGE;
  fprintf(stderr, "Unknown deuce_rule: %s\n", s);
  exit(2);
}

static bool parse_action(const char *s, PointOutcome *out, bool *is_undo) {
  *is_undo = false;
  if (strcmp(s, "UNDO") == 0) {
    *is_undo = true;
    return true;
  }
  if (strcmp(s, "ME_WINNER") == 0) { *out = OUTCOME_ME_WINNER; return true; }
  if (strcmp(s, "PARTNER_WINNER") == 0) { *out = OUTCOME_PARTNER_WINNER; return true; }
  if (strcmp(s, "OPP_UE") == 0) { *out = OUTCOME_OPP_UE; return true; }
  if (strcmp(s, "ME_UE") == 0) { *out = OUTCOME_ME_UE; return true; }
  if (strcmp(s, "PARTNER_UE") == 0) { *out = OUTCOME_PARTNER_UE; return true; }
  if (strcmp(s, "OPP_WINNER") == 0) { *out = OUTCOME_OPP_WINNER; return true; }
  fprintf(stderr, "Unknown action: %s\n", s);
  return false;
}

typedef struct {
  int history_len;
  int stats[OUTCOME_COUNT];
  int my_points;
  int opp_points;
  bool is_tiebreak;
  bool is_super_tiebreak;
  bool is_complete;
  bool our_team_won;
  int current_set;
  int sets[MAX_SETS][2];
  int net_diff_me;
  int net_diff_partner;
  int net_diff_team;
  bool has_last_milestone;
  int last_milestone;
} ExpectedVector;

static int parse_milestone_name(const char *s) {
  if (strcmp(s, "NONE") == 0) return MILESTONE_NONE;
  if (strcmp(s, "SET_WON") == 0) return MILESTONE_SET_WON;
  if (strcmp(s, "MATCH_WON") == 0) return MILESTONE_MATCH_WON;
  fprintf(stderr, "Unknown milestone: %s\n", s);
  exit(2);
}

static bool parse_expected(JsonCursor *c, ExpectedVector *exp) {
  memset(exp, 0, sizeof(*exp));
  if (!expect_char(c, '{')) return false;
  skip_ws(c);
  while (*c->p && *c->p != '}') {
    char key[64];
    if (!parse_string(c, key, sizeof(key))) return false;
    if (!expect_char(c, ':')) return false;

    if (strcmp(key, "history_len") == 0) {
      if (!parse_int(c, &exp->history_len)) return false;
    } else if (strcmp(key, "stats") == 0) {
      if (!expect_char(c, '[')) return false;
      for (int i = 0; i < OUTCOME_COUNT; i++) {
        if (!parse_int(c, &exp->stats[i])) return false;
        skip_ws(c);
        if (i + 1 < OUTCOME_COUNT && !expect_char(c, ',')) return false;
      }
      if (!expect_char(c, ']')) return false;
    } else if (strcmp(key, "my_points") == 0) {
      if (!parse_int(c, &exp->my_points)) return false;
    } else if (strcmp(key, "opp_points") == 0) {
      if (!parse_int(c, &exp->opp_points)) return false;
    } else if (strcmp(key, "is_tiebreak") == 0) {
      if (!parse_bool(c, &exp->is_tiebreak)) return false;
    } else if (strcmp(key, "is_super_tiebreak") == 0) {
      if (!parse_bool(c, &exp->is_super_tiebreak)) return false;
    } else if (strcmp(key, "is_complete") == 0) {
      if (!parse_bool(c, &exp->is_complete)) return false;
    } else if (strcmp(key, "our_team_won") == 0) {
      if (!parse_bool(c, &exp->our_team_won)) return false;
    } else if (strcmp(key, "current_set") == 0) {
      if (!parse_int(c, &exp->current_set)) return false;
    } else if (strcmp(key, "sets") == 0) {
      if (!expect_char(c, '[')) return false;
      for (int i = 0; i < MAX_SETS; i++) {
        if (!expect_char(c, '[')) return false;
        if (!parse_int(c, &exp->sets[i][0])) return false;
        if (!expect_char(c, ',')) return false;
        if (!parse_int(c, &exp->sets[i][1])) return false;
        if (!expect_char(c, ']')) return false;
        skip_ws(c);
        if (i + 1 < MAX_SETS && !expect_char(c, ',')) return false;
      }
      if (!expect_char(c, ']')) return false;
    } else if (strcmp(key, "net_diff_me") == 0) {
      if (!parse_int(c, &exp->net_diff_me)) return false;
    } else if (strcmp(key, "net_diff_partner") == 0) {
      if (!parse_int(c, &exp->net_diff_partner)) return false;
    } else if (strcmp(key, "net_diff_team") == 0) {
      if (!parse_int(c, &exp->net_diff_team)) return false;
    } else if (strcmp(key, "last_milestone") == 0) {
      char ms[32];
      if (!parse_string(c, ms, sizeof(ms))) return false;
      exp->has_last_milestone = true;
      exp->last_milestone = parse_milestone_name(ms);
    } else {
      fprintf(stderr, "Unknown expected key: %s\n", key);
      return false;
    }

    skip_ws(c);
    if (*c->p == ',') {
      c->p++;
      skip_ws(c);
    }
  }
  return expect_char(c, '}');
}

static bool verify_state(const char *name, const char *phase,
                         const ActiveMatchLog *log, const DerivedMatchState *st,
                         const ExpectedVector *exp, bool check_milestone,
                         PointMilestone last_milestone) {
  bool ok = true;
  if (log->history_len != exp->history_len) {
    fprintf(stderr, "FAIL [%s:%s] history_len: got %u, expected %d\n",
            name, phase, log->history_len, exp->history_len);
    ok = false;
  }
  for (int i = 0; i < OUTCOME_COUNT; i++) {
    if (st->stats[i] != exp->stats[i]) {
      fprintf(stderr, "FAIL [%s:%s] stats[%d]: got %u, expected %d\n",
              name, phase, i, st->stats[i], exp->stats[i]);
      ok = false;
    }
  }
  if (st->my_points != exp->my_points || st->opp_points != exp->opp_points) {
    fprintf(stderr, "FAIL [%s:%s] points: got %u-%u, expected %d-%d\n",
            name, phase, st->my_points, st->opp_points, exp->my_points, exp->opp_points);
    ok = false;
  }
  if (st->is_tiebreak != exp->is_tiebreak) {
    fprintf(stderr, "FAIL [%s:%s] is_tiebreak: got %d, expected %d\n",
            name, phase, st->is_tiebreak, exp->is_tiebreak);
    ok = false;
  }
  if (st->is_super_tiebreak != exp->is_super_tiebreak) {
    fprintf(stderr, "FAIL [%s:%s] is_super_tiebreak: got %d, expected %d\n",
            name, phase, st->is_super_tiebreak, exp->is_super_tiebreak);
    ok = false;
  }
  if (st->is_complete != exp->is_complete) {
    fprintf(stderr, "FAIL [%s:%s] is_complete: got %d, expected %d\n",
            name, phase, st->is_complete, exp->is_complete);
    ok = false;
  }
  if (st->our_team_won != exp->our_team_won) {
    fprintf(stderr, "FAIL [%s:%s] our_team_won: got %d, expected %d\n",
            name, phase, st->our_team_won, exp->our_team_won);
    ok = false;
  }
  if (st->current_set != exp->current_set) {
    fprintf(stderr, "FAIL [%s:%s] current_set: got %u, expected %d\n",
            name, phase, st->current_set, exp->current_set);
    ok = false;
  }
  for (int i = 0; i < MAX_SETS; i++) {
    if (st->sets[i].my_games != exp->sets[i][0] ||
        st->sets[i].opp_games != exp->sets[i][1]) {
      fprintf(stderr, "FAIL [%s:%s] sets[%d]: got %u-%u, expected %d-%d\n",
              name, phase, i, st->sets[i].my_games, st->sets[i].opp_games,
              exp->sets[i][0], exp->sets[i][1]);
      ok = false;
    }
  }
  if (scoring_net_diff_me(st) != exp->net_diff_me ||
      scoring_net_diff_partner(st) != exp->net_diff_partner ||
      scoring_net_diff_team(st) != exp->net_diff_team) {
    fprintf(stderr, "FAIL [%s:%s] net_diff: got (%d,%d,%d), expected (%d,%d,%d)\n",
            name, phase,
            scoring_net_diff_me(st), scoring_net_diff_partner(st), scoring_net_diff_team(st),
            exp->net_diff_me, exp->net_diff_partner, exp->net_diff_team);
    ok = false;
  }
  if (check_milestone && exp->has_last_milestone && (int)last_milestone != exp->last_milestone) {
    fprintf(stderr, "FAIL [%s:%s] last_milestone: got %d, expected %d\n",
            name, phase, (int)last_milestone, exp->last_milestone);
    ok = false;
  }
  return ok;
}

static char *read_entire_file(const char *path) {
  FILE *f = fopen(path, "rb");
  if (!f) {
    perror(path);
    return NULL;
  }
  fseek(f, 0, SEEK_END);
  long size = ftell(f);
  fseek(f, 0, SEEK_SET);
  char *buf = malloc((size_t)size + 1);
  if (!buf) {
    fclose(f);
    return NULL;
  }
  size_t n = fread(buf, 1, (size_t)size, f);
  buf[n] = '\0';
  fclose(f);
  return buf;
}

int main(void) {
  char *json = read_entire_file("tests/golden_vectors.json");
  if (!json) {
    return 1;
  }

  JsonCursor cursor = { .p = json };
  int passed = 0;
  int failed = 0;

  if (!expect_char(&cursor, '{')) return 2;
  char root_key[64];
  if (!parse_string(&cursor, root_key, sizeof(root_key)) || strcmp(root_key, "vectors") != 0) {
    fprintf(stderr, "Expected root 'vectors' key\n");
    return 2;
  }
  if (!expect_char(&cursor, ':')) return 2;
  if (!expect_char(&cursor, '[')) return 2;

  skip_ws(&cursor);
  while (*cursor.p && *cursor.p != ']') {
    char name[128] = "";
    char format_str[64] = "best_of_3";
    char deuce_str[64] = "golden_point";

    typedef struct {
      bool is_undo;
      PointOutcome outcome;
    } Action;
    Action actions[1024];
    size_t action_count = 0;
    ExpectedVector expected;
    bool has_expected = false;

    if (!expect_char(&cursor, '{')) return 2;
    skip_ws(&cursor);
    while (*cursor.p && *cursor.p != '}') {
      char key[64];
      if (!parse_string(&cursor, key, sizeof(key))) return 2;
      if (!expect_char(&cursor, ':')) return 2;

      if (strcmp(key, "name") == 0) {
        if (!parse_string(&cursor, name, sizeof(name))) return 2;
      } else if (strcmp(key, "format") == 0) {
        if (!parse_string(&cursor, format_str, sizeof(format_str))) return 2;
      } else if (strcmp(key, "deuce_rule") == 0) {
        if (!parse_string(&cursor, deuce_str, sizeof(deuce_str))) return 2;
      } else if (strcmp(key, "actions") == 0) {
        if (!expect_char(&cursor, '[')) return 2;
        skip_ws(&cursor);
        while (*cursor.p && *cursor.p != ']') {
          char act_str[64];
          if (!parse_string(&cursor, act_str, sizeof(act_str))) return 2;
          if (action_count >= sizeof(actions) / sizeof(actions[0])) {
            fprintf(stderr, "Too many actions in vector %s\n", name);
            return 2;
          }
          if (!parse_action(act_str, &actions[action_count].outcome,
                            &actions[action_count].is_undo)) {
            return 2;
          }
          action_count++;
          skip_ws(&cursor);
          if (*cursor.p == ',') {
            cursor.p++;
            skip_ws(&cursor);
          }
        }
        if (!expect_char(&cursor, ']')) return 2;
      } else if (strcmp(key, "expected") == 0) {
        if (!parse_expected(&cursor, &expected)) return 2;
        has_expected = true;
      } else {
        fprintf(stderr, "Unknown vector field: %s\n", key);
        return 2;
      }

      skip_ws(&cursor);
      if (*cursor.p == ',') {
        cursor.p++;
        skip_ws(&cursor);
      }
    }
    if (!expect_char(&cursor, '}')) return 2;

    if (!has_expected) {
      fprintf(stderr, "Vector %s missing expected\n", name);
      return 2;
    }

    ActiveMatchLog log;
    DerivedMatchState state;
    scoring_log_init(&log, 1, 1700000000, parse_format(format_str), parse_deuce_rule(deuce_str));
    scoring_replay(&log, &state);

    PointMilestone last_milestone = MILESTONE_NONE;
    for (size_t i = 0; i < action_count; i++) {
      if (actions[i].is_undo) {
        scoring_undo_point(&log, &state);
        last_milestone = MILESTONE_NONE;
      } else {
        PointMilestone ms = MILESTONE_NONE;
        if (scoring_record_point(&log, &state, actions[i].outcome, &ms)) {
          last_milestone = ms;
        }
      }
    }

    DerivedMatchState replayed;
    scoring_replay(&log, &replayed);

    bool ok1 = verify_state(name, "incremental", &log, &state, &expected, true, last_milestone);
    bool ok2 = verify_state(name, "replay", &log, &replayed, &expected, false, MILESTONE_NONE);

    if (ok1 && ok2) {
      printf("PASS %s\n", name);
      passed++;
    } else {
      failed++;
    }

    skip_ws(&cursor);
    if (*cursor.p == ',') {
      cursor.p++;
      skip_ws(&cursor);
    }
  }

  free(json);

  /* Rule locking, capacity check, and match status tests */
  {
    ActiveMatchLog log;
    DerivedMatchState st;
    scoring_log_init(&log, 42, 1700000000, FORMAT_BEST_OF_3, DEUCE_GOLDEN_POINT);
    scoring_replay(&log, &st);

    /* At history_len == 0, default rule changes apply immediately */
    if (!scoring_apply_rule_defaults(&log, &st, FORMAT_SUPER_TIEBREAK, DEUCE_ADVANTAGE) ||
        log.format != FORMAT_SUPER_TIEBREAK || log.deuce_rule != DEUCE_ADVANTAGE) {
      fprintf(stderr, "FAIL rule_locking: expected immediate apply at history_len == 0\n");
      failed++;
    } else {
      passed++;
    }

    /* Once a point is logged, rules lock for the active match */
    scoring_record_point(&log, &st, OUTCOME_ME_WINNER, NULL);
    if (scoring_apply_rule_defaults(&log, &st, FORMAT_OPEN_ENDED, DEUCE_GOLDEN_POINT) ||
        log.format != FORMAT_SUPER_TIEBREAK || log.deuce_rule != DEUCE_ADVANTAGE) {
      fprintf(stderr, "FAIL rule_locking: expected lock at history_len > 0\n");
      failed++;
    } else {
      passed++;
    }

    /* MatchStatus derivation */
    if (scoring_get_match_status(&log, &st) != STATUS_INCOMPLETE) {
      fprintf(stderr, "FAIL match_status: expected STATUS_INCOMPLETE\n");
      failed++;
    } else {
      passed++;
    }

    /* Undo back to 0-0 unlocks rule changes again */
    scoring_undo_point(&log, &st);
    if (!scoring_apply_rule_defaults(&log, &st, FORMAT_OPEN_ENDED, DEUCE_GOLDEN_POINT) ||
        log.format != FORMAT_OPEN_ENDED ||
        scoring_get_match_status(&log, &st) != STATUS_OPEN_ENDED) {
      fprintf(stderr, "FAIL rule_locking: expected unlock after undo to 0-0 + OPEN_ENDED status\n");
      failed++;
    } else {
      passed++;
    }

    /* Capacity helper */
    if (scoring_is_at_capacity(&log)) {
      fprintf(stderr, "FAIL capacity: expected false at 0 points\n");
      failed++;
    } else {
      passed++;
    }
    log.history_len = MAX_HISTORY;
    if (!scoring_is_at_capacity(&log)) {
      fprintf(stderr, "FAIL capacity: expected true at MAX_HISTORY\n");
      failed++;
    } else {
      passed++;
    }
  }

  printf("\nC golden vectors & contract tests: %d passed, %d failed\n", passed, failed);
  return failed == 0 ? 0 : 1;
}
