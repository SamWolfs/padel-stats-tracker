'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const scoring = require('../src/pkjs/scoring');

const FORMAT_MAP = {
  best_of_3: scoring.MatchFormat.BEST_OF_3,
  super_tiebreak: scoring.MatchFormat.SUPER_TIEBREAK,
  open_ended: scoring.MatchFormat.OPEN_ENDED
};

const DEUCE_MAP = {
  golden_point: scoring.DeuceRule.GOLDEN_POINT,
  advantage: scoring.DeuceRule.ADVANTAGE
};

const OUTCOME_MAP = {
  ME_WINNER: scoring.PointOutcome.ME_WINNER,
  PARTNER_WINNER: scoring.PointOutcome.PARTNER_WINNER,
  OPP_UE: scoring.PointOutcome.OPP_UE,
  ME_UE: scoring.PointOutcome.ME_UE,
  PARTNER_UE: scoring.PointOutcome.PARTNER_UE,
  OPP_WINNER: scoring.PointOutcome.OPP_WINNER
};

const MILESTONE_MAP = {
  NONE: scoring.PointMilestone.NONE,
  SET_WON: scoring.PointMilestone.SET_WON,
  MATCH_WON: scoring.PointMilestone.MATCH_WON
};

const vectorsPath = path.join(__dirname, 'golden_vectors.json');
const { vectors } = JSON.parse(fs.readFileSync(vectorsPath, 'utf8'));

function assertMatchesExpected(log, state, expected, lastMilestone) {
  assert.equal(log.history.length, expected.history_len, 'history_len');
  assert.deepEqual(state.stats, expected.stats, 'stats');
  assert.equal(state.my_points, expected.my_points, 'my_points');
  assert.equal(state.opp_points, expected.opp_points, 'opp_points');
  assert.equal(state.is_tiebreak, expected.is_tiebreak, 'is_tiebreak');
  assert.equal(state.is_super_tiebreak, expected.is_super_tiebreak, 'is_super_tiebreak');
  assert.equal(state.is_complete, expected.is_complete, 'is_complete');
  assert.equal(state.our_team_won, expected.our_team_won, 'our_team_won');
  assert.equal(state.current_set, expected.current_set, 'current_set');
  assert.deepEqual(
    state.sets.map((s) => [s.my_games, s.opp_games]),
    expected.sets,
    'sets'
  );
  assert.equal(scoring.netDiffMe(state), expected.net_diff_me, 'net_diff_me');
  assert.equal(scoring.netDiffPartner(state), expected.net_diff_partner, 'net_diff_partner');
  assert.equal(scoring.netDiffTeam(state), expected.net_diff_team, 'net_diff_team');
  if (lastMilestone !== undefined && expected.last_milestone !== undefined) {
    assert.equal(lastMilestone, MILESTONE_MAP[expected.last_milestone], 'last_milestone');
  }
}

for (const vector of vectors) {
  test(`golden vector: ${vector.name}`, () => {
    const log = scoring.createMatchLog(
      FORMAT_MAP[vector.format],
      DEUCE_MAP[vector.deuce_rule]
    );
    const state = scoring.replay(log);

    let lastMilestone = scoring.PointMilestone.NONE;
    for (const action of vector.actions) {
      if (action === 'UNDO') {
        scoring.undoPoint(log, state);
        lastMilestone = scoring.PointMilestone.NONE;
      } else {
        const res = scoring.recordPoint(log, state, OUTCOME_MAP[action]);
        if (res.recorded) {
          lastMilestone = res.milestone;
        }
      }
    }

    assertMatchesExpected(log, state, vector.expected, lastMilestone);

    // Deterministic replay parity + nibble pack/unpack round-trip
    const packed = scoring.packHistory(log.history);
    const unpacked = scoring.unpackHistory(packed, log.history.length);
    assert.deepEqual(unpacked, log.history, 'nibble pack/unpack round-trip');

    const replayed = scoring.replay({
      format: log.format,
      deuce_rule: log.deuce_rule,
      history: unpacked
    });
    assertMatchesExpected(log, replayed, vector.expected);
  });
}

test('rule locking applies at 0-0 and locks once points are logged', () => {
  const log = scoring.createMatchLog(
    scoring.MatchFormat.BEST_OF_3,
    scoring.DeuceRule.GOLDEN_POINT
  );
  const state = scoring.replay(log);

  assert.equal(
    scoring.applyRuleDefaults(
      log,
      state,
      scoring.MatchFormat.SUPER_TIEBREAK,
      scoring.DeuceRule.ADVANTAGE
    ),
    true
  );
  assert.equal(log.format, scoring.MatchFormat.SUPER_TIEBREAK);
  assert.equal(log.deuce_rule, scoring.DeuceRule.ADVANTAGE);

  scoring.recordPoint(log, state, scoring.PointOutcome.ME_WINNER);
  assert.equal(
    scoring.applyRuleDefaults(
      log,
      state,
      scoring.MatchFormat.OPEN_ENDED,
      scoring.DeuceRule.GOLDEN_POINT
    ),
    false
  );
  assert.equal(log.format, scoring.MatchFormat.SUPER_TIEBREAK);
  assert.equal(log.deuce_rule, scoring.DeuceRule.ADVANTAGE);
  assert.equal(scoring.getMatchStatus(log, state), scoring.MatchStatus.INCOMPLETE);

  scoring.undoPoint(log, state);
  assert.equal(
    scoring.applyRuleDefaults(
      log,
      state,
      scoring.MatchFormat.OPEN_ENDED,
      scoring.DeuceRule.GOLDEN_POINT
    ),
    true
  );
  assert.equal(scoring.getMatchStatus(log, state), scoring.MatchStatus.OPEN_ENDED);
  assert.equal(scoring.isAtCapacity(log), false);
});
