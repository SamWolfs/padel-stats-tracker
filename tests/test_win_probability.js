'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const scoring = require('../src/pkjs/scoring');
const wp = require('../src/pkjs/win_probability');

const G = scoring.DeuceRule.GOLDEN_POINT;
const A = scoring.DeuceRule.ADVANTAGE;
const F = scoring.MatchFormat;
const O = scoring.PointOutcome;

function assertApprox(actual, expected, tol, msg) {
  const epsilon = tol !== undefined ? tol : 1e-12;
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${msg || 'value mismatch'}: expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`
  );
}

test('exact symmetric (p=0.5) gameWinProbability for Golden Point and Advantage', () => {
  // Golden Point exact dyadic values:
  // 0-0 -> 0.5, 40-40 (3-3) -> 0.5, 40-30 (3-2) -> 0.75, 40-15 (3-1) -> 0.875, 40-0 (3-0) -> 0.9375
  // 15-0 (1-0) -> 21/32 = 0.65625, 30-0 (2-0) -> 13/16 = 0.8125, 30-15 (2-1) -> 11/16 = 0.6875
  assertApprox(wp.gameWinProbability(0, 0, G), 0.5, 1e-12, 'GP 0-0');
  assertApprox(wp.gameWinProbability(3, 3, G), 0.5, 1e-12, 'GP 40-40');
  assertApprox(wp.gameWinProbability(3, 2, G), 0.75, 1e-12, 'GP 40-30');
  assertApprox(wp.gameWinProbability(3, 1, G), 0.875, 1e-12, 'GP 40-15');
  assertApprox(wp.gameWinProbability(3, 0, G), 0.9375, 1e-12, 'GP 40-0');
  assertApprox(wp.gameWinProbability(0, 3, G), 0.0625, 1e-12, 'GP 0-40');
  assertApprox(wp.gameWinProbability(1, 0, G), 21 / 32, 1e-12, 'GP 15-0');
  assertApprox(wp.gameWinProbability(2, 0, G), 13 / 16, 1e-12, 'GP 30-0');
  assertApprox(wp.gameWinProbability(2, 1, G), 11 / 16, 1e-12, 'GP 30-15');

  // Advantage deuce exact closed-form values:
  // 40-40 (3-3) -> 0.5, Ad-In (4-3) -> 0.75, Ad-Out (3-4) -> 0.25
  assertApprox(wp.gameWinProbability(0, 0, A), 0.5, 1e-12, 'Adv 0-0');
  assertApprox(wp.gameWinProbability(3, 3, A), 0.5, 1e-12, 'Adv 40-40');
  assertApprox(wp.gameWinProbability(4, 3, A), 0.75, 1e-12, 'Adv Ad-In');
  assertApprox(wp.gameWinProbability(3, 4, A), 0.25, 1e-12, 'Adv Ad-Out');
  assertApprox(wp.gameWinProbability(3, 2, A), 0.75, 1e-12, 'Adv 40-30');

  // Symmetry check across all (a, b) in [0..3]
  for (let a = 0; a <= 3; a += 1) {
    for (let b = 0; b <= 3; b += 1) {
      assertApprox(
        wp.gameWinProbability(a, b, G) + wp.gameWinProbability(b, a, G),
        1.0,
        1e-12,
        `GP symmetry (${a},${b})`
      );
      assertApprox(
        wp.gameWinProbability(a, b, A) + wp.gameWinProbability(b, a, A),
        1.0,
        1e-12,
        `Adv symmetry (${a},${b})`
      );
    }
  }
});

test('exact symmetric (p=0.5) tiebreakWinProbability for Tiebreak (7) and Super-Tiebreak (10)', () => {
  // Tiebreak to 7 by 2
  assertApprox(wp.tiebreakWinProbability(0, 0, 7), 0.5, 1e-12, 'TB 0-0');
  assertApprox(wp.tiebreakWinProbability(6, 6, 7), 0.5, 1e-12, 'TB 6-6');
  assertApprox(wp.tiebreakWinProbability(7, 6, 7), 0.75, 1e-12, 'TB 7-6');
  assertApprox(wp.tiebreakWinProbability(6, 7, 7), 0.25, 1e-12, 'TB 6-7');
  assertApprox(wp.tiebreakWinProbability(8, 6, 7), 1.0, 1e-12, 'TB 8-6 won');
  assertApprox(wp.tiebreakWinProbability(6, 8, 7), 0.0, 1e-12, 'TB 6-8 lost');
  assertApprox(wp.tiebreakWinProbability(6, 5, 7), 0.75, 1e-12, 'TB 6-5');
  assertApprox(wp.tiebreakWinProbability(6, 4, 7), 0.875, 1e-12, 'TB 6-4');
  assertApprox(wp.tiebreakWinProbability(15, 14, 7), 0.75, 1e-12, 'TB extended 15-14');
  assertApprox(wp.tiebreakWinProbability(15, 15, 7), 0.5, 1e-12, 'TB extended 15-15');

  // Super-Tiebreak to 10 by 2
  assertApprox(wp.tiebreakWinProbability(0, 0, 10), 0.5, 1e-12, 'STB 0-0');
  assertApprox(wp.tiebreakWinProbability(9, 9, 10), 0.5, 1e-12, 'STB 9-9');
  assertApprox(wp.tiebreakWinProbability(10, 9, 10), 0.75, 1e-12, 'STB 10-9');
  assertApprox(wp.tiebreakWinProbability(9, 10, 10), 0.25, 1e-12, 'STB 9-10');
  assertApprox(wp.tiebreakWinProbability(11, 9, 10), 1.0, 1e-12, 'STB 11-9 won');
  assertApprox(wp.tiebreakWinProbability(9, 11, 10), 0.0, 1e-12, 'STB 9-11 lost');
  assertApprox(wp.tiebreakWinProbability(9, 8, 10), 0.75, 1e-12, 'STB 9-8');
  assertApprox(wp.tiebreakWinProbability(9, 7, 10), 0.875, 1e-12, 'STB 9-7');

  // Martingale check: P(a, b) == 0.5 * P(a+1, b) + 0.5 * P(a, b+1) for all non-terminal TB/STB states
  for (const target of [7, 10]) {
    for (let a = 0; a <= target; a += 1) {
      for (let b = 0; b <= target; b += 1) {
        if ((a >= target && a >= b + 2) || (b >= target && b >= a + 2)) continue;
        const p = wp.tiebreakWinProbability(a, b, target);
        const pWin = wp.tiebreakWinProbability(a + 1, b, target);
        const pLose = wp.tiebreakWinProbability(a, b + 1, target);
        assertApprox(p, 0.5 * (pWin + pLose), 1e-12, `TB(${target}) martingale (${a},${b})`);
      }
    }
  }
});

test('exact symmetric (p=0.5) setWinProbability and matchWinProbability across formats', () => {
  // Set-level exact values:
  // 0-0 -> 0.5, 5-5 -> 0.5, 6-5 -> 0.75, 5-6 -> 0.25, 6-6 -> 0.5
  // 5-4 -> 0.5 * 1.0 + 0.5 * 0.5 = 0.75
  // 5-3 -> 0.5 * 1.0 + 0.5 * 0.75 = 0.875
  assertApprox(wp.setWinProbabilityFromGames(0, 0), 0.5, 1e-12, 'Set 0-0');
  assertApprox(wp.setWinProbabilityFromGames(5, 5), 0.5, 1e-12, 'Set 5-5');
  assertApprox(wp.setWinProbabilityFromGames(6, 5), 0.75, 1e-12, 'Set 6-5');
  assertApprox(wp.setWinProbabilityFromGames(5, 6), 0.25, 1e-12, 'Set 5-6');
  assertApprox(wp.setWinProbabilityFromGames(6, 6), 0.5, 1e-12, 'Set 6-6');
  assertApprox(wp.setWinProbabilityFromGames(5, 4), 0.75, 1e-12, 'Set 5-4');
  assertApprox(wp.setWinProbabilityFromGames(5, 3), 0.875, 1e-12, 'Set 5-3');
  assertApprox(wp.setWinProbabilityFromGames(6, 4), 1.0, 1e-12, 'Set 6-4 won');
  assertApprox(wp.setWinProbabilityFromGames(7, 6), 1.0, 1e-12, 'Set 7-6 won');
  assertApprox(wp.setWinProbabilityFromGames(4, 6), 0.0, 1e-12, 'Set 4-6 lost');
  assertApprox(wp.setWinProbabilityFromGames(6, 7), 0.0, 1e-12, 'Set 6-7 lost');

  // Match-level exact values in Best of 3:
  const empty = scoring.createEmptyState();
  assertApprox(wp.matchWinProbability(empty, F.BEST_OF_3, G), 0.5, 1e-12, 'BO3 0-0');
  assertApprox(wp.matchWinProbability(empty, F.SUPER_TIEBREAK, G), 0.5, 1e-12, 'STB format 0-0');
  assertApprox(wp.matchWinProbability(empty, F.OPEN_ENDED, G), 0.5, 1e-12, 'Open-Ended 0-0');

  // After winning Set 1 (1-0 sets, 0-0 games) -> 0.75
  const afterSet1 = scoring.replay({
    format: F.BEST_OF_3,
    deuce_rule: G,
    history: new Array(24).fill(O.ME_WINNER)
  });
  assertApprox(wp.matchWinProbability(afterSet1, F.BEST_OF_3, G), 0.75, 1e-12, 'BO3 1-0 sets');

  // After splitting 1-1 sets in SUPER_TIEBREAK -> entering STB at 0-0 -> 0.5
  const atStbStart = scoring.replay({
    format: F.SUPER_TIEBREAK,
    deuce_rule: G,
    history: new Array(24).fill(O.ME_WINNER).concat(new Array(24).fill(O.OPP_WINNER))
  });
  assert.equal(atStbStart.is_super_tiebreak, true);
  assertApprox(wp.matchWinProbability(atStbStart, F.SUPER_TIEBREAK, G), 0.5, 1e-12, 'STB 1-1 sets 0-0');

  // Completed win -> 1.0; Completed loss -> 0.0
  const wonMatch = scoring.replay({
    format: F.BEST_OF_3,
    deuce_rule: G,
    history: new Array(48).fill(O.ME_WINNER)
  });
  assertApprox(wp.matchWinProbability(wonMatch, F.BEST_OF_3, G), 1.0, 1e-12, 'BO3 completed win');

  const lostMatch = scoring.replay({
    format: F.BEST_OF_3,
    deuce_rule: G,
    history: new Array(48).fill(O.OPP_WINNER)
  });
  assertApprox(wp.matchWinProbability(lostMatch, F.BEST_OF_3, G), 0.0, 1e-12, 'BO3 completed loss');
});

function replayDetailedHistory(history, format, deuceRule) {
  const log = scoring.createMatchLog(
    format !== undefined ? format : F.BEST_OF_3,
    deuceRule !== undefined ? deuceRule : G
  );
  log.history = history.slice();
  return scoring.replayDetailed(log);
}

test('computeWinProbabilityAnalysis satisfies exact start/end bounds, Golden Point vs Advantage importance, and Clutch Impact accounting', () => {
  // Completed Best of 3 win (6-0, 6-0) using all three Our Team positive outcomes
  const winHist = [];
  for (let i = 0; i < 48; i += 1) {
    winHist.push(i % 3 === 0 ? O.ME_WINNER : (i % 3 === 1 ? O.PARTNER_WINNER : O.OPP_UE));
  }
  const winDetailed = replayDetailedHistory(winHist, F.BEST_OF_3, G);
  const winAnalysis = wp.computeWinProbabilityAnalysis(winDetailed, { format: F.BEST_OF_3, deuce_rule: G });

  assert.equal(winAnalysis.wp_scope, 'match');
  assert.equal(winAnalysis.wp_start, 50);
  assertApprox(winAnalysis.wp_final, 100, 1e-9, 'completed win finishes at 100%');
  assert.equal(winAnalysis.win_probability.length, 48);
  assert.equal(winAnalysis.point_importance.length, 48);
  assert.equal(winAnalysis.wp_delta.length, 48);
  assertApprox(winAnalysis.win_probability[47], 100, 1e-9);
  assertApprox(winAnalysis.clutch_impact.team, winAnalysis.clutch_impact.me + winAnalysis.clutch_impact.partner, 1e-9);
  // Opponents had only UEs -> negative Opponents Clutch Impact; Me & Partner had only Winners -> positive
  assert.ok(winAnalysis.clutch_impact.me > 0, 'Me winners give positive Clutch Impact');
  assert.ok(winAnalysis.clutch_impact.partner > 0, 'Partner winners give positive Clutch Impact');
  assert.ok(winAnalysis.clutch_impact.opponents < 0, 'Opponents UEs give negative Opponents Clutch Impact');
  assertApprox(
    (winAnalysis.clutch_impact.me + winAnalysis.clutch_impact.partner) - winAnalysis.clutch_impact.opponents,
    winAnalysis.wp_final - 50,
    1e-9,
    'completed win Clutch Impact accounting identity'
  );
  assertApprox(winAnalysis.clutch_impact.expected_net, 50, 1e-9);

  // Completed Best of 3 loss (0-6, 0-6) using all three negative outcomes
  const lossHist = [];
  for (let i = 0; i < 48; i += 1) {
    lossHist.push(i % 3 === 0 ? O.OPP_WINNER : (i % 3 === 1 ? O.ME_UE : O.PARTNER_UE));
  }
  const lossDetailed = replayDetailedHistory(lossHist, F.BEST_OF_3, G);
  const lossAnalysis = wp.computeWinProbabilityAnalysis(lossDetailed, { format: F.BEST_OF_3, deuce_rule: G });
  assertApprox(lossAnalysis.wp_final, 0, 1e-9, 'completed loss finishes at 0%');
  assert.ok(lossAnalysis.clutch_impact.me < 0, 'Me UEs give negative Clutch Impact');
  assert.ok(lossAnalysis.clutch_impact.partner < 0, 'Partner UEs give negative Clutch Impact');
  assert.ok(lossAnalysis.clutch_impact.opponents > 0, 'Opponents Winners give positive Opponents Clutch Impact');
  assertApprox(
    (lossAnalysis.clutch_impact.me + lossAnalysis.clutch_impact.partner) - lossAnalysis.clutch_impact.opponents,
    -50,
    1e-9,
    'completed loss Clutch Impact accounting identity'
  );

  // Golden Point vs Advantage at 40-40: GP Point Importance is exactly 2x Advantage Point Importance
  const deuceHist = [
    O.ME_WINNER, O.ME_WINNER, O.ME_WINNER,
    O.OPP_WINNER, O.OPP_WINNER, O.OPP_WINNER,
    O.ME_WINNER // 7th point played at 40-40!
  ];
  const gpDeuce = wp.computeWinProbabilityAnalysis(
    replayDetailedHistory(deuceHist, F.BEST_OF_3, G),
    { format: F.BEST_OF_3, deuce_rule: G }
  );
  const advDeuce = wp.computeWinProbabilityAnalysis(
    replayDetailedHistory(deuceHist, F.BEST_OF_3, A),
    { format: F.BEST_OF_3, deuce_rule: A }
  );
  assertApprox(gpDeuce.point_importance[6], 2 * advDeuce.point_importance[6], 1e-9, 'GP 40-40 importance = 2x Adv 40-40');
  assertApprox(gpDeuce.wp_delta[6], 0.5 * gpDeuce.point_importance[6], 1e-9, 'symmetric delta = 0.5 * importance');
  assertApprox(advDeuce.wp_delta[6], 0.5 * advDeuce.point_importance[6], 1e-9, 'symmetric delta = 0.5 * importance');
});

test('computeWinProbabilityAnalysis handles Advantage deuce loops, Tiebreak (8-6), Super-Tiebreak (11-9), and Top Turning Points', () => {
  // Set 1: 6-6 in Advantage (including a deuce -> Ad-In -> 40-40 -> Ad-Out -> 40-40 -> Ad-In -> Game in Game 1),
  //        then Tiebreak won 8-6 by Our Team -> 7-6
  // Set 2: 0-6 Opponents
  // Set 3: Super-Tiebreak 9-9 -> 11-9 Our Team (Completed win -> 100%)
  const history = [];
  // Game 1 (Advantage deuce loop won by Our Team)
  history.push(
    O.ME_WINNER, O.PARTNER_WINNER, O.OPP_UE,
    O.OPP_WINNER, O.ME_UE, O.PARTNER_UE,       // 40-40
    O.ME_WINNER, O.OPP_WINNER,                 // Ad-In -> 40-40
    O.OPP_WINNER, O.PARTNER_WINNER,            // Ad-Out -> 40-40
    O.ME_WINNER, O.PARTNER_WINNER              // Ad-In -> Game (1-0)
  );
  // Alternate games to 6-6 (Opp wins 1-1, then 5 more pairs of Us/Opp)
  for (let p = 0; p < 4; p += 1) history.push(O.OPP_WINNER); // 1-1
  for (let g = 0; g < 5; g += 1) {
    for (let p = 0; p < 4; p += 1) history.push(O.ME_WINNER);
    for (let p = 0; p < 4; p += 1) history.push(O.OPP_WINNER);
  }
  // Tiebreak at 6-6: 6-6 -> 8-6 Our Team
  for (let p = 0; p < 6; p += 1) {
    history.push(O.PARTNER_WINNER);
    history.push(O.OPP_WINNER);
  }
  history.push(O.ME_WINNER, O.OPP_UE); // 8-6 TB win -> Set 1 7-6

  // Set 2: 0-6 Opponents (24 pts)
  for (let p = 0; p < 24; p += 1) {
    history.push(p % 2 === 0 ? O.OPP_WINNER : O.ME_UE);
  }

  // Set 3: Super-Tiebreak 9-9 -> 11-9 Our Team
  for (let p = 0; p < 9; p += 1) {
    history.push(O.ME_WINNER);
    history.push(O.PARTNER_UE);
  }
  history.push(O.PARTNER_WINNER, O.ME_WINNER); // 10-9, 11-9 -> Match Won!

  const detailed = replayDetailedHistory(history, F.SUPER_TIEBREAK, A);
  const analysis = wp.computeWinProbabilityAnalysis(detailed, { format: F.SUPER_TIEBREAK, deuce_rule: A });

  assert.equal(analysis.wp_scope, 'match');
  assertApprox(analysis.wp_final, 100, 1e-9);
  assertApprox(
    (analysis.clutch_impact.me + analysis.clutch_impact.partner) - analysis.clutch_impact.opponents,
    analysis.wp_final - 50,
    1e-9,
    'STB + TB + Advantage accounting identity'
  );

  // Every point satisfies |wp_delta| == 0.5 * point_importance
  for (let i = 0; i < analysis.wp_delta.length; i += 1) {
    assertApprox(
      Math.abs(analysis.wp_delta[i]),
      0.5 * analysis.point_importance[i],
      1e-9,
      `point #${i + 1} delta/importance parity`
    );
  }

  // Top Turning Points must include BOTH a positive swing and a negative swing, with STB match-deciding swings!
  assert.ok(analysis.turning_points.length >= 2 && analysis.turning_points.length <= 3);
  const posTp = analysis.turning_points.find((tp) => tp.direction === 'positive');
  const negTp = analysis.turning_points.find((tp) => tp.direction === 'negative');
  assert.ok(posTp, 'turning points must include biggest positive swing');
  assert.ok(negTp, 'turning points must include biggest negative swing');
  // At STB 9-9 -> 10-9 (wp 50% -> 75%, +25%) and 10-9 -> 11-9 (wp 75% -> 100%, +25%)
  assertApprox(posTp.wp_delta, 25, 1e-9, 'STB 9-9/10-9 positive swing is +25%');
  assert.match(posTp.score_before, /Super-Tiebreak/);
  // At STB 9-8 -> 9-9 (wp 75% -> 50%, -25%)
  assertApprox(negTp.wp_delta, -25, 1e-9, 'STB 9-8 -> 9-9 negative swing is -25%');
  assert.match(negTp.score_before, /Super-Tiebreak/);
});

