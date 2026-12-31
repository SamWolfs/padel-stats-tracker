'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const scoring = require('../src/pkjs/scoring');
const analytics = require('../src/pkjs/analytics');

const O = scoring.PointOutcome;

function replayHistory(history, format, deuceRule) {
  const log = scoring.createMatchLog(
    format !== undefined ? format : scoring.MatchFormat.BEST_OF_3,
    deuceRule !== undefined ? deuceRule : scoring.DeuceRule.GOLDEN_POINT
  );
  log.history = history.slice();
  return scoring.replayDetailed(log);
}

test('computeMatchAnalytics builds cumulative Net Differential series for Me, Partner, Our Team, and Opponents', () => {
  // Worked 6-point sequence covering all 6 Point Outcomes:
  // #1 Me Winner     -> me:+1, ptr:0,  team:+1, opp:0
  // #2 Partner UE    -> me:+1, ptr:-1, team:0,  opp:0
  // #3 Opp UE        -> me:+1, ptr:-1, team:0,  opp:-1
  // #4 Partner Winner-> me:+1, ptr:0,  team:+1, opp:-1
  // #5 Opp Winner    -> me:+1, ptr:0,  team:+1, opp:0
  // #6 Me UE         -> me:0,  ptr:0,  team:0,  opp:0
  const history = [
    O.ME_WINNER,
    O.PARTNER_UE,
    O.OPP_UE,
    O.PARTNER_WINNER,
    O.OPP_WINNER,
    O.ME_UE
  ];
  const detailed = replayHistory(history);
  const result = analytics.computeMatchAnalytics(detailed);

  assert.ok(result && result.timeline, 'analytics must include timeline object');
  assert.equal(result.timeline.total_points, 6);
  assert.deepEqual(result.timeline.net_diff, {
    me: [1, 1, 1, 1, 1, 0],
    partner: [0, -1, -1, 0, 0, 0],
    team: [1, 0, 0, 1, 1, 0],
    opponents: [0, 0, -1, -1, 0, 0]
  });
});

test('computeMatchAnalytics computes Momentum EMA (alpha=0.25) scaled [-100, +100] with exact symmetry and bounds', () => {
  // #1 Me Winner (+1):  25
  // #2 Opp UE    (+1):  43.75
  // #3 Me UE     (-1):  7.8125  -> 7.81
  // #4 Opp Winner(-1): -19.140625 -> -19.14
  const history = [O.ME_WINNER, O.OPP_UE, O.ME_UE, O.OPP_WINNER];
  const detailed = replayHistory(history);
  const result = analytics.computeMatchAnalytics(detailed);

  assert.equal(analytics.MOMENTUM_ALPHA, 0.25);
  assert.deepEqual(result.timeline.momentum, [25, 43.75, 7.81, -19.14]);

  // Exact symmetry when outcomes are flipped to opposite side
  const flipped = [O.OPP_WINNER, O.PARTNER_UE, O.PARTNER_WINNER, O.ME_WINNER];
  const flippedResult = analytics.computeMatchAnalytics(replayHistory(flipped));
  assert.deepEqual(flippedResult.timeline.momentum, [-25, -43.75, -7.81, 19.14]);

  // Strict [-100, +100] bounds across a long streak (open-ended 120 straight wins & 120 straight losses)
  const winStreak = new Array(120).fill(O.ME_WINNER);
  const winMomentum = analytics.computeMatchAnalytics(
    replayHistory(winStreak, scoring.MatchFormat.OPEN_ENDED)
  ).timeline.momentum;
  assert.equal(winMomentum.length, 120);
  for (const v of winMomentum) {
    assert.ok(Number.isFinite(v) && v >= -100 && v <= 100, `momentum ${v} must be within [-100, 100]`);
  }
  assert.ok(winMomentum[winMomentum.length - 1] > 99 && winMomentum[winMomentum.length - 1] <= 100);

  const lossStreak = new Array(120).fill(O.OPP_WINNER);
  const lossMomentum = analytics.computeMatchAnalytics(
    replayHistory(lossStreak, scoring.MatchFormat.OPEN_ENDED)
  ).timeline.momentum;
  assert.equal(lossMomentum.length, 120);
  for (const v of lossMomentum) {
    assert.ok(Number.isFinite(v) && v >= -100 && v <= 100, `momentum ${v} must be within [-100, 100]`);
  }
  assert.ok(lossMomentum[lossMomentum.length - 1] < -99 && lossMomentum[lossMomentum.length - 1] >= -100);
});

