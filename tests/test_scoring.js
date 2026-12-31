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
  const expectedOppNet = expected.stats[scoring.PointOutcome.OPP_WINNER] -
    expected.stats[scoring.PointOutcome.OPP_UE];
  assert.equal(scoring.netDiffOpponents(state), expectedOppNet, 'net_diff_opponents');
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

    // Detailed replay must stay 100% identical to core replay + conserve all per-set stats
    const detailed = scoring.replayDetailed({
      format: log.format,
      deuce_rule: log.deuce_rule,
      history: unpacked
    });
    assertMatchesExpected(log, detailed.state, vector.expected);
    const sumStats = [0, 0, 0, 0, 0, 0];
    let sumPoints = 0;
    for (const s of detailed.sets) {
      sumPoints += s.total_points;
      for (let i = 0; i < scoring.PointOutcome.COUNT; i += 1) {
        sumStats[i] += s.stats[i];
      }
    }
    assert.deepEqual(sumStats, detailed.state.stats, 'per-set stats sum matches overall stats');
    assert.equal(sumPoints, detailed.total_points, 'per-set points sum matches total_points');
  });
}

test('replayDetailed captures per-set breakdowns and game/point progression accurately', () => {
  const O = scoring.PointOutcome;
  // Set 1: Our Team wins 6-0 using Me W (24 pts), then Set 2: 1 Advantage game (deuce -> Ad-In -> deuce -> Ad-Out -> Game to Opponents)
  const history = [];
  for (let i = 0; i < 24; i += 1) {
    history.push(i % 2 === 0 ? O.ME_WINNER : O.PARTNER_WINNER);
  }
  // Set 2, Game 1 (Advantage): 15-0, 30-0, 40-0, 40-15, 40-30, 40-40, Ad-In, 40-40, Ad-Out, Game (Opp)
  history.push(
    O.ME_WINNER,       // 15-0
    O.PARTNER_WINNER,  // 30-0
    O.OPP_UE,          // 40-0
    O.ME_UE,           // 40-15
    O.PARTNER_UE,      // 40-30
    O.OPP_WINNER,      // 40-40
    O.ME_WINNER,       // Ad-In
    O.ME_UE,           // 40-40
    O.OPP_WINNER,      // Ad-Out
    O.PARTNER_UE       // Game -> 0-1
  );

  const detailed = scoring.replayDetailed({
    format: scoring.MatchFormat.BEST_OF_3,
    deuce_rule: scoring.DeuceRule.ADVANTAGE,
    history
  });

  assert.equal(detailed.sets.length, 2);
  // Set 1: 6-0, 12 Me W, 12 Partner W, Net +24
  assert.equal(detailed.sets[0].set_number, 1);
  assert.equal(detailed.sets[0].my_games, 6);
  assert.equal(detailed.sets[0].opp_games, 0);
  assert.equal(detailed.sets[0].is_complete, true);
  assert.equal(detailed.sets[0].stats[O.ME_WINNER], 12);
  assert.equal(detailed.sets[0].stats[O.PARTNER_WINNER], 12);
  assert.equal(detailed.sets[0].net_diff.me, 12);
  assert.equal(detailed.sets[0].net_diff.partner, 12);
  assert.equal(detailed.sets[0].net_diff.team, 24);
  assert.equal(detailed.sets[0].net_diff.opponents, 0);
  assert.equal(detailed.sets[0].games.length, 6);

  // Set 2: 0-1, 1 game with 10 points showing Ad-In / Ad-Out progression
  assert.equal(detailed.sets[1].set_number, 2);
  assert.equal(detailed.sets[1].my_games, 0);
  assert.equal(detailed.sets[1].opp_games, 1);
  assert.equal(detailed.sets[1].is_complete, false);
  assert.equal(detailed.sets[1].net_diff.me, 0);        // 2 Me W - 2 Me UE
  assert.equal(detailed.sets[1].net_diff.partner, -1);   // 1 Ptr W - 2 Ptr UE
  assert.equal(detailed.sets[1].net_diff.team, -1);
  assert.equal(detailed.sets[1].net_diff.opponents, 1);  // 2 Opp W - 1 Opp UE
  assert.equal(detailed.net_diff.opponents, 1);
  assert.equal(detailed.sets[1].games.length, 1);
  const g = detailed.sets[1].games[0];
  assert.equal(g.winner, 'opponents');
  assert.equal(g.my_games_after, 0);
  assert.equal(g.opp_games_after, 1);
  assert.deepEqual(
    g.points.map((p) => p.score_after),
    ['15-0', '30-0', '40-0', '40-15', '40-30', '40-40', 'Ad-In', '40-40', 'Ad-Out', 'Game']
  );
});

test('replayDetailed labels Tiebreak and Super-Tiebreak progression cleanly', () => {
  const O = scoring.PointOutcome;
  // Format SUPER_TIEBREAK: Set 1 6-0 Us (24 pts), Set 2 0-6 Opp (24 pts), Set 3 STB 10-8 Us (18 pts)
  const history = [];
  for (let i = 0; i < 24; i += 1) history.push(O.ME_WINNER);
  for (let i = 0; i < 24; i += 1) history.push(O.OPP_WINNER);
  // 8 alternating pairs -> 8-8, then 2 winners -> 10-8
  for (let i = 0; i < 8; i += 1) {
    history.push(O.PARTNER_WINNER);
    history.push(O.ME_UE);
  }
  history.push(O.ME_WINNER, O.ME_WINNER);

  const detailed = scoring.replayDetailed({
    format: scoring.MatchFormat.SUPER_TIEBREAK,
    deuce_rule: scoring.DeuceRule.GOLDEN_POINT,
    history
  });

  assert.equal(detailed.state.is_complete, true);
  assert.equal(detailed.state.our_team_won, true);
  assert.equal(detailed.sets.length, 3);
  assert.equal(detailed.sets[2].is_super_tiebreak, true);
  assert.equal(detailed.sets[2].my_games, 10);
  assert.equal(detailed.sets[2].opp_games, 8);
  assert.equal(detailed.sets[2].games.length, 1);
  assert.equal(detailed.sets[2].games[0].is_super_tiebreak, true);
  assert.equal(detailed.sets[2].games[0].points[0].score_after, 'STB 1-0');
  assert.equal(detailed.sets[2].games[0].points[16].score_after, 'STB 9-8');
  assert.equal(detailed.sets[2].games[0].points[17].score_after, 'STB 10-8');
});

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