test('computeWinProbabilityAnalysis uses per-Set WP resetting to 50% for Open-Ended matches and preserves Set-summed Clutch Impact identity', () => {
  // Open-Ended match:
  // Set 1: 6-0 Our Team (24 pts) -> Set 1 final WP = 100%
  // Set 2: 0-6 Opponents (24 pts) -> Set 2 resets to 50%, finishes at 0%
  // Set 3: 3 points won by Our Team (40-0 in Game 1) -> Set 3 resets to 50%, finishes mid-set > 50%
  const history = [];
  for (let i = 0; i < 24; i += 1) history.push(i % 2 === 0 ? O.ME_WINNER : O.PARTNER_WINNER);
  for (let i = 0; i < 24; i += 1) history.push(i % 2 === 0 ? O.OPP_WINNER : O.ME_UE);
  history.push(O.OPP_UE, O.ME_WINNER, O.PARTNER_WINNER);

  const detailed = replayDetailedHistory(history, F.OPEN_ENDED, G);
  const analysis = wp.computeWinProbabilityAnalysis(detailed, { format: F.OPEN_ENDED, deuce_rule: G });

  assert.equal(analysis.wp_scope, 'set');
  assert.equal(analysis.set_final_wp.length, 3);
  assertApprox(analysis.set_final_wp[0], 100, 1e-9, 'Set 1 ended at 100%');
  assertApprox(analysis.set_final_wp[1], 0, 1e-9, 'Set 2 ended at 0%');
  assert.ok(analysis.set_final_wp[2] > 50 && analysis.set_final_wp[2] < 100, 'Set 3 incomplete > 50%');

  // Verify Set 1 ends at 100%, Set 2 point 1 drops from 50% (NOT from 100%!)
  assertApprox(analysis.win_probability[23], 100, 1e-9, 'Set 1 final point WP is 100%');
  assert.ok(analysis.win_probability[24] < 50, 'Set 2 point 1 lost from 50% must be < 50%');
  assertApprox(analysis.win_probability[47], 0, 1e-9, 'Set 2 final point WP is 0%');
  assert.ok(analysis.win_probability[48] > 50, 'Set 3 point 1 won from 50% must be > 50%');

  // Exact accounting identity summed across sets:
  const expectedNet =
    (analysis.set_final_wp[0] - 50) +
    (analysis.set_final_wp[1] - 50) +
    (analysis.set_final_wp[2] - 50);
  assertApprox(analysis.clutch_impact.expected_net, expectedNet, 1e-9);
  assertApprox(
    (analysis.clutch_impact.me + analysis.clutch_impact.partner) - analysis.clutch_impact.opponents,
    expectedNet,
    1e-9,
    'Open-Ended multi-set Clutch Impact accounting identity'
  );
});