test('computeMatchAnalytics records Set boundary point indices across single-set, Tiebreak, and Super-Tiebreak matches', () => {
  // Single-set incomplete match (5 points) -> no inter-set boundaries
  const singleSet = analytics.computeMatchAnalytics(
    replayHistory([O.ME_WINNER, O.PARTNER_WINNER, O.ME_UE, O.OPP_WINNER, O.OPP_UE])
  ).timeline;
  assert.deepEqual(singleSet.set_boundaries, []);
  assert.deepEqual(singleSet.sets, [
    {
      set_number: 1,
      start_point: 1,
      end_point: 5,
      my_games: 0,
      opp_games: 0,
      is_tiebreak: false,
      is_super_tiebreak: false,
      is_complete: false
    }
  ]);

  // 3-set Super-Tiebreak match:
  // Set 1: 6-6 (48 pts) + 7-0 Tiebreak (7 pts) = 55 pts (7-6 TB)
  // Set 2: 0-6 (24 pts) -> cumulative 79 pts
  // Set 3: Super-Tiebreak won 10-8 (18 pts) -> cumulative 97 pts
  const history = [];
  for (let g = 0; g < 6; g += 1) {
    for (let p = 0; p < 4; p += 1) history.push(O.ME_WINNER);
    for (let p = 0; p < 4; p += 1) history.push(O.OPP_WINNER);
  }
  for (let p = 0; p < 7; p += 1) history.push(O.PARTNER_WINNER); // Set 1 ends at #55
  for (let p = 0; p < 24; p += 1) history.push(O.OPP_WINNER);    // Set 2 ends at #79
  for (let p = 0; p < 8; p += 1) {
    history.push(O.ME_WINNER);
    history.push(O.OPP_WINNER);
  }
  history.push(O.ME_WINNER, O.PARTNER_WINNER);                   // STB ends at #97

  const detailed = replayHistory(history, scoring.MatchFormat.SUPER_TIEBREAK, scoring.DeuceRule.GOLDEN_POINT);
  const tl = analytics.computeMatchAnalytics(detailed).timeline;

  assert.equal(tl.total_points, 97);
  assert.equal(tl.net_diff.team.length, 97);
  assert.equal(tl.momentum.length, 97);
  assert.deepEqual(tl.set_boundaries, [
    { set_number: 2, point_index: 55, is_super_tiebreak: false },
    { set_number: 3, point_index: 79, is_super_tiebreak: true }
  ]);
  assert.deepEqual(tl.sets, [
    {
      set_number: 1,
      start_point: 1,
      end_point: 55,
      my_games: 7,
      opp_games: 6,
      is_tiebreak: true,
      is_super_tiebreak: false,
      is_complete: true
    },
    {
      set_number: 2,
      start_point: 56,
      end_point: 79,
      my_games: 0,
      opp_games: 6,
      is_tiebreak: false,
      is_super_tiebreak: false,
      is_complete: true
    },
    {
      set_number: 3,
      start_point: 80,
      end_point: 97,
      my_games: 10,
      opp_games: 8,
      is_tiebreak: false,
      is_super_tiebreak: true,
      is_complete: true
    }
  ]);

  // Final cumulative Net Differential matches detailed.net_diff exactly
  const last = tl.total_points - 1;
  assert.equal(tl.net_diff.me[last], detailed.net_diff.me);
  assert.equal(tl.net_diff.partner[last], detailed.net_diff.partner);
  assert.equal(tl.net_diff.team[last], detailed.net_diff.team);
  assert.equal(tl.net_diff.opponents[last], detailed.net_diff.opponents);
});

