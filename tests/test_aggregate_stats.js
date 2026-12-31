'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const scoring = require('../src/pkjs/scoring');
const aggregateStats = require('../src/pkjs/aggregate_stats');

function makeRecord({ matchId, format, deuceRule, status, history, partner }) {
  return {
    match_id: matchId,
    start_timestamp: 1700000000 + matchId,
    end_timestamp: 1700001000 + matchId,
    format: format !== undefined ? format : scoring.MatchFormat.BEST_OF_3,
    deuce_rule: deuceRule !== undefined ? deuceRule : scoring.DeuceRule.GOLDEN_POINT,
    status: status,
    history_len: history.length,
    packed_history: scoring.packHistory(history),
    partner: partner || '',
    opponents: '',
    court: '',
    notes: ''
  };
}

function assertApprox(actual, expected, eps) {
  const tol = eps !== undefined ? eps : 1e-9;
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `Expected ${actual} to be within ${tol} of ${expected}`
  );
}

test('computeAggregateStats handles empty match list cleanly', () => {
  const res = aggregateStats.computeAggregateStats([]);
  assert.equal(res.total_matches, 0);
  assert.equal(res.completed_matches, 0);
  assert.equal(res.incomplete_matches, 0);
  assert.equal(res.open_ended_matches, 0);
  assert.equal(res.wins, 0);
  assert.equal(res.losses, 0);
  assert.equal(res.win_rate, null);
  assert.equal(res.win_rate_pct, null);
  assert.equal(res.averages.team.winners, 0);
  assert.equal(res.averages.team.unforced_errors, 0);
  assert.equal(res.averages.team.net_diff, 0);
  assert.equal(res.totals.opponents.net_diff, 0);
  assert.equal(res.averages.opponents.net_diff, 0);
  assert.deepEqual(res.partners, []);
  assert.equal(res.selected_partner, '');
  assert.deepEqual(res.efficiency_profile, []);
  assert.deepEqual(res.form_trend, []);
  assert.deepEqual(res.career_clutch, {
    golden_point: { won: 0, lost: 0, total: 0, win_pct: null },
    tiebreaks: { played: 0, finished: 0, won: 0, lost: 0, win_pct: null },
    bounce_back: { won: 0, eligible: 0, pct: null }
  });
  assert.deepEqual(res.partner_chemistry, []);
});

