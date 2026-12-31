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
