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

test('computeMatchAnalytics computes Point-Ending Split, Me vs Partner workload share, and per-Set fade deltas', () => {
  // Worked 2-set Best of 3 Golden Point match (6-0, 6-0 = 48 points total):
  // Set 1 (24 pts): 12 Me Winners, 6 Partner Winners, 6 Opponents Unforced Errors
  //   -> Our Winners = 18 (75.0%), Our UE = 0 (0.0%), Me W = 12, Partner W = 6
  // Set 2 (24 pts): 6 Me Winners, 6 Partner Winners, 12 Opponents Unforced Errors (Wait - let's include UEs & Opp Winners too!)
  // Better worked 2-set match:
  // Set 1: 6-1 (28 points):
  //   6 games won by Our Team (4 pts each = 24 pts): 12 ME_WINNER, 6 PARTNER_WINNER, 6 OPP_UE
  //   1 game won by Opponents (4 pts): 2 ME_UE, 1 PARTNER_UE, 1 OPP_WINNER
  //   Set 1 totals: 28 pts -> Team W = 18 (64.3%), Team UE = 3 (10.7%)
  // Set 2: 6-2 (32 points):
  //   6 games won by Our Team (24 pts): 6 ME_WINNER, 6 PARTNER_WINNER, 12 OPP_UE
  //   2 games won by Opponents (8 pts): 4 ME_UE, 2 PARTNER_UE, 2 OPP_WINNER
  //   Set 2 totals: 32 pts -> Team W = 12 (37.5%), Team UE = 6 (18.8%)
  // Overall (60 points):
  //   ME_WINNER = 18, PARTNER_WINNER = 12 -> our_winners = 30 (50.0%)
  //   OPP_UE = 18 (30.0%)
  //   ME_UE = 6, PARTNER_UE = 3 -> our_unforced_errors = 9 (15.0%)
  //   OPP_WINNER = 3 (5.0%)
  //   Total UE share = (9 + 18) / 60 = 27 / 60 = 45.0%
  //   Me decisive = 18 + 6 = 24; Partner decisive = 12 + 3 = 15; Team decisive = 39
  //   Me share = 24/39 = 61.5%, Partner share = 38.5% (sum = 100.0%)
  const history = [];
  // Set 1: 6 games Our Team, 1 game Opponents
  for (let i = 0; i < 12; i += 1) history.push(O.ME_WINNER);
  for (let i = 0; i < 6; i += 1) history.push(O.PARTNER_WINNER);
  for (let i = 0; i < 2; i += 1) history.push(O.OPP_UE); // completes game 5 (5-0)
  history.push(O.ME_UE, O.ME_UE, O.PARTNER_UE, O.OPP_WINNER); // 5-1
  for (let i = 0; i < 4; i += 1) history.push(O.OPP_UE); // 6-1 (Set 1 won)

  // Set 2: 6 games Our Team, 2 games Opponents
  for (let i = 0; i < 6; i += 1) history.push(O.ME_WINNER);
  for (let i = 0; i < 6; i += 1) history.push(O.PARTNER_WINNER); // 3-0
  history.push(O.ME_UE, O.ME_UE, O.PARTNER_UE, O.OPP_WINNER); // 3-1
  history.push(O.ME_UE, O.ME_UE, O.PARTNER_UE, O.OPP_WINNER); // 3-2
  for (let i = 0; i < 12; i += 1) history.push(O.OPP_UE); // 6-2 (Set 2 & Match won)

  const detailed = replayHistory(history, scoring.MatchFormat.BEST_OF_3, scoring.DeuceRule.GOLDEN_POINT);
  const res = analytics.computeMatchAnalytics(detailed, {
    format: scoring.MatchFormat.BEST_OF_3,
    deuce_rule: scoring.DeuceRule.GOLDEN_POINT
  });

  assert.ok(res.profile, 'analytics must include profile object');

  // Point-Ending Split
  const split = res.profile.point_ending_split;
  assert.equal(split.total_points, 60);
  assert.deepEqual(split.our_winners, { count: 30, pct: 50 });
  assert.deepEqual(split.opponents_unforced_errors, { count: 18, pct: 30 });
  assert.deepEqual(split.our_unforced_errors, { count: 9, pct: 15 });
  assert.deepEqual(split.opponents_winners, { count: 3, pct: 5 });
  assert.deepEqual(split.total_unforced_errors, { count: 27, pct: 45 });
  assert.equal(
    split.our_winners.count + split.opponents_unforced_errors.count +
    split.our_unforced_errors.count + split.opponents_winners.count,
    detailed.total_points
  );

  // Workload share & individual rates
  const wl = res.profile.workload;
  assert.equal(wl.me_decisive, 24);
  assert.equal(wl.partner_decisive, 15);
  assert.equal(wl.team_decisive, 39);
  assert.equal(wl.me_share_pct, 61.5);
  assert.equal(wl.partner_share_pct, 38.5);
  assert.equal(wl.me_share_pct + wl.partner_share_pct, 100);
  assert.equal(wl.me.winner_pct, 30);
  assert.equal(wl.me.unforced_error_pct, 10);
  assert.equal(wl.partner.winner_pct, 20);
  assert.equal(wl.partner.unforced_error_pct, 5);
  assert.equal(wl.team.winner_pct, 50);
  assert.equal(wl.team.unforced_error_pct, 15);

  // Per-Set fade deltas (Set 1 -> Set 2)
  const fade = res.profile.set_fade;
  assert.equal(fade.sets.length, 2);
  assert.equal(fade.sets[0].set_number, 1);
  assert.equal(fade.sets[0].winner_pct, 64.3);
  assert.equal(fade.sets[0].unforced_error_pct, 10.7);
  assert.equal(fade.sets[1].set_number, 2);
  assert.equal(fade.sets[1].winner_pct, 37.5);
  assert.equal(fade.sets[1].unforced_error_pct, 18.8);
  assert.deepEqual(fade.delta, {
    from_set: 1,
    to_set: 2,
    to_is_super_tiebreak: false,
    winner_pct_delta: -26.8,
    unforced_error_pct_delta: 8.1
  });

  // Zero-decisive Our Team edge case (all points decided by Opponents)
  const oppOnly = analytics.computeMatchAnalytics(replayHistory([O.OPP_UE, O.OPP_WINNER]));
  assert.equal(oppOnly.profile.workload.team_decisive, 0);
  assert.equal(oppOnly.profile.workload.me_share_pct, null);
  assert.equal(oppOnly.profile.workload.partner_share_pct, null);
  assert.equal(oppOnly.profile.set_fade.sets.length, 1);
  assert.equal(oppOnly.profile.set_fade.delta, null);
});