test('computeAggregateStats excludes Incomplete and Open-Ended from W/L while including all in averages and Partner filters', () => {
  const O = scoring.PointOutcome;

  // Match A: Completed WIN with Alex (6-0, 6-0: 24 Me W, 24 Partner W)
  const histA = [];
  for (let i = 0; i < 48; i += 1) histA.push(i % 2 === 0 ? O.ME_WINNER : O.PARTNER_WINNER);

  // Match B: Completed LOSS with Alex (0-6, 0-6: 24 Me UE, 24 Partner UE)
  const histB = [];
  for (let i = 0; i < 48; i += 1) histB.push(i % 2 === 0 ? O.ME_UE : O.PARTNER_UE);

  // Match C: Incomplete with Alex (3 Me W, 1 Partner W, 2 Opp W)
  const histC = [O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.PARTNER_WINNER, O.OPP_WINNER, O.OPP_WINNER];

  // Match D: Completed WIN with Sam (6-0, 6-0: 48 Me W)
  const histD = [];
  for (let i = 0; i < 48; i += 1) histD.push(O.ME_WINNER);

  // Match E: Open-Ended untagged (4 Me W, 2 Partner UE, 4 Opp UE)
  const histE = [
    O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.ME_WINNER,
    O.PARTNER_UE, O.PARTNER_UE,
    O.OPP_UE, O.OPP_UE, O.OPP_UE, O.OPP_UE
  ];

  const records = [
    makeRecord({ matchId: 1, status: scoring.MatchStatus.COMPLETED, history: histA, partner: 'Alex' }),
    makeRecord({ matchId: 2, status: scoring.MatchStatus.COMPLETED, history: histB, partner: 'Alex' }),
    makeRecord({ matchId: 3, status: scoring.MatchStatus.INCOMPLETE, history: histC, partner: 'Alex' }),
    makeRecord({ matchId: 4, status: scoring.MatchStatus.COMPLETED, history: histD, partner: 'Sam' }),
    makeRecord({
      matchId: 5,
      format: scoring.MatchFormat.OPEN_ENDED,
      status: scoring.MatchStatus.OPEN_ENDED,
      history: histE,
      partner: ''
    })
  ];

  // All Partners
  const all = aggregateStats.computeAggregateStats(records);
  assert.equal(all.total_matches, 5);
  assert.equal(all.completed_matches, 3);
  assert.equal(all.incomplete_matches, 1);
  assert.equal(all.open_ended_matches, 1);
  assert.equal(all.wins, 2);
  assert.equal(all.losses, 1);
  assertApprox(all.win_rate, 2 / 3);
  assert.equal(all.win_rate_pct, 66.7);
  assert.deepEqual(all.partners, ['Alex', 'Sam']);
  assert.equal(all.selected_partner, '');

  assertApprox(all.averages.me.winners, 15.8);
  assertApprox(all.averages.me.unforced_errors, 4.8);
  assertApprox(all.averages.me.net_diff, 11.0);
  assertApprox(all.averages.partner.winners, 5.0);
  assertApprox(all.averages.partner.unforced_errors, 5.2);
  assertApprox(all.averages.partner.net_diff, -0.2);
  assertApprox(all.averages.team.winners, 20.8);
  assertApprox(all.averages.team.unforced_errors, 10.0);
  assertApprox(all.averages.team.net_diff, 10.8);
  assertApprox(all.averages.opponents.winners, 0.4);
  assertApprox(all.averages.opponents.unforced_errors, 0.8);
  assert.equal(all.totals.opponents.net_diff, -2);
  assertApprox(all.averages.opponents.net_diff, -0.4);

  // Filter by Partner "Alex"
  const alex = aggregateStats.computeAggregateStats(records, { partner: 'Alex' });
  assert.equal(alex.selected_partner, 'Alex');
  assert.deepEqual(alex.partners, ['Alex', 'Sam']);
  assert.equal(alex.total_matches, 3);
  assert.equal(alex.completed_matches, 2);
  assert.equal(alex.incomplete_matches, 1);
  assert.equal(alex.open_ended_matches, 0);
  assert.equal(alex.wins, 1);
  assert.equal(alex.losses, 1);
  assertApprox(alex.win_rate, 0.5);
  assert.equal(alex.win_rate_pct, 50);
  assertApprox(alex.averages.me.winners, 9.0);
  assertApprox(alex.averages.me.unforced_errors, 8.0);
  assertApprox(alex.averages.me.net_diff, 1.0);
  assertApprox(alex.averages.team.winners, 52 / 3);
  assertApprox(alex.averages.team.unforced_errors, 16.0);
  assertApprox(alex.averages.team.net_diff, 4 / 3);
  assert.equal(alex.totals.opponents.net_diff, 2);
  assertApprox(alex.averages.opponents.net_diff, 2 / 3);

  // Filter by Partner "Sam"
  const sam = aggregateStats.computeAggregateStats(records, { partner: 'Sam' });
  assert.equal(sam.total_matches, 1);
  assert.equal(sam.completed_matches, 1);
  assert.equal(sam.wins, 1);
  assert.equal(sam.losses, 0);
  assert.equal(sam.win_rate, 1);
  assert.equal(sam.win_rate_pct, 100);
  assert.equal(sam.averages.me.winners, 48);
  assert.equal(sam.averages.team.net_diff, 48);
  assert.equal(sam.totals.opponents.net_diff, 0);
  assert.equal(sam.averages.opponents.net_diff, 0);
});

