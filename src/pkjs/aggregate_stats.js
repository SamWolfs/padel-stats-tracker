/*
 * Pure Aggregate Stats calculator across Match Records (ES2015 CommonJS).
 *
 * Domain rules (GLOSSARY.md):
 * - Win rate is computed strictly across Completed matches (Incomplete and
 *   Open-Ended matches are excluded from W/L record).
 * - Average Winners, Unforced Errors, and Net Differential are computed across
 *   all saved Match Records (all Match Statuses included).
 * - Filterable by Partner name (empty string = All Partners).
 */
var scoring = require('./scoring');
var analytics = require('./analytics');

function collectPartners(records) {
  var seen = {};
  var partners = [];
  var i;
  for (i = 0; i < records.length; i += 1) {
    var raw = records[i] && typeof records[i].partner === 'string' ? records[i].partner.trim() : '';
    if (raw && !Object.prototype.hasOwnProperty.call(seen, raw)) {
      seen[raw] = true;
      partners.push(raw);
    }
  }
  partners.sort(function (a, b) {
    var la = a.toLowerCase();
    var lb = b.toLowerCase();
    if (la < lb) return -1;
    if (la > lb) return 1;
    return a < b ? -1 : (a > b ? 1 : 0);
  });
  return partners;
}

function compareMatchesOldestFirst(a, b) {
  var ta = (a.end_timestamp || a.start_timestamp || 0);
  var tb = (b.end_timestamp || b.start_timestamp || 0);
  if (ta !== tb) {
    return ta - tb;
  }
  var sa = a.start_timestamp || 0;
  var sb = b.start_timestamp || 0;
  if (sa !== sb) {
    return sa - sb;
  }
  return (a.match_id || 0) - (b.match_id || 0);
}