test('computeMatchAnalytics handles 0-point, 1-point, and 512-point capacity edge cases cleanly', () => {
  // 0-point match
  const emptyTl = analytics.computeMatchAnalytics(replayHistory([])).timeline;
  assert.equal(emptyTl.total_points, 0);
  assert.deepEqual(emptyTl.net_diff, { me: [], partner: [], team: [], opponents: [] });
  assert.deepEqual(emptyTl.momentum, []);
  assert.deepEqual(emptyTl.set_boundaries, []);
  assert.deepEqual(emptyTl.sets, []);

  // 1-point match
  const onePtTl = analytics.computeMatchAnalytics(replayHistory([O.OPP_UE])).timeline;
  assert.equal(onePtTl.total_points, 1);
  assert.deepEqual(onePtTl.net_diff, { me: [0], partner: [0], team: [0], opponents: [-1] });
  assert.deepEqual(onePtTl.momentum, [25]);
  assert.deepEqual(onePtTl.set_boundaries, []);

  // 512-point capacity match (Advantage deuce marathon in Open-Ended format so all 512 points count)
  const capHistory = [];
  for (let i = 0; i < scoring.MAX_HISTORY; i += 1) {
    // Alternate to stay in deuce forever inside Game 1 after 3-3, or oscillate across 4 outcomes
    capHistory.push(i % 2 === 0 ? O.ME_WINNER : O.OPP_UE);
  }
  // Use a balanced 512-point sequence that stays active (alternating Our Team / Opponents in Advantage)
  const marathonHistory = [];
  for (let i = 0; i < scoring.MAX_HISTORY; i += 1) {
    if (i % 4 === 0) marathonHistory.push(O.ME_WINNER);
    else if (i % 4 === 1) marathonHistory.push(O.OPP_WINNER);
    else if (i % 4 === 2) marathonHistory.push(O.PARTNER_UE);
    else marathonHistory.push(O.OPP_UE);
  }
  const marathonDetailed = replayHistory(
    marathonHistory,
    scoring.MatchFormat.OPEN_ENDED,
    scoring.DeuceRule.ADVANTAGE
  );
  assert.equal(marathonDetailed.total_points, 512);
  const capTl = analytics.computeMatchAnalytics(marathonDetailed).timeline;
  assert.equal(capTl.total_points, 512);
  assert.equal(capTl.net_diff.me.length, 512);
  assert.equal(capTl.net_diff.partner.length, 512);
  assert.equal(capTl.net_diff.team.length, 512);
  assert.equal(capTl.net_diff.opponents.length, 512);
  assert.equal(capTl.momentum.length, 512);
  assert.equal(capTl.net_diff.team[511], marathonDetailed.net_diff.team);
  assert.equal(capTl.net_diff.opponents[511], marathonDetailed.net_diff.opponents);
  for (let i = 0; i < 512; i += 1) {
    assert.ok(Number.isFinite(capTl.momentum[i]) && capTl.momentum[i] >= -100 && capTl.momentum[i] <= 100);
  }
});

test('computeMatchAnalytics integrates Win Probability, Point Importance, Clutch Impact, and Top Turning Points', () => {
  // Best of 3 Golden Point completed win (6-0, 6-0) -> wp_scope 'match', ends at 100%
  const winHist = [];
  for (let i = 0; i < 48; i += 1) {
    winHist.push(i % 2 === 0 ? O.ME_WINNER : O.PARTNER_WINNER);
  }
  const winDetailed = replayHistory(winHist, scoring.MatchFormat.BEST_OF_3, scoring.DeuceRule.GOLDEN_POINT);
  const winRes = analytics.computeMatchAnalytics(winDetailed);

  assert.equal(winRes.timeline.wp_scope, 'match');
  assert.equal(winRes.timeline.wp_start, 50);
  assert.ok(Math.abs(winRes.timeline.wp_final - 100) < 1e-9);
  assert.equal(winRes.timeline.win_probability.length, 48);
  assert.equal(winRes.timeline.point_importance.length, 48);
  assert.equal(winRes.timeline.wp_delta.length, 48);
  assert.ok(winRes.clutch_impact, 'analytics must include clutch_impact');
  assert.ok(
    Math.abs(((winRes.clutch_impact.me + winRes.clutch_impact.partner) - winRes.clutch_impact.opponents) - 50) < 1e-9,
    'Clutch Impact accounting identity must hold'
  );
  assert.ok(Array.isArray(winRes.turning_points) && winRes.turning_points.length > 0);

  // Open-Ended match -> wp_scope 'set', resets to 50% at Set 2
  const oeHist = new Array(24).fill(O.ME_WINNER).concat([O.OPP_WINNER]);
  const oeDetailed = replayHistory(oeHist, scoring.MatchFormat.OPEN_ENDED, scoring.DeuceRule.ADVANTAGE);
  const oeRes = analytics.computeMatchAnalytics(oeDetailed);
  assert.equal(oeRes.timeline.wp_scope, 'set');
  assert.ok(Math.abs(oeRes.timeline.win_probability[23] - 100) < 1e-9);
  assert.ok(oeRes.timeline.win_probability[24] < 50);
  const oeExpected = (oeRes.timeline.set_final_wp[0] - 50) + (oeRes.timeline.set_final_wp[1] - 50);
  assert.ok(
    Math.abs(((oeRes.clutch_impact.me + oeRes.clutch_impact.partner) - oeRes.clutch_impact.opponents) - oeExpected) < 1e-9
  );
});