test('computeAggregateStats returns null win rate when only Incomplete and Open-Ended matches exist', () => {
  const O = scoring.PointOutcome;
  const records = [
    makeRecord({
      matchId: 10,
      status: scoring.MatchStatus.INCOMPLETE,
      history: [O.ME_WINNER, O.ME_WINNER, O.ME_UE],
      partner: 'Elena'
    }),
    makeRecord({
      matchId: 11,
      format: scoring.MatchFormat.OPEN_ENDED,
      status: scoring.MatchStatus.OPEN_ENDED,
      history: [O.PARTNER_WINNER, O.PARTNER_WINNER, O.PARTNER_WINNER, O.PARTNER_UE],
      partner: 'Elena'
    })
  ];

  const res = aggregateStats.computeAggregateStats(records);
  assert.equal(res.total_matches, 2);
  assert.equal(res.completed_matches, 0);
  assert.equal(res.incomplete_matches, 1);
  assert.equal(res.open_ended_matches, 1);
  assert.equal(res.wins, 0);
  assert.equal(res.losses, 0);
  assert.equal(res.win_rate, null);
  assert.equal(res.win_rate_pct, null);
  // Averages still computed across both saved matches
  assertApprox(res.averages.me.winners, 1.0);
  assertApprox(res.averages.me.unforced_errors, 0.5);
  assertApprox(res.averages.partner.winners, 1.5);
  assertApprox(res.averages.partner.unforced_errors, 0.5);
  assertApprox(res.averages.team.winners, 2.5);
  assertApprox(res.averages.team.unforced_errors, 1.0);
  assertApprox(res.averages.team.net_diff, 1.5);
});

