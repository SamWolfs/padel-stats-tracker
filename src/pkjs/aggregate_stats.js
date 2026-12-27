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

function replayRecordState(rec) {
  var unpacked = scoring.unpackHistory(rec.packed_history, rec.history_len);
  return scoring.replay({
    format: rec.format,
    deuce_rule: rec.deuce_rule,
    history: unpacked
  });
}

function computeAggregateStats(records, options) {
  var list = Array.isArray(records) ? records : [];
  var opts = options && typeof options === 'object' ? options : {};
  var selectedPartner = typeof opts.partner === 'string' ? opts.partner.trim() : '';
  var partners = collectPartners(list);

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

  var O = scoring.PointOutcome;
  var i;
  for (i = 0; i < list.length; i += 1) {
    var rec = list[i];
    if (!rec) {
      continue;
    }
    var recPartner = typeof rec.partner === 'string' ? rec.partner.trim() : '';
    if (selectedPartner && recPartner !== selectedPartner) {
      continue;
    }

    var state = replayRecordState(rec);
    totalMatches += 1;

    if (rec.status === scoring.MatchStatus.COMPLETED) {
      completedMatches += 1;
      if (state.our_team_won) {
        wins += 1;
      } else {
        losses += 1;
      }
    } else if (rec.status === scoring.MatchStatus.INCOMPLETE) {
      incompleteMatches += 1;
    } else {
      openEndedMatches += 1;
    }

    meWinners += state.stats[O.ME_WINNER];
    meUe += state.stats[O.ME_UE];
    partnerWinners += state.stats[O.PARTNER_WINNER];
    partnerUe += state.stats[O.PARTNER_UE];
    oppWinners += state.stats[O.OPP_WINNER];
    oppUe += state.stats[O.OPP_UE];
    totalPoints += rec.history_len;
  }

  var teamWinners = meWinners + partnerWinners;
  var teamUe = meUe + partnerUe;
  var meNet = meWinners - meUe;
  var partnerNet = partnerWinners - partnerUe;
  var teamNet = teamWinners - teamUe;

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
      opponents: { winners: oppWinners, unforced_errors: oppUe },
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
        unforced_errors: totalMatches > 0 ? (oppUe / div) : 0
      },
      points_per_match: totalMatches > 0 ? (totalPoints / div) : 0
    }
  };
}

module.exports = {
  collectPartners: collectPartners,
  computeAggregateStats: computeAggregateStats
};
