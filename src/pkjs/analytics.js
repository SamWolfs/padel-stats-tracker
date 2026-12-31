/*
 * Pure, stateless match analytics engine (ES5/ES2015 CommonJS).
 * Derives Match Timeline series (Net Differential, Momentum, and Set boundaries)
 * deterministically from replayed Match Record point history.
 */
var scoring = require('./scoring');

var PointOutcome = scoring.PointOutcome;
var MOMENTUM_ALPHA = 0.25;

function roundSymmetric2(val) {
  var rounded = Math.round(Math.abs(val) * 100) / 100;
  if (rounded === 0) {
    return 0;
  }
  return val < 0 ? -rounded : rounded;
}

function clamp(val, min, max) {
  if (val < min) return min;
  if (val > max) return max;
  return val;
}

function computeTimeline(detailed) {
  var meSeries = [];
  var partnerSeries = [];
  var teamSeries = [];
  var oppSeries = [];
  var momentumSeries = [];
  var setBoundaries = [];
  var setRanges = [];

  var meCum = 0;
  var partnerCum = 0;
  var oppCum = 0;
  var ema = 0;
  var totalPoints = 0;

  var sets = detailed && Array.isArray(detailed.sets) ? detailed.sets : [];
  var sIdx;
  var gIdx;
  var pIdx;

  for (sIdx = 0; sIdx < sets.length; sIdx += 1) {
    var setEntry = sets[sIdx];
    var setStart = totalPoints + 1;
    var setPointsCount = 0;
    var games = setEntry && Array.isArray(setEntry.games) ? setEntry.games : [];

    for (gIdx = 0; gIdx < games.length; gIdx += 1) {
      var gameEntry = games[gIdx];
      var points = gameEntry && Array.isArray(gameEntry.points) ? gameEntry.points : [];
      for (pIdx = 0; pIdx < points.length; pIdx += 1) {
        var pt = points[pIdx];
        var outcome = pt.outcome;

        if (outcome === PointOutcome.ME_WINNER) {
          meCum += 1;
        } else if (outcome === PointOutcome.ME_UE) {
          meCum -= 1;
        } else if (outcome === PointOutcome.PARTNER_WINNER) {
          partnerCum += 1;
        } else if (outcome === PointOutcome.PARTNER_UE) {
          partnerCum -= 1;
        } else if (outcome === PointOutcome.OPP_WINNER) {
          oppCum += 1;
        } else if (outcome === PointOutcome.OPP_UE) {
          oppCum -= 1;
        }

        var signal = pt.our_team_point ? 1 : -1;
        ema = MOMENTUM_ALPHA * signal + (1 - MOMENTUM_ALPHA) * ema;

        totalPoints += 1;
        setPointsCount += 1;
        meSeries.push(meCum);
        partnerSeries.push(partnerCum);
        teamSeries.push(meCum + partnerCum);
        oppSeries.push(oppCum);
        momentumSeries.push(clamp(roundSymmetric2(ema * 100), -100, 100));
      }
    }

    if (setPointsCount > 0) {
      if (setRanges.length > 0) {
        setBoundaries.push({
          set_number: setEntry.set_number,
          point_index: setStart - 1,
          is_super_tiebreak: Boolean(setEntry.is_super_tiebreak)
        });
      }
      setRanges.push({
        set_number: setEntry.set_number,
        start_point: setStart,
        end_point: totalPoints,
        my_games: setEntry.my_games,
        opp_games: setEntry.opp_games,
        is_tiebreak: Boolean(setEntry.is_tiebreak),
        is_super_tiebreak: Boolean(setEntry.is_super_tiebreak),
        is_complete: Boolean(setEntry.is_complete)
      });
    }
  }

  return {
    total_points: totalPoints,
    net_diff: {
      me: meSeries,
      partner: partnerSeries,
      team: teamSeries,
      opponents: oppSeries
    },
    momentum: momentumSeries,
    set_boundaries: setBoundaries,
    sets: setRanges
  };
}

function computeMatchAnalytics(detailed, matchRecord) {
  return {
    timeline: computeTimeline(detailed, matchRecord)
  };
}

module.exports = {
  MOMENTUM_ALPHA: MOMENTUM_ALPHA,
  computeTimeline: computeTimeline,
  computeMatchAnalytics: computeMatchAnalytics
};