test('computeAggregateStats builds Efficiency Profile Quadrant and oldest-to-newest Form Trend respecting Partner filter and identical timestamps', () => {
  const O = scoring.PointOutcome;

  // Match 201 (oldest, ts=1700001000): Completed WIN with Alex
  // 48 pts: 24 Me W, 12 Partner W, 12 Opp UE -> Team W = 36 (75.0%), Team UE = 0 (0.0%), Team Net = +36
  const histWin = [];
  for (let i = 0; i < 24; i += 1) histWin.push(O.ME_WINNER);
  for (let i = 0; i < 12; i += 1) histWin.push(O.PARTNER_WINNER);
  for (let i = 0; i < 12; i += 1) histWin.push(O.OPP_UE);

  // Match 202 (ts=1700002000): Completed LOSS with Alex
  // 48 pts: 24 Me UE, 12 Partner UE, 12 Opp W -> Team W = 0 (0.0%), Team UE = 36 (75.0%), Team Net = -36
  const histLoss = [];
  for (let i = 0; i < 24; i += 1) histLoss.push(O.ME_UE);
  for (let i = 0; i < 12; i += 1) histLoss.push(O.PARTNER_UE);
  for (let i = 0; i < 12; i += 1) histLoss.push(O.OPP_WINNER);

  // Match 203 (identical ts=1700002000, higher match_id): Incomplete with Sam
  // 10 pts: 3 Me W, 1 Partner W, 2 Me UE, 1 Partner UE, 3 Opp W -> Team W = 4 (40.0%), Team UE = 3 (30.0%), Team Net = +1
  const histInc = [
    O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.PARTNER_WINNER,
    O.ME_UE, O.ME_UE, O.PARTNER_UE,
    O.OPP_WINNER, O.OPP_WINNER, O.OPP_WINNER
  ];

  // Match 204 (newest, ts=1700003000): Open-Ended with Alex
  // 8 pts: 2 Me W, 2 Partner UE, 2 Opp UE, 2 Opp W -> Team W = 2 (25.0%), Team UE = 2 (25.0%), Team Net = 0
  const histOpen = [
    O.ME_WINNER, O.ME_WINNER,
    O.PARTNER_UE, O.PARTNER_UE,
    O.OPP_UE, O.OPP_UE,
    O.OPP_WINNER, O.OPP_WINNER
  ];

  // Supply in newest-first order (like match_store.listMatches()) to confirm sorting does not mutate input
  const recordsNewestFirst = [
    {
      ...makeRecord({ matchId: 204, format: scoring.MatchFormat.OPEN_ENDED, status: scoring.MatchStatus.OPEN_ENDED, history: histOpen, partner: 'Alex' }),
      start_timestamp: 1700002500,
      end_timestamp: 1700003000
    },
    {
      ...makeRecord({ matchId: 203, status: scoring.MatchStatus.INCOMPLETE, history: histInc, partner: 'Sam' }),
      start_timestamp: 1700001500,
      end_timestamp: 1700002000
    },
    {
      ...makeRecord({ matchId: 202, status: scoring.MatchStatus.COMPLETED, history: histLoss, partner: 'Alex' }),
      start_timestamp: 1700001500,
      end_timestamp: 1700002000
    },
    {
      ...makeRecord({ matchId: 201, status: scoring.MatchStatus.COMPLETED, history: histWin, partner: 'Alex' }),
      start_timestamp: 1700000500,
      end_timestamp: 1700001000
    }
  ];

  const inputOrderBefore = recordsNewestFirst.map((r) => r.match_id);
  const all = aggregateStats.computeAggregateStats(recordsNewestFirst);
  assert.deepEqual(recordsNewestFirst.map((r) => r.match_id), inputOrderBefore, 'must not mutate input records array');

  // Chronological oldest-to-newest: 201, 202, 203 (tie-broken by match_id asc), 204
  assert.deepEqual(all.efficiency_profile.map((p) => p.match_id), [201, 202, 203, 204]);
  assert.deepEqual(all.form_trend.map((p) => p.match_id), [201, 202, 203, 204]);

  assert.deepEqual(all.efficiency_profile[0], {
    match_id: 201,
    timestamp: 1700001000,
    status: scoring.MatchStatus.COMPLETED,
    result: 'win',
    our_team_won: true,
    partner: 'Alex',
    winner_pct: 75,
    unforced_error_pct: 0
  });
  assert.deepEqual(all.efficiency_profile[1], {
    match_id: 202,
    timestamp: 1700002000,
    status: scoring.MatchStatus.COMPLETED,
    result: 'loss',
    our_team_won: false,
    partner: 'Alex',
    winner_pct: 0,
    unforced_error_pct: 75
  });
  assert.deepEqual(all.efficiency_profile[2], {
    match_id: 203,
    timestamp: 1700002000,
    status: scoring.MatchStatus.INCOMPLETE,
    result: null,
    our_team_won: null,
    partner: 'Sam',
    winner_pct: 40,
    unforced_error_pct: 30
  });
  assert.deepEqual(all.efficiency_profile[3], {
    match_id: 204,
    timestamp: 1700003000,
    status: scoring.MatchStatus.OPEN_ENDED,
    result: null,
    our_team_won: null,
    partner: 'Alex',
    winner_pct: 25,
    unforced_error_pct: 25
  });

  assert.deepEqual(all.form_trend, [
    {
      match_id: 201,
      timestamp: 1700001000,
      status: scoring.MatchStatus.COMPLETED,
      result: 'win',
      partner: 'Alex',
      net_diff: 36,
      winner_pct: 75,
      unforced_error_pct: 0
    },
    {
      match_id: 202,
      timestamp: 1700002000,
      status: scoring.MatchStatus.COMPLETED,
      result: 'loss',
      partner: 'Alex',
      net_diff: -36,
      winner_pct: 0,
      unforced_error_pct: 75
    },
    {
      match_id: 203,
      timestamp: 1700002000,
      status: scoring.MatchStatus.INCOMPLETE,
      result: null,
      partner: 'Sam',
      net_diff: 1,
      winner_pct: 40,
      unforced_error_pct: 30
    },
    {
      match_id: 204,
      timestamp: 1700003000,
      status: scoring.MatchStatus.OPEN_ENDED,
      result: null,
      partner: 'Alex',
      net_diff: 0,
      winner_pct: 25,
      unforced_error_pct: 25
    }
  ]);

  // Partner filter scopes both arrays to Alex (201, 202, 204)
  const alexOnly = aggregateStats.computeAggregateStats(recordsNewestFirst, { partner: 'Alex' });
  assert.deepEqual(alexOnly.efficiency_profile.map((p) => p.match_id), [201, 202, 204]);
  assert.deepEqual(alexOnly.form_trend.map((p) => p.match_id), [201, 202, 204]);

  // Single-match filter (Sam) produces 1-element arrays
  const samOnly = aggregateStats.computeAggregateStats(recordsNewestFirst, { partner: 'Sam' });
  assert.equal(samOnly.efficiency_profile.length, 1);
  assert.equal(samOnly.form_trend.length, 1);
  assert.equal(samOnly.form_trend[0].net_diff, 1);
});