test('computeMatchAnalytics computes Mental Reset Bounce-Back Rate and back-to-back Unforced Errors within each Set only', () => {
  // Construct a 2-set match where:
  // Set 1 (Opponents win 6-0, 24 points):
  //   Game 1: [ME_UE, ME_WINNER, ME_UE, ME_UE, PARTNER_UE, OPP_WINNER]
  //     Pairs inside Set 1 from Game 1:
  //       #1 ME_UE -> #2 ME_WINNER    (team eligible, bounce won; me eligible, bounce won)
  //       #3 ME_UE -> #4 ME_UE        (team eligible, b2b UE;     me eligible, b2b UE)
  //       #4 ME_UE -> #5 PARTNER_UE   (team eligible, b2b UE;     me eligible, NOT b2b me UE)
  //       #5 PARTNER_UE -> #6 OPP_WINNER (team eligible, neither; me not eligible)
  //       Score after #6: 15-40 -> #6 OPP_WINNER wins Game 1 (0-1)
  //   Games 2-5: 16 OPP_WINNER (0-5)
  //   Game 6: [OPP_WINNER, OPP_WINNER, OPP_WINNER, ME_UE] -> #26 ME_UE is FINAL point of Set 1 (0-6)!
  //     MUST BE IGNORED (not eligible), even though Set 2 starts with ME_WINNER!
  // Set 2 (incomplete, 4 points):
  //   [ME_WINNER, PARTNER_UE, OPP_UE, ME_UE]
  //     #27 ME_WINNER (first point of Set 2 — must NOT pair with Set 1's last point)
  //     #28 PARTNER_UE -> #29 OPP_UE  (team eligible, bounce won; me not eligible)
  //     #30 ME_UE is FINAL point of Match -> MUST BE IGNORED!
  //
  // Totals expected:
  //   Our Team: eligible = 5 (4 in Set 1 + 1 in Set 2)
  //             bounce_back_won = 2 (#1->#2 and #28->#29) => 40.0%
  //             back_to_back_ue = 2 (#3->#4 and #4->#5)   => 40.0%
  //   Me:       eligible = 3 (#1, #3, #4 in Set 1)
  //             bounce_back_won = 1 (#1->#2)              => 33.3%
  //             back_to_back_ue = 1 (#3->#4)              => 33.3%
  const history = [
    // Set 1 Game 1 (5 pts -> 0-1) + first point of Game 2
    O.ME_UE, O.ME_WINNER, O.ME_UE, O.ME_UE, O.PARTNER_UE, O.OPP_WINNER
  ];
  for (let i = 0; i < 15; i += 1) history.push(O.OPP_WINNER); // finish Game 2 + Games 3-5 -> 0-5
  history.push(O.OPP_WINNER, O.OPP_WINNER, O.OPP_WINNER, O.ME_UE); // Game 6 -> 0-6 (Set 1 ends on ME_UE)
  // Set 2
  history.push(O.ME_WINNER, O.PARTNER_UE, O.OPP_UE, O.ME_UE); // Match ends on ME_UE

  const detailed = replayHistory(history, scoring.MatchFormat.BEST_OF_3, scoring.DeuceRule.GOLDEN_POINT);
  assert.equal(detailed.sets.length, 2);
  assert.equal(detailed.sets[0].my_games, 0);
  assert.equal(detailed.sets[0].opp_games, 6);
  const mr = analytics.computeMatchAnalytics(detailed).profile.mental_reset;

  assert.deepEqual(mr.team, {
    eligible_points: 5,
    bounce_back_won: 2,
    bounce_back_pct: 40,
    back_to_back_ue: 2,
    back_to_back_ue_pct: 40
  });
  assert.deepEqual(mr.me, {
    eligible_points: 3,
    bounce_back_won: 1,
    bounce_back_pct: 33.3,
    back_to_back_ue: 1,
    back_to_back_ue_pct: 33.3
  });

  // Zero eligible points (no UEs, and single UE on final point only) -> null percentages
  const noUe = analytics.computeMatchAnalytics(replayHistory([O.ME_WINNER, O.OPP_WINNER])).profile.mental_reset;
  assert.deepEqual(noUe.team, {
    eligible_points: 0,
    bounce_back_won: 0,
    bounce_back_pct: null,
    back_to_back_ue: 0,
    back_to_back_ue_pct: null
  });
  assert.deepEqual(noUe.me, {
    eligible_points: 0,
    bounce_back_won: 0,
    bounce_back_pct: null,
    back_to_back_ue: 0,
    back_to_back_ue_pct: null
  });

  const finalPointUeOnly = analytics.computeMatchAnalytics(replayHistory([O.ME_WINNER, O.ME_UE])).profile.mental_reset;
  assert.equal(finalPointUeOnly.team.eligible_points, 0);
  assert.equal(finalPointUeOnly.team.bounce_back_pct, null);
  assert.equal(finalPointUeOnly.me.eligible_points, 0);
  assert.equal(finalPointUeOnly.me.bounce_back_pct, null);
});