function round1(val) {
  var rounded = Math.round(val * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

function roundPct(numerator, denominator) {
  if (denominator <= 0) {
    return 0;
  }
  return Math.round((numerator / denominator) * 1000) / 10;
}

function roundPctOrNull(numerator, denominator) {
  if (denominator <= 0) {
    return null;
  }
  return Math.round((numerator / denominator) * 1000) / 10;
}

function comparePartnerChemistryRows(a, b) {
  if (b.matches !== a.matches) {
    return b.matches - a.matches;
  }
  var la = a.partner.toLowerCase();
  var lb = b.partner.toLowerCase();
  if (la < lb) return -1;
  if (la > lb) return 1;
  return a.partner < b.partner ? -1 : (a.partner > b.partner ? 1 : 0);
}

function computeAggregateStats(records, options) {
  var list = Array.isArray(records) ? records : [];
  var opts = options && typeof options === 'object' ? options : {};
  var selectedPartner = typeof opts.partner === 'string' ? opts.partner.trim() : '';
  var partners = collectPartners(list);

  var filtered = [];
  var i;
  for (i = 0; i < list.length; i += 1) {
    var candidate = list[i];
    if (!candidate) {
      continue;
    }
    var candidatePartner = typeof candidate.partner === 'string' ? candidate.partner.trim() : '';
    if (selectedPartner && candidatePartner !== selectedPartner) {
      continue;
    }
    filtered.push(candidate);
  }
  filtered.sort(compareMatchesOldestFirst);

  var totalMatches = 0;
  var completedMatches = 0;
  var incompleteMatches = 0;
  var openEndedMatches = 0;
  var wins = 0;
  var losses = 0;

  var meWinners = 0;
  var meUe = 0;
  var partnerWinners = 0;
  var partnerUe = 0;
  var oppWinners = 0;
  var oppUe = 0;
  var totalPoints = 0;

  var efficiencyProfile = [];
  var formTrend = [];

  var gpWon = 0;
  var gpLost = 0;
  var gpTotal = 0;
  var tbPlayed = 0;
  var tbFinished = 0;
  var tbWon = 0;
  var tbLost = 0;
  var bbWon = 0;
  var bbEligible = 0;
  var partnerBuckets = {};
  var partnerKeys = [];

  var O = scoring.PointOutcome;
  for (i = 0; i < filtered.length; i += 1) {
    var rec = filtered[i];
    var recPartner = typeof rec.partner === 'string' ? rec.partner.trim() : '';
    var detailed = scoring.replayRecordDetailed(rec);
    var state = detailed.state;
    var profile = analytics.computeMatchProfile(detailed);
    var clutch = analytics.computeClutchPerformance(detailed, rec);
    totalMatches += 1;

    gpWon += clutch.golden_point.won;
    gpLost += clutch.golden_point.lost;
    gpTotal += clutch.golden_point.total;
    tbPlayed += clutch.tiebreaks.combined.played;
    tbFinished += clutch.tiebreaks.combined.finished;
    tbWon += clutch.tiebreaks.combined.won;
    tbLost += clutch.tiebreaks.combined.lost;
    bbWon += profile.mental_reset.team.bounce_back_won;
    bbEligible += profile.mental_reset.team.eligible_points;

    var resultLabel = null;
    var ourTeamWon = null;
    if (rec.status === scoring.MatchStatus.COMPLETED) {
      completedMatches += 1;
      if (state.our_team_won) {
        wins += 1;
        resultLabel = 'win';
        ourTeamWon = true;
      } else {
        losses += 1;
        resultLabel = 'loss';
        ourTeamWon = false;
      }
    } else if (rec.status === scoring.MatchStatus.INCOMPLETE) {
      incompleteMatches += 1;
    } else {
      openEndedMatches += 1;
    }

    var mMeW = state.stats[O.ME_WINNER];
    var mMeUe = state.stats[O.ME_UE];
    var mPartnerW = state.stats[O.PARTNER_WINNER];
    var mPartnerUe = state.stats[O.PARTNER_UE];
    var mOppW = state.stats[O.OPP_WINNER];
    var mOppUe = state.stats[O.OPP_UE];

    meWinners += mMeW;
    meUe += mMeUe;
    partnerWinners += mPartnerW;
    partnerUe += mPartnerUe;
    oppWinners += mOppW;
    oppUe += mOppUe;
    totalPoints += rec.history_len;

    var mTeamW = mMeW + mPartnerW;
    var mTeamUe = mMeUe + mPartnerUe;
    var mTeamNet = mTeamW - mTeamUe;
    var mPoints = mMeW + mPartnerW + mOppUe + mMeUe + mPartnerUe + mOppW;
    var mWinnerPct = roundPct(mTeamW, mPoints);
    var mUnforcedErrorPct = roundPct(mTeamUe, mPoints);
    var mTimestamp = rec.end_timestamp || rec.start_timestamp || 0;

    efficiencyProfile.push({
      match_id: rec.match_id,
      timestamp: mTimestamp,
      status: rec.status,
      result: resultLabel,
      our_team_won: ourTeamWon,
      partner: recPartner,
      winner_pct: mWinnerPct,
      unforced_error_pct: mUnforcedErrorPct
    });

    formTrend.push({
      match_id: rec.match_id,
      timestamp: mTimestamp,
      status: rec.status,
      result: resultLabel,
      partner: recPartner,
      net_diff: mTeamNet,
      winner_pct: mWinnerPct,
      unforced_error_pct: mUnforcedErrorPct
    });

    if (!selectedPartner && recPartner) {
      if (!Object.prototype.hasOwnProperty.call(partnerBuckets, recPartner)) {
        partnerBuckets[recPartner] = {
          partner: recPartner,
          matches: 0,
          completedMatches: 0,
          wins: 0,
          losses: 0,
          teamNetSum: 0,
          meNetSum: 0,
          gpWon: 0,
          gpLost: 0,
          gpTotal: 0,
          meDecisive: 0,
          partnerDecisive: 0,
          teamDecisive: 0
        };
        partnerKeys.push(recPartner);
      }
      var bucket = partnerBuckets[recPartner];
      bucket.matches += 1;
      if (rec.status === scoring.MatchStatus.COMPLETED) {
        bucket.completedMatches += 1;
        if (state.our_team_won) {
          bucket.wins += 1;
        } else {
          bucket.losses += 1;
        }
      }
      bucket.teamNetSum += mTeamNet;
      bucket.meNetSum += (mMeW - mMeUe);
      bucket.gpWon += clutch.golden_point.won;
      bucket.gpLost += clutch.golden_point.lost;
      bucket.gpTotal += clutch.golden_point.total;
      bucket.meDecisive += profile.workload.me_decisive;
      bucket.partnerDecisive += profile.workload.partner_decisive;
      bucket.teamDecisive += profile.workload.team_decisive;
    }
  }

  var partnerChemistry = [];
  for (i = 0; i < partnerKeys.length; i += 1) {
    var b = partnerBuckets[partnerKeys[i]];
    var bMeShare = b.teamDecisive > 0 ? roundPctOrNull(b.meDecisive, b.teamDecisive) : null;
    var bPartnerShare = b.teamDecisive > 0 ? round1(100 - bMeShare) : null;
    partnerChemistry.push({
      partner: b.partner,
      matches: b.matches,
      completed_matches: b.completedMatches,
      wins: b.wins,
      losses: b.losses,
      win_rate: b.completedMatches > 0 ? (b.wins / b.completedMatches) : null,
      win_rate_pct: roundPctOrNull(b.wins, b.completedMatches),
      avg_team_net_diff: b.teamNetSum / b.matches,
      avg_me_net_diff: b.meNetSum / b.matches,
      golden_point: {
        won: b.gpWon,
        lost: b.gpLost,
        total: b.gpTotal,
        win_pct: roundPctOrNull(b.gpWon, b.gpTotal)
      },
      workload: {
        me_decisive: b.meDecisive,
        partner_decisive: b.partnerDecisive,
        team_decisive: b.teamDecisive,
        me_share_pct: bMeShare,
        partner_share_pct: bPartnerShare
      }
    });
  }
  partnerChemistry.sort(comparePartnerChemistryRows);

  var teamWinners = meWinners + partnerWinners;
  var teamUe = meUe + partnerUe;
  var meNet = meWinners - meUe;
  var partnerNet = partnerWinners - partnerUe;
  var teamNet = teamWinners - teamUe;
  var oppNet = oppWinners - oppUe;

  var winRate = completedMatches > 0 ? (wins / completedMatches) : null;
  var winRatePct = completedMatches > 0 ? (Math.round((wins / completedMatches) * 1000) / 10) : null;
  var div = totalMatches > 0 ? totalMatches : 1;

  return {
    selected_partner: selectedPartner,
    partners: partners,
    total_matches: totalMatches,
    completed_matches: completedMatches,
    incomplete_matches: incompleteMatches,
    open_ended_matches: openEndedMatches,
    wins: wins,
    losses: losses,
    win_rate: winRate,
    win_rate_pct: winRatePct,
    totals: {
      me: { winners: meWinners, unforced_errors: meUe, net_diff: meNet },
      partner: { winners: partnerWinners, unforced_errors: partnerUe, net_diff: partnerNet },
      team: { winners: teamWinners, unforced_errors: teamUe, net_diff: teamNet },
      opponents: { winners: oppWinners, unforced_errors: oppUe, net_diff: oppNet },
      total_points: totalPoints
    },
    averages: {
      me: {
        winners: totalMatches > 0 ? (meWinners / div) : 0,
        unforced_errors: totalMatches > 0 ? (meUe / div) : 0,
        net_diff: totalMatches > 0 ? (meNet / div) : 0
      },
      partner: {
        winners: totalMatches > 0 ? (partnerWinners / div) : 0,
        unforced_errors: totalMatches > 0 ? (partnerUe / div) : 0,
        net_diff: totalMatches > 0 ? (partnerNet / div) : 0
      },
      team: {
        winners: totalMatches > 0 ? (teamWinners / div) : 0,
        unforced_errors: totalMatches > 0 ? (teamUe / div) : 0,
        net_diff: totalMatches > 0 ? (teamNet / div) : 0
      },
      opponents: {
        winners: totalMatches > 0 ? (oppWinners / div) : 0,
        unforced_errors: totalMatches > 0 ? (oppUe / div) : 0,
        net_diff: totalMatches > 0 ? (oppNet / div) : 0
      },
      points_per_match: totalMatches > 0 ? (totalPoints / div) : 0
    },
    efficiency_profile: efficiencyProfile,
    form_trend: formTrend,
    career_clutch: {
      golden_point: {
        won: gpWon,
        lost: gpLost,
        total: gpTotal,
        win_pct: roundPctOrNull(gpWon, gpTotal)
      },
      tiebreaks: {
        played: tbPlayed,
        finished: tbFinished,
        won: tbWon,
        lost: tbLost,
        win_pct: roundPctOrNull(tbWon, tbFinished)
      },
      bounce_back: {
        won: bbWon,
        eligible: bbEligible,
        pct: roundPctOrNull(bbWon, bbEligible)
      }
    },
    partner_chemistry: partnerChemistry
  };
}

module.exports = {
  collectPartners: collectPartners,
  computeAggregateStats: computeAggregateStats
};