function pushRepeated(arr, outcome, count) {
  for (let i = 0; i < count; i += 1) arr.push(outcome);
}

function pushGoldenPointGame(arr, finalOutcome) {
  const O = scoring.PointOutcome;
  arr.push(O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.OPP_WINNER, O.OPP_WINNER, O.OPP_WINNER, finalOutcome);
}

function pushAlternatingGamesToSixSix(arr, finalGameGoldenPointOutcome) {
  const O = scoring.PointOutcome;
  for (let g = 0; g < 5; g += 1) {
    pushRepeated(arr, O.ME_WINNER, 4);
    pushRepeated(arr, O.OPP_WINNER, 4);
  }
  pushRepeated(arr, O.ME_WINNER, 4); // 6-5
  if (finalGameGoldenPointOutcome !== undefined) {
    pushGoldenPointGame(arr, finalGameGoldenPointOutcome);
  } else {
    pushRepeated(arr, O.OPP_WINNER, 4); // 6-6
  }
}

test('computeAggregateStats computes Career Clutch (Golden Point %, finished Tiebreak/Super-Tiebreak W-L across all Match Statuses, pooled Bounce-Back Rate) and respects Partner filter', () => {
  const O = scoring.PointOutcome;

  // Match 301: Completed SUPER_TIEBREAK (Alex)
  // Set 1 (6-0): 1 Golden Point won + 5 love games
  // Set 2 (0-6): Game 1 has 2 eligible Team UEs (1 bounced back, 1 did not) + 5 love games lost
  // Set 3 (Super-Tiebreak 10-0): finished STB WON
  const hist301 = [];
  pushGoldenPointGame(hist301, O.ME_WINNER);
  pushRepeated(hist301, O.ME_WINNER, 20);
  hist301.push(O.ME_UE, O.ME_WINNER, O.PARTNER_UE, O.OPP_WINNER, O.OPP_WINNER);
  pushRepeated(hist301, O.OPP_WINNER, 20);
  pushRepeated(hist301, O.ME_WINNER, 10);

  // Match 302: Incomplete BEST_OF_3 (Alex)
  // Set 1 (6-7): finished Tiebreak LOST (0-7)
  // Set 2 (6-6, TB 3-2 unfinished): Game 12 is Golden Point LOST, unfinished TB must be ignored for W-L
  const hist302 = [];
  pushAlternatingGamesToSixSix(hist302);
  pushRepeated(hist302, O.OPP_WINNER, 7);
  pushAlternatingGamesToSixSix(hist302, O.OPP_WINNER);
  hist302.push(O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.OPP_WINNER, O.OPP_WINNER);

  // Match 303: Open-Ended (Sam)
  // Set 1 (7-6): 1 Golden Point won (6-5 -> wait: to reach 6-6 with GP won, play 5-6 then GP won = 6-6) + finished Tiebreak WON (7-0)
  // Set 2: 3 eligible Team UEs all bounced back + 1 trailing UE at end of set (not eligible) -> 3/3 (100%)
  const hist303 = [];
  for (let g = 0; g < 5; g += 1) {
    pushRepeated(hist303, O.ME_WINNER, 4);
    pushRepeated(hist303, O.OPP_WINNER, 4);
  }
  pushRepeated(hist303, O.OPP_WINNER, 4); // 5-6
  pushGoldenPointGame(hist303, O.PARTNER_WINNER); // 6-6 via GP won
  pushRepeated(hist303, O.ME_WINNER, 7); // finished TB WON
  // Set 2: 3 eligible Team UEs all bounced back (no Golden Point) + 1 trailing UE at end of set (not eligible) -> 3/3 (100%)
  hist303.push(O.ME_UE, O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.ME_WINNER);
  hist303.push(O.ME_UE, O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.ME_WINNER);
  hist303.push(O.ME_UE, O.ME_WINNER, O.ME_UE);

  // Match 304: Incomplete ADVANTAGE (Sam) -> deuce must NOT count toward Golden Point
  const hist304 = [
    O.ME_WINNER, O.ME_WINNER, O.ME_WINNER,
    O.OPP_WINNER, O.OPP_WINNER, O.OPP_WINNER,
    O.ME_WINNER, O.ME_WINNER
  ];

  const records = [
    makeRecord({
      matchId: 301,
      format: scoring.MatchFormat.SUPER_TIEBREAK,
      deuceRule: scoring.DeuceRule.GOLDEN_POINT,
      status: scoring.MatchStatus.COMPLETED,
      history: hist301,
      partner: 'Alex'
    }),
    makeRecord({
      matchId: 302,
      format: scoring.MatchFormat.BEST_OF_3,
      deuceRule: scoring.DeuceRule.GOLDEN_POINT,
      status: scoring.MatchStatus.INCOMPLETE,
      history: hist302,
      partner: 'Alex'
    }),
    makeRecord({
      matchId: 303,
      format: scoring.MatchFormat.OPEN_ENDED,
      deuceRule: scoring.DeuceRule.GOLDEN_POINT,
      status: scoring.MatchStatus.OPEN_ENDED,
      history: hist303,
      partner: 'Sam'
    }),
    makeRecord({
      matchId: 304,
      format: scoring.MatchFormat.BEST_OF_3,
      deuceRule: scoring.DeuceRule.ADVANTAGE,
      status: scoring.MatchStatus.INCOMPLETE,
      history: hist304,
      partner: 'Sam'
    })
  ];

  // All Partners:
  // GP: 2 won / 3 total = 66.7%
  // Tiebreaks: 3 finished (2W-1L = 66.7%), 4 played (unfinished Set 2 TB in Match 302 ignored)
  // Bounce-Back (pooled!): (1 + 3) / (2 + 3) = 4 / 5 = 80.0% (NOT unweighted avg 75.0%)
  const all = aggregateStats.computeAggregateStats(records);
  assert.deepEqual(all.career_clutch, {
    golden_point: { won: 2, lost: 1, total: 3, win_pct: 66.7 },
    tiebreaks: { played: 4, finished: 3, won: 2, lost: 1, win_pct: 66.7 },
    bounce_back: { won: 4, eligible: 5, pct: 80 }
  });

  // Partner filter: Alex (Matches 301 + 302)
  const alex = aggregateStats.computeAggregateStats(records, { partner: 'Alex' });
  assert.deepEqual(alex.career_clutch, {
    golden_point: { won: 1, lost: 1, total: 2, win_pct: 50 },
    tiebreaks: { played: 3, finished: 2, won: 1, lost: 1, win_pct: 50 },
    bounce_back: { won: 1, eligible: 2, pct: 50 }
  });

  // Partner filter: Sam (Matches 303 + 304)
  const sam = aggregateStats.computeAggregateStats(records, { partner: 'Sam' });
  assert.deepEqual(sam.career_clutch, {
    golden_point: { won: 1, lost: 0, total: 1, win_pct: 100 },
    tiebreaks: { played: 1, finished: 1, won: 1, lost: 0, win_pct: 100 },
    bounce_back: { won: 3, eligible: 3, pct: 100 }
  });

  // Zero-denominator match (unfinished TB only, 0 GP, 0 eligible bounce-back) -> null rates
  const unfinishedTbOnly = [];
  pushAlternatingGamesToSixSix(unfinishedTbOnly);
  unfinishedTbOnly.push(O.ME_WINNER, O.OPP_WINNER);
  const zeroDenom = aggregateStats.computeAggregateStats([
    makeRecord({
      matchId: 305,
      status: scoring.MatchStatus.INCOMPLETE,
      history: unfinishedTbOnly,
      partner: 'Alex'
    })
  ]);
  assert.deepEqual(zeroDenom.career_clutch, {
    golden_point: { won: 0, lost: 0, total: 0, win_pct: null },
    tiebreaks: { played: 1, finished: 0, won: 0, lost: 0, win_pct: null },
    bounce_back: { won: 0, eligible: 0, pct: null }
  });
});