test('computeWinProbabilityAnalysis handles Incomplete, 0-point, 1-point, and 512-point capacity matches cleanly', () => {
  // 0-point match
  const empty = wp.computeWinProbabilityAnalysis(replayDetailedHistory([], F.BEST_OF_3, G), { format: F.BEST_OF_3, deuce_rule: G });
  assert.equal(empty.wp_scope, 'match');
  assert.equal(empty.wp_start, 50);
  assert.equal(empty.wp_final, 50);
  assert.deepEqual(empty.win_probability, []);
  assert.deepEqual(empty.turning_points, []);
  assert.deepEqual(empty.clutch_impact, { me: 0, partner: 0, team: 0, opponents: 0, expected_net: 0 });

  // 1-point Incomplete match
  const onePt = wp.computeWinProbabilityAnalysis(
    replayDetailedHistory([O.PARTNER_UE], F.BEST_OF_3, G),
    { format: F.BEST_OF_3, deuce_rule: G }
  );
  assert.equal(onePt.win_probability.length, 1);
  assert.ok(onePt.wp_final > 0 && onePt.wp_final < 50);
  assertApprox(onePt.clutch_impact.partner, onePt.wp_final - 50, 1e-9);
  assert.equal(onePt.turning_points.length, 1);
  assert.equal(onePt.turning_points[0].outcome, O.PARTNER_UE);
  assert.equal(onePt.turning_points[0].direction, 'negative');

  // 512-point Open-Ended Advantage match
  const capHist = [];
  for (let i = 0; i < scoring.MAX_HISTORY; i += 1) {
    if (i % 4 === 0) capHist.push(O.ME_WINNER);
    else if (i % 4 === 1) capHist.push(O.OPP_WINNER);
    else if (i % 4 === 2) capHist.push(O.PARTNER_UE);
    else capHist.push(O.OPP_UE);
  }
  const capDetailed = replayDetailedHistory(capHist, F.OPEN_ENDED, A);
  const capAnalysis = wp.computeWinProbabilityAnalysis(capDetailed, { format: F.OPEN_ENDED, deuce_rule: A });
  assert.equal(capAnalysis.win_probability.length, 512);
  let expectedCapNet = 0;
  for (const sWp of capAnalysis.set_final_wp) {
    expectedCapNet += (sWp - 50);
  }
  assertApprox(
    (capAnalysis.clutch_impact.me + capAnalysis.clutch_impact.partner) - capAnalysis.clutch_impact.opponents,
    expectedCapNet,
    1e-9,
    '512-point accounting identity'
  );
});