test('computeMatchAnalytics classifies Golden Point, Game/Set/Match Points, and Clutch vs Neutral Net Differential', () => {
  // Worked Best of 3 Golden Point match:
  // Set 1 (Our Team wins 6-1):
  //   Game 1 (1-0): 3 neutral Our Team pts (ME_WINNER x3 -> 40-0), 3 Opp pts (OPP_WINNER x2, ME_UE x1 -> 40-40),
  //                 then Golden Point won by PARTNER_WINNER!
  //                 Note: At 40-0 (#4 OPP_WINNER), 40-15 (#5 OPP_WINNER), 40-30 (#6 ME_UE): Our Team had 3 offensive Game Points (0/3 converted).
  //                 At 40-40 (#7 PARTNER_WINNER): Golden Point + offensive Game Point (converted 1/4) + defensive Game Point faced (saved 1/1)!
  //                 Neutral points in Game 1: #1, #2, #3 (ME_WINNER x3 -> neutral me:+3).
  //                 Clutch points in Game 1: #4(OPP_W), #5(OPP_W), #6(ME_UE), #7(PARTNER_W).
  //   Game 2 (1-1): 3 pts to 0-40 (OPP_UE? no, OPP_WINNER x3 -> 0-40), 3 pts Our Team (ME_WINNER x3 -> 40-40),
  //                 then Golden Point lost by PARTNER_UE!
  //                 Neutral: #1,#2,#3 (OPP_WINNER x3).
  //                 At 0-40 (#4 ME_W), 15-40 (#5 ME_W), 30-40 (#6 ME_W): 3 defensive Game Points faced (saved 3/3).
  //                 At 40-40 (#7 PARTNER_UE): Golden Point lost + offensive GP missed (0/1) + defensive GP faced not saved (0/1).
  //   Games 3-7 (6-1): 5 clean love games (5 x 4 = 20 ME_WINNER).
  //                 Each game has 3 neutral pts + 1 offensive GP (converted 5/5).
  //                 Game 7's 40-0 point is also a Set Point (converted 1/1)!
  // Set 2 (Our Team wins 6-0):
  //   6 clean love games (24 PARTNER_WINNER):
  //                 Each game has 3 neutral pts + 1 offensive GP (converted 6/6).
  //                 Game 6's 40-0 point is Game Point + Set Point + Match Point (converted 1/1)!
  const history = [
    // Set 1 Game 1 -> 1-0 (GP won by PARTNER_WINNER)
    O.ME_WINNER, O.ME_WINNER, O.ME_WINNER,
    O.OPP_WINNER, O.OPP_WINNER, O.ME_UE,
    O.PARTNER_WINNER,
    // Set 1 Game 2 -> 1-1 (GP lost by PARTNER_UE)
    O.OPP_WINNER, O.OPP_WINNER, O.OPP_WINNER,
    O.ME_WINNER, O.ME_WINNER, O.ME_WINNER,
    O.PARTNER_UE
  ];
  for (let i = 0; i < 20; i += 1) history.push(O.ME_WINNER);      // Set 1: 6-1
  for (let i = 0; i < 24; i += 1) history.push(O.PARTNER_WINNER); // Set 2: 6-0

  const detailed = replayHistory(history, scoring.MatchFormat.BEST_OF_3, scoring.DeuceRule.GOLDEN_POINT);
  const res = analytics.computeMatchAnalytics(detailed, {
    format: scoring.MatchFormat.BEST_OF_3,
    deuce_rule: scoring.DeuceRule.GOLDEN_POINT
  });

  assert.ok(res.clutch, 'analytics must include clutch object');
  const c = res.clutch;
  assert.equal(c.deuce_rule, scoring.DeuceRule.GOLDEN_POINT);
  assert.equal(c.golden_point.won, 1);
  assert.equal(c.golden_point.lost, 1);
  assert.equal(c.golden_point.total, 2);
  assert.equal(c.golden_point.win_pct, 50);
  assert.deepEqual(c.golden_point.outcomes, [0, 1, 0, 0, 1, 0]);
  assert.equal(c.advantage_deuce.total, 0);
  assert.equal(c.advantage_deuce.win_pct, null);

  // Game points:
  //   Offensive: Game 1 (4 opp, 1 won) + Game 2 (1 opp, 0 won) + Games 3-7 (5 opp, 5 won) + Set 2 (6 opp, 6 won) = 12/16 (75.0%)
  //   Defensive: Game 1 (1 faced, 1 saved) + Game 2 (4 faced, 3 saved) = 4/5 (80.0%)
  assert.deepEqual(c.conversion_and_saves.game_points, {
    converted: 12,
    opportunities: 16,
    conversion_pct: 75,
    saved: 4,
    faced: 5,
    save_pct: 80
  });
  // Set points: Set 1 Game 7 (1/1) + Set 2 Game 6 (1/1) = 2/2 (100%), faced 0
  assert.deepEqual(c.conversion_and_saves.set_points, {
    converted: 2,
    opportunities: 2,
    conversion_pct: 100,
    saved: 0,
    faced: 0,
    save_pct: null
  });
  // Match points: Set 2 Game 6 (1/1 = 100%), faced 0
  assert.deepEqual(c.conversion_and_saves.match_points, {
    converted: 1,
    opportunities: 1,
    conversion_pct: 100,
    saved: 0,
    faced: 0,
    save_pct: null
  });

  // Additive invariants: clutch + neutral = total
  assert.equal(c.total_clutch_points + c.total_neutral_points, detailed.total_points);
  assert.equal(c.total_clutch_points, 19); // 4 (G1) + 4 (G2) + 5 (G3-7) + 6 (S2) = 19
  assert.equal(c.total_neutral_points, 39); // 3 (G1) + 3 (G2) + 15 (G3-7) + 18 (S2) = 39
  assert.equal(c.clutch_net_diff.me + c.neutral_net_diff.me, detailed.net_diff.me);
  assert.equal(c.clutch_net_diff.partner + c.neutral_net_diff.partner, detailed.net_diff.partner);
  assert.equal(c.clutch_net_diff.team + c.neutral_net_diff.team, detailed.net_diff.team);
  assert.equal(c.clutch_net_diff.opponents + c.neutral_net_diff.opponents, detailed.net_diff.opponents);
  assert.equal(c.tiebreaks.combined.has_any, false);
});