test('computeAggregateStats builds Partner Chemistry sorted by matches desc then alphabetically, using Completed-only W-L and all matches for averages/GP/workload, and omits when filtered or untagged', () => {
  const O = scoring.PointOutcome;

  // Sam: 3 matches (1 Completed W, 1 Completed L, 1 Incomplete)
  const hist401 = [];
  pushGoldenPointGame(hist401, O.PARTNER_WINNER);
  pushRepeated(hist401, O.ME_WINNER, 44);

  const hist402 = [];
  pushGoldenPointGame(hist402, O.PARTNER_UE);
  pushRepeated(hist402, O.PARTNER_UE, 44);

  const hist403 = [O.ME_WINNER, O.ME_WINNER, O.PARTNER_WINNER, O.PARTNER_UE];

  // Alex: 2 matches (1 Completed W, 1 Open-Ended)
  const hist404 = [];
  pushRepeated(hist404, O.ME_WINNER, 48);

  const hist405 = [];
  pushGoldenPointGame(hist405, O.ME_WINNER);
  pushRepeated(hist405, O.PARTNER_WINNER, 8);

  // Maya: 2 matches (0 Completed: 1 Incomplete, 1 Open-Ended)
  const hist406 = [O.PARTNER_WINNER, O.PARTNER_WINNER, O.ME_UE];
  const hist407 = [O.PARTNER_WINNER, O.ME_WINNER];

  // Zoe: 1 match (0 Our Team decisive points)
  const hist408 = [O.OPP_UE, O.OPP_WINNER];

  // Untagged: 1 Completed W (must not appear in Partner Chemistry)
  const hist409 = [];
  pushRepeated(hist409, O.ME_WINNER, 48);

  const records = [
    makeRecord({ matchId: 401, status: scoring.MatchStatus.COMPLETED, history: hist401, partner: 'Sam' }),
    makeRecord({ matchId: 402, status: scoring.MatchStatus.COMPLETED, history: hist402, partner: 'Sam' }),
    makeRecord({ matchId: 403, status: scoring.MatchStatus.INCOMPLETE, history: hist403, partner: 'Sam' }),
    makeRecord({ matchId: 404, status: scoring.MatchStatus.COMPLETED, history: hist404, partner: 'Alex' }),
    makeRecord({ matchId: 405, format: scoring.MatchFormat.OPEN_ENDED, status: scoring.MatchStatus.OPEN_ENDED, history: hist405, partner: 'Alex' }),
    makeRecord({ matchId: 406, status: scoring.MatchStatus.INCOMPLETE, history: hist406, partner: 'Maya' }),
    makeRecord({ matchId: 407, format: scoring.MatchFormat.OPEN_ENDED, status: scoring.MatchStatus.OPEN_ENDED, history: hist407, partner: 'Maya' }),
    makeRecord({ matchId: 408, status: scoring.MatchStatus.INCOMPLETE, history: hist408, partner: 'Zoe' }),
    makeRecord({ matchId: 409, status: scoring.MatchStatus.COMPLETED, history: hist409, partner: '' })
  ];

  // All Partners: sorted by matches desc (Sam=3, Alex=2, Maya=2, Zoe=1), then alphabetically (Alex before Maya)
  const all = aggregateStats.computeAggregateStats(records);
  assert.deepEqual(all.partner_chemistry.map((r) => r.partner), ['Sam', 'Alex', 'Maya', 'Zoe']);

  const [samRow, alexRow, mayaRow, zoeRow] = all.partner_chemistry;
  assert.equal(samRow.matches, 3);
  assert.equal(samRow.completed_matches, 2);
  assert.equal(samRow.wins, 1);
  assert.equal(samRow.losses, 1);
  assertApprox(samRow.win_rate, 0.5);
  assert.equal(samRow.win_rate_pct, 50);
  assertApprox(samRow.avg_team_net_diff, 8 / 3);
  assertApprox(samRow.avg_me_net_diff, 52 / 3);
  assert.deepEqual(samRow.golden_point, { won: 1, lost: 1, total: 2, win_pct: 50 });
  assert.deepEqual(samRow.workload, {
    me_decisive: 52,
    partner_decisive: 48,
    team_decisive: 100,
    me_share_pct: 52,
    partner_share_pct: 48
  });

  assert.equal(alexRow.matches, 2);
  assert.equal(alexRow.completed_matches, 1);
  assert.equal(alexRow.wins, 1);
  assert.equal(alexRow.losses, 0);
  assert.equal(alexRow.win_rate, 1);
  assert.equal(alexRow.win_rate_pct, 100);
  assertApprox(alexRow.avg_team_net_diff, 30);
  assertApprox(alexRow.avg_me_net_diff, 26);
  assert.deepEqual(alexRow.golden_point, { won: 1, lost: 0, total: 1, win_pct: 100 });
  assert.deepEqual(alexRow.workload, {
    me_decisive: 52,
    partner_decisive: 8,
    team_decisive: 60,
    me_share_pct: 86.7,
    partner_share_pct: 13.3
  });

  assert.equal(mayaRow.matches, 2);
  assert.equal(mayaRow.completed_matches, 0);
  assert.equal(mayaRow.wins, 0);
  assert.equal(mayaRow.losses, 0);
  assert.equal(mayaRow.win_rate, null);
  assert.equal(mayaRow.win_rate_pct, null);
  assertApprox(mayaRow.avg_team_net_diff, 1.5);
  assertApprox(mayaRow.avg_me_net_diff, 0);
  assert.deepEqual(mayaRow.golden_point, { won: 0, lost: 0, total: 0, win_pct: null });
  assert.deepEqual(mayaRow.workload, {
    me_decisive: 2,
    partner_decisive: 3,
    team_decisive: 5,
    me_share_pct: 40,
    partner_share_pct: 60
  });

  assert.equal(zoeRow.matches, 1);
  assert.equal(zoeRow.completed_matches, 0);
  assert.equal(zoeRow.win_rate_pct, null);
  assert.deepEqual(zoeRow.golden_point, { won: 0, lost: 0, total: 0, win_pct: null });
  assert.deepEqual(zoeRow.workload, {
    me_decisive: 0,
    partner_decisive: 0,
    team_decisive: 0,
    me_share_pct: null,
    partner_share_pct: null
  });

  // Single-Partner filter omits partner_chemistry cleanly
  const samFiltered = aggregateStats.computeAggregateStats(records, { partner: 'Sam' });
  assert.deepEqual(samFiltered.partner_chemistry, []);

  // Untagged-only matches produce empty partner_chemistry
  const untaggedOnly = aggregateStats.computeAggregateStats([records[records.length - 1]]);
  assert.deepEqual(untaggedOnly.partner_chemistry, []);
});