test('computeMatchAnalytics classifies Advantage deuce, Open-Ended, Tiebreak, and Super-Tiebreak Clutch Points accurately', () => {
  // 1) Advantage deuce loop in Open-Ended format:
  //    30-30 -> 40-30 (GP missed) -> 40-40 (Deuce #1 -> Ad-In) -> Ad-In (#2 -> 40-40, GP missed)
  //    -> 40-40 (#3 -> Ad-Out) -> Ad-Out (#4 -> 40-40, GP saved)
  //    -> 40-40 (#5 -> Ad-In) -> Ad-In (#6 -> Game won!)
  const advHistory = [
    O.ME_WINNER, O.ME_WINNER, O.OPP_WINNER, O.OPP_WINNER, // 30-30 (4 neutral)
    O.ME_WINNER,   // 40-30 (neutral)
    O.OPP_WINNER,  // at 40-30 (off GP missed) -> 40-40
    O.ME_WINNER,   // at 40-40 (Adv deuce #1, won) -> Ad-In
    O.ME_UE,       // at Ad-In (Adv deuce #2 + off GP missed) -> 40-40
    O.OPP_WINNER,  // at 40-40 (Adv deuce #3, lost) -> Ad-Out
    O.OPP_UE,      // at Ad-Out (Adv deuce #4 + def GP saved) -> 40-40
    O.PARTNER_WINNER, // at 40-40 (Adv deuce #5, won) -> Ad-In
    O.ME_WINNER    // at Ad-In (Adv deuce #6 + off GP converted) -> Game!
  ];
  const advDetailed = replayHistory(advHistory, scoring.MatchFormat.OPEN_ENDED, scoring.DeuceRule.ADVANTAGE);
  const advClutch = analytics.computeMatchAnalytics(advDetailed, {
    format: scoring.MatchFormat.OPEN_ENDED,
    deuce_rule: scoring.DeuceRule.ADVANTAGE
  }).clutch;

  assert.equal(advClutch.deuce_rule, scoring.DeuceRule.ADVANTAGE);
  assert.equal(advClutch.golden_point.total, 0);
  assert.equal(advClutch.advantage_deuce.total, 6);
  assert.equal(advClutch.advantage_deuce.won, 4);
  assert.equal(advClutch.advantage_deuce.lost, 2);
  assert.equal(advClutch.advantage_deuce.win_pct, 66.7);
  assert.deepEqual(advClutch.advantage_deuce.outcomes, [2, 1, 1, 1, 0, 1]);
  // Offensive GPs: 40-30 (missed), first Ad-In (missed), second Ad-In (converted) -> 1/3 (33.3%)
  // Defensive GPs: Ad-Out (saved) -> 1/1 (100%)
  assert.deepEqual(advClutch.conversion_and_saves.game_points, {
    converted: 1,
    opportunities: 3,
    conversion_pct: 33.3,
    saved: 1,
    faced: 1,
    save_pct: 100
  });
  assert.equal(advClutch.conversion_and_saves.match_points.opportunities, 0);
  assert.equal(advClutch.conversion_and_saves.match_points.faced, 0);
  assert.equal(advClutch.total_clutch_points, 7); // 40-30 + 6 deuce/Ad points
  assert.equal(advClutch.total_neutral_points, 5);

  // 2) Super-Tiebreak match with Set 1 Tiebreak (7-5 won) + Set 2 (0-6) + Set 3 Super-Tiebreak (10-8 won)
  const stbHistory = [];
  for (let g = 0; g < 6; g += 1) {
    for (let p = 0; p < 4; p += 1) stbHistory.push(O.ME_WINNER);
    for (let p = 0; p < 4; p += 1) stbHistory.push(O.OPP_WINNER);
  }
  // Set 1 TB (7-5): 5 alternating pairs (5-5), then 2 PARTNER_WINNER (7-5)
  for (let p = 0; p < 5; p += 1) {
    stbHistory.push(O.ME_WINNER, O.OPP_WINNER);
  }
  stbHistory.push(O.PARTNER_WINNER, O.PARTNER_WINNER); // 6-5 (Set Point converted!) -> 7-5 (Set 1 won 7-6)
  // Set 2 (0-6)
  for (let p = 0; p < 24; p += 1) stbHistory.push(O.OPP_WINNER);
  // Set 3 Super-Tiebreak (10-8): 8 alternating pairs (8-8), then 2 ME_WINNER (10-8)
  for (let p = 0; p < 8; p += 1) {
    stbHistory.push(O.PARTNER_WINNER, O.ME_UE);
  }
  stbHistory.push(O.ME_WINNER, O.ME_WINNER); // 9-8 (Set + Match Point converted!) -> 10-8

  const stbDetailed = replayHistory(stbHistory, scoring.MatchFormat.SUPER_TIEBREAK, scoring.DeuceRule.GOLDEN_POINT);
  const stbClutch = analytics.computeMatchAnalytics(stbDetailed, {
    format: scoring.MatchFormat.SUPER_TIEBREAK,
    deuce_rule: scoring.DeuceRule.GOLDEN_POINT
  }).clutch;

  assert.equal(stbClutch.tiebreaks.combined.has_any, true);
  assert.equal(stbClutch.tiebreaks.tiebreak.points_played, 12);
  assert.equal(stbClutch.tiebreaks.tiebreak.points_won, 7);
  assert.equal(stbClutch.tiebreaks.tiebreak.points_lost, 5);
  assert.equal(stbClutch.tiebreaks.tiebreak.finished, 1);
  assert.equal(stbClutch.tiebreaks.tiebreak.won, 1);
  assert.equal(stbClutch.tiebreaks.tiebreak.lost, 0);
  assert.deepEqual(stbClutch.tiebreaks.tiebreak.net_diff, { me: 5, partner: 2, team: 7, opponents: 5 });

  assert.equal(stbClutch.tiebreaks.super_tiebreak.points_played, 18);
  assert.equal(stbClutch.tiebreaks.super_tiebreak.points_won, 10);
  assert.equal(stbClutch.tiebreaks.super_tiebreak.points_lost, 8);
  assert.equal(stbClutch.tiebreaks.super_tiebreak.finished, 1);
  assert.equal(stbClutch.tiebreaks.super_tiebreak.won, 1);
  assert.equal(stbClutch.tiebreaks.super_tiebreak.lost, 0);
  assert.deepEqual(stbClutch.tiebreaks.super_tiebreak.net_diff, { me: -6, partner: 8, team: 2, opponents: 0 });

  assert.equal(stbClutch.tiebreaks.combined.finished, 2);
  assert.equal(stbClutch.tiebreaks.combined.won, 2);
  assert.equal(stbClutch.tiebreaks.combined.lost, 0);
  assert.equal(stbClutch.tiebreaks.combined.win_pct, 100);
  // Set points: 1 in TB (6-5) + 1 in STB (9-8) = 2/2; faced 1 in Set 2 (0-5, 0-40) = 0/1
  assert.equal(stbClutch.conversion_and_saves.set_points.converted, 2);
  assert.equal(stbClutch.conversion_and_saves.set_points.opportunities, 2);
  assert.equal(stbClutch.conversion_and_saves.set_points.faced, 1);
  assert.equal(stbClutch.conversion_and_saves.set_points.saved, 0);
  // Match points: 1 in STB (9-8) = 1/1
  assert.equal(stbClutch.conversion_and_saves.match_points.converted, 1);
  assert.equal(stbClutch.conversion_and_saves.match_points.opportunities, 1);

  // 3) Incomplete match with 1 finished lost Tiebreak + 1 unfinished Tiebreak
  const incTbHistory = [];
  for (let g = 0; g < 6; g += 1) {
    for (let p = 0; p < 4; p += 1) incTbHistory.push(O.ME_WINNER);
    for (let p = 0; p < 4; p += 1) incTbHistory.push(O.OPP_WINNER);
  }
  for (let p = 0; p < 7; p += 1) incTbHistory.push(O.OPP_WINNER); // Set 1 TB lost 0-7 (6-7)
  for (let g = 0; g < 6; g += 1) {
    for (let p = 0; p < 4; p += 1) incTbHistory.push(O.ME_WINNER);
    for (let p = 0; p < 4; p += 1) incTbHistory.push(O.OPP_WINNER);
  }
  incTbHistory.push(O.ME_WINNER, O.OPP_WINNER, O.ME_WINNER); // Set 2 TB unfinished at 2-1
  const incTbDetailed = replayHistory(incTbHistory, scoring.MatchFormat.BEST_OF_3, scoring.DeuceRule.GOLDEN_POINT);
  const incTbClutch = analytics.computeMatchAnalytics(incTbDetailed, {
    format: scoring.MatchFormat.BEST_OF_3,
    deuce_rule: scoring.DeuceRule.GOLDEN_POINT
  }).clutch;
  assert.equal(incTbDetailed.status, scoring.MatchStatus.INCOMPLETE);
  assert.equal(incTbClutch.tiebreaks.tiebreak.played, 2);
  assert.equal(incTbClutch.tiebreaks.tiebreak.finished, 1);
  assert.equal(incTbClutch.tiebreaks.tiebreak.won, 0);
  assert.equal(incTbClutch.tiebreaks.tiebreak.lost, 1);
  assert.equal(incTbClutch.tiebreaks.combined.win_pct, 0);

  // 4) Single-point match (zero clutch points)
  const onePtClutch = analytics.computeMatchAnalytics(replayHistory([O.ME_WINNER])).clutch;
  assert.equal(onePtClutch.total_clutch_points, 0);
  assert.equal(onePtClutch.total_neutral_points, 1);
  assert.equal(onePtClutch.clutch_win_pct, null);
  assert.equal(onePtClutch.golden_point.win_pct, null);
  assert.equal(onePtClutch.conversion_and_saves.game_points.conversion_pct, null);
  assert.equal(onePtClutch.tiebreaks.combined.has_any, false);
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

test('computeMatchDuration and computeMatchAnalytics expose deterministic duration_seconds', () => {
  assert.equal(analytics.computeMatchDuration({ start_timestamp: 1700000000, end_timestamp: 1700003600 }), 3600);
  assert.equal(analytics.computeMatchDuration({ start_timestamp: 1700000000, end_timestamp: 1700000045 }), 45);
  assert.equal(analytics.computeMatchDuration({ start_timestamp: 0, end_timestamp: 1700003600 }), null);
  assert.equal(analytics.computeMatchDuration({ start_timestamp: 1700003600, end_timestamp: 1700003600 }), null);
  assert.equal(analytics.computeMatchDuration({ start_timestamp: 1700003600, end_timestamp: 1700003000 }), null);
  assert.equal(analytics.computeMatchDuration({ start_timestamp: -10, end_timestamp: 100 }), null);
  assert.equal(analytics.computeMatchDuration(null), null);
  assert.equal(analytics.computeMatchDuration(undefined), null);
  assert.equal(analytics.computeMatchDuration({}), null);

  const detailed = replayHistory([O.ME_WINNER, O.PARTNER_WINNER], scoring.MatchFormat.BEST_OF_3, scoring.DeuceRule.GOLDEN_POINT);

  const withValidTs = analytics.computeMatchAnalytics(detailed, {
    format: scoring.MatchFormat.BEST_OF_3,
    deuce_rule: scoring.DeuceRule.GOLDEN_POINT,
    start_timestamp: 1700000000,
    end_timestamp: 1700002700
  });
  assert.equal(withValidTs.duration_seconds, 2700);

  const withInvalidTs = analytics.computeMatchAnalytics(detailed, {
    format: scoring.MatchFormat.BEST_OF_3,
    deuce_rule: scoring.DeuceRule.GOLDEN_POINT,
    start_timestamp: 1700002700,
    end_timestamp: 1700002700
  });
  assert.strictEqual(withInvalidTs.duration_seconds, null);

  const withoutRecord = analytics.computeMatchAnalytics(detailed);
  assert.strictEqual(withoutRecord.duration_seconds, null);
});

test('computeMatchAnalytics and computeClutchPerformance without matchRecord honor detailed.format and detailed.deuce_rule and match win_probability', () => {
  const winProbability = require('../src/pkjs/win_probability');

  // 1) ADVANTAGE match reaching 40-40 with no Ad-In/Ad-Out points played yet
  const advTo4040 = [
    O.ME_WINNER, O.ME_WINNER, O.ME_WINNER,
    O.OPP_WINNER, O.OPP_WINNER, O.OPP_WINNER
  ];
  const advDetailed = replayHistory(advTo4040, scoring.MatchFormat.BEST_OF_3, scoring.DeuceRule.ADVANTAGE);
  const advClutch = analytics.computeClutchPerformance(advDetailed);
  const advAnalytics = analytics.computeMatchAnalytics(advDetailed);
  const advWp = winProbability.computeWinProbabilityAnalysis(advDetailed);

  assert.equal(advClutch.deuce_rule, scoring.DeuceRule.ADVANTAGE);
  assert.equal(advAnalytics.clutch.deuce_rule, scoring.DeuceRule.ADVANTAGE);
  assert.equal(advClutch.golden_point.total, 0);
  assert.deepEqual(advAnalytics.timeline.win_probability, advWp.win_probability);
  assert.deepEqual(advAnalytics.clutch_impact, advWp.clutch_impact);

  // 2) SUPER_TIEBREAK match before Set 3 (1-1 in sets, 0 points played in Super-Tiebreak yet)
  const stbBeforeSet3 = new Array(24).fill(O.ME_WINNER).concat(new Array(24).fill(O.OPP_WINNER));
  const stbDetailed = replayHistory(stbBeforeSet3, scoring.MatchFormat.SUPER_TIEBREAK, scoring.DeuceRule.GOLDEN_POINT);
  const stbClutch = analytics.computeClutchPerformance(stbDetailed);
  const stbAnalytics = analytics.computeMatchAnalytics(stbDetailed);
  const stbWp = winProbability.computeWinProbabilityAnalysis(stbDetailed);

  assert.equal(stbClutch.format, scoring.MatchFormat.SUPER_TIEBREAK);
  assert.equal(stbAnalytics.clutch.format, scoring.MatchFormat.SUPER_TIEBREAK);
  assert.deepEqual(stbAnalytics.timeline.win_probability, stbWp.win_probability);
  assert.deepEqual(stbAnalytics.clutch_impact, stbWp.clutch_impact);

  // 3) Explicit matchRecord overrides detailed fields when provided
  const overridden = analytics.computeClutchPerformance(advDetailed, {
    format: scoring.MatchFormat.OPEN_ENDED,
    deuce_rule: scoring.DeuceRule.GOLDEN_POINT
  });
  assert.equal(overridden.format, scoring.MatchFormat.OPEN_ENDED);
  assert.equal(overridden.deuce_rule, scoring.DeuceRule.GOLDEN_POINT);
});
