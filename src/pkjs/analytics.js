/*
 * Pure, stateless match analytics engine (ES5/ES2015 CommonJS).
 * Derives Match Timeline series (Net Differential, Momentum, and Set boundaries)
 * deterministically from replayed Match Record point history.
 */
var scoring = require('./scoring');
var winProbability = require('./win_probability');

var PointOutcome = scoring.PointOutcome;
var MatchFormat = scoring.MatchFormat;
var DeuceRule = scoring.DeuceRule;
var MatchStatus = scoring.MatchStatus;
var PointMilestone = scoring.PointMilestone;
var MOMENTUM_ALPHA = 0.25;

function roundSymmetric2(val) {
  var rounded = Math.round(Math.abs(val) * 100) / 100;
  if (rounded === 0) {
    return 0;
  }
  return val < 0 ? -rounded : rounded;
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

function computeMatchProfile(detailed) {
  var stats = detailed && detailed.state && Array.isArray(detailed.state.stats)
    ? detailed.state.stats
    : [0, 0, 0, 0, 0, 0];

  var meW = stats[PointOutcome.ME_WINNER] || 0;
  var partnerW = stats[PointOutcome.PARTNER_WINNER] || 0;
  var oppUe = stats[PointOutcome.OPP_UE] || 0;
  var meUe = stats[PointOutcome.ME_UE] || 0;
  var partnerUe = stats[PointOutcome.PARTNER_UE] || 0;
  var oppW = stats[PointOutcome.OPP_WINNER] || 0;

  var ourWinners = meW + partnerW;
  var ourUe = meUe + partnerUe;
  var totalPoints = ourWinners + oppUe + ourUe + oppW;
  var totalUe = ourUe + oppUe;
  var totalWinners = ourWinners + oppW;

  var pointEndingSplit = {
    total_points: totalPoints,
    our_winners: { count: ourWinners, pct: roundPct(ourWinners, totalPoints) },
    opponents_unforced_errors: { count: oppUe, pct: roundPct(oppUe, totalPoints) },
    our_unforced_errors: { count: ourUe, pct: roundPct(ourUe, totalPoints) },
    opponents_winners: { count: oppW, pct: roundPct(oppW, totalPoints) },
    total_unforced_errors: { count: totalUe, pct: roundPct(totalUe, totalPoints) },
    total_winners: { count: totalWinners, pct: roundPct(totalWinners, totalPoints) }
  };

  var meDecisive = meW + meUe;
  var partnerDecisive = partnerW + partnerUe;
  var teamDecisive = meDecisive + partnerDecisive;
  var meSharePct = teamDecisive > 0 ? roundPct(meDecisive, teamDecisive) : null;
  var partnerSharePct = teamDecisive > 0 ? round1(100 - meSharePct) : null;

  var workload = {
    me_decisive: meDecisive,
    partner_decisive: partnerDecisive,
    team_decisive: teamDecisive,
    me_share_pct: meSharePct,
    partner_share_pct: partnerSharePct,
    me: {
      winners: meW,
      unforced_errors: meUe,
      decisive_points: meDecisive,
      winner_pct: roundPct(meW, totalPoints),
      unforced_error_pct: roundPct(meUe, totalPoints)
    },
    partner: {
      winners: partnerW,
      unforced_errors: partnerUe,
      decisive_points: partnerDecisive,
      winner_pct: roundPct(partnerW, totalPoints),
      unforced_error_pct: roundPct(partnerUe, totalPoints)
    },
    team: {
      winners: ourWinners,
      unforced_errors: ourUe,
      decisive_points: teamDecisive,
      winner_pct: roundPct(ourWinners, totalPoints),
      unforced_error_pct: roundPct(ourUe, totalPoints)
    }
  };

  var sets = detailed && Array.isArray(detailed.sets) ? detailed.sets : [];
  var setFadeRows = [];
  var sIdx;

  for (sIdx = 0; sIdx < sets.length; sIdx += 1) {
    var setEntry = sets[sIdx];
    var setPts = setEntry && setEntry.total_points ? setEntry.total_points : 0;
    if (setPts <= 0) {
      continue;
    }
    var sStats = setEntry.stats || [0, 0, 0, 0, 0, 0];
    var sMeW = sStats[PointOutcome.ME_WINNER] || 0;
    var sPartnerW = sStats[PointOutcome.PARTNER_WINNER] || 0;
    var sMeUe = sStats[PointOutcome.ME_UE] || 0;
    var sPartnerUe = sStats[PointOutcome.PARTNER_UE] || 0;
    var sTeamW = sMeW + sPartnerW;
    var sTeamUe = sMeUe + sPartnerUe;

    setFadeRows.push({
      set_number: setEntry.set_number,
      total_points: setPts,
      is_tiebreak: Boolean(setEntry.is_tiebreak),
      is_super_tiebreak: Boolean(setEntry.is_super_tiebreak),
      is_complete: Boolean(setEntry.is_complete),
      team_winners: sTeamW,
      team_unforced_errors: sTeamUe,
      winner_pct: roundPct(sTeamW, setPts),
      unforced_error_pct: roundPct(sTeamUe, setPts),
      me_winner_pct: roundPct(sMeW, setPts),
      me_unforced_error_pct: roundPct(sMeUe, setPts),
      partner_winner_pct: roundPct(sPartnerW, setPts),
      partner_unforced_error_pct: roundPct(sPartnerUe, setPts)
    });
  }

  var fadeDelta = null;
  if (setFadeRows.length >= 2) {
    var firstSet = setFadeRows[0];
    var lastSet = setFadeRows[setFadeRows.length - 1];
    fadeDelta = {
      from_set: firstSet.set_number,
      to_set: lastSet.set_number,
      to_is_super_tiebreak: Boolean(lastSet.is_super_tiebreak),
      winner_pct_delta: round1(lastSet.winner_pct - firstSet.winner_pct),
      unforced_error_pct_delta: round1(lastSet.unforced_error_pct - firstSet.unforced_error_pct)
    };
  }

  var teamEligible = 0;
  var teamBounceWon = 0;
  var teamB2bUe = 0;
  var meEligible = 0;
  var meBounceWon = 0;
  var meB2bUe = 0;

  for (sIdx = 0; sIdx < sets.length; sIdx += 1) {
    var mrSet = sets[sIdx];
    var mrGames = mrSet && Array.isArray(mrSet.games) ? mrSet.games : [];
    var setPoints = [];
    var gIdx;
    var pIdx;
    for (gIdx = 0; gIdx < mrGames.length; gIdx += 1) {
      var gPts = mrGames[gIdx] && Array.isArray(mrGames[gIdx].points) ? mrGames[gIdx].points : [];
      for (pIdx = 0; pIdx < gPts.length; pIdx += 1) {
        setPoints.push(gPts[pIdx]);
      }
    }
    for (pIdx = 0; pIdx + 1 < setPoints.length; pIdx += 1) {
      var curPt = setPoints[pIdx];
      var nextPt = setPoints[pIdx + 1];
      var curIsMeUe = curPt.outcome === PointOutcome.ME_UE;
      var curIsTeamUe = curIsMeUe || curPt.outcome === PointOutcome.PARTNER_UE;
      var nextIsMeUe = nextPt.outcome === PointOutcome.ME_UE;
      var nextIsTeamUe = nextIsMeUe || nextPt.outcome === PointOutcome.PARTNER_UE;

      if (curIsTeamUe) {
        teamEligible += 1;
        if (nextPt.our_team_point) {
          teamBounceWon += 1;
        }
        if (nextIsTeamUe) {
          teamB2bUe += 1;
        }
      }
      if (curIsMeUe) {
        meEligible += 1;
        if (nextPt.our_team_point) {
          meBounceWon += 1;
        }
        if (nextIsMeUe) {
          meB2bUe += 1;
        }
      }
    }
  }

  return {
    point_ending_split: pointEndingSplit,
    workload: workload,
    set_fade: {
      sets: setFadeRows,
      delta: fadeDelta
    },
    mental_reset: {
      team: {
        eligible_points: teamEligible,
        bounce_back_won: teamBounceWon,
        bounce_back_pct: roundPctOrNull(teamBounceWon, teamEligible),
        back_to_back_ue: teamB2bUe,
        back_to_back_ue_pct: roundPctOrNull(teamB2bUe, teamEligible)
      },
      me: {
        eligible_points: meEligible,
        bounce_back_won: meBounceWon,
        bounce_back_pct: roundPctOrNull(meBounceWon, meEligible),
        back_to_back_ue: meB2bUe,
        back_to_back_ue_pct: roundPctOrNull(meB2bUe, meEligible)
      }
    }
  };
}

function computeNetDiff(stats) {
  var me = (stats[PointOutcome.ME_WINNER] || 0) - (stats[PointOutcome.ME_UE] || 0);
  var partner = (stats[PointOutcome.PARTNER_WINNER] || 0) - (stats[PointOutcome.PARTNER_UE] || 0);
  var opponents = (stats[PointOutcome.OPP_WINNER] || 0) - (stats[PointOutcome.OPP_UE] || 0);
  return {
    me: me,
    partner: partner,
    team: me + partner,
    opponents: opponents
  };
}

function resolveMatchRules(detailed, matchRecord) {
  var format = null;
  var deuceRule = null;
  var sets = detailed && Array.isArray(detailed.sets) ? detailed.sets : [];
  var sIdx;
  var gIdx;
  var pIdx;

  if (matchRecord && typeof matchRecord.format === 'number') {
    format = matchRecord.format;
  } else if (detailed && detailed.status === MatchStatus.OPEN_ENDED) {
    format = MatchFormat.OPEN_ENDED;
  } else {
    format = MatchFormat.BEST_OF_3;
    for (sIdx = 0; sIdx < sets.length; sIdx += 1) {
      if (sets[sIdx] && sets[sIdx].is_super_tiebreak) {
        format = MatchFormat.SUPER_TIEBREAK;
        break;
      }
    }
  }

  if (matchRecord && typeof matchRecord.deuce_rule === 'number') {
    deuceRule = matchRecord.deuce_rule;
  } else {
    deuceRule = DeuceRule.GOLDEN_POINT;
    for (sIdx = 0; sIdx < sets.length && deuceRule === DeuceRule.GOLDEN_POINT; sIdx += 1) {
      var games = sets[sIdx] && Array.isArray(sets[sIdx].games) ? sets[sIdx].games : [];
      for (gIdx = 0; gIdx < games.length && deuceRule === DeuceRule.GOLDEN_POINT; gIdx += 1) {
        var pts = games[gIdx] && Array.isArray(games[gIdx].points) ? games[gIdx].points : [];
        for (pIdx = 0; pIdx < pts.length; pIdx += 1) {
          if (pts[pIdx].score_after === 'Ad-In' || pts[pIdx].score_after === 'Ad-Out') {
            deuceRule = DeuceRule.ADVANTAGE;
            break;
          }
        }
      }
    }
  }

  return { format: format, deuce_rule: deuceRule };
}

function makeConversionBucket() {
  return {
    converted: 0,
    opportunities: 0,
    conversion_pct: null,
    saved: 0,
    faced: 0,
    save_pct: null
  };
}

function finalizeConversionBucket(bucket) {
  bucket.conversion_pct = roundPctOrNull(bucket.converted, bucket.opportunities);
  bucket.save_pct = roundPctOrNull(bucket.saved, bucket.faced);
  return bucket;
}

function makeTiebreakBucket() {
  return {
    points_played: 0,
    points_won: 0,
    points_lost: 0,
    point_win_pct: null,
    stats: [0, 0, 0, 0, 0, 0],
    net_diff: { me: 0, partner: 0, team: 0, opponents: 0 },
    played: 0,
    finished: 0,
    won: 0,
    lost: 0
  };
}

function finalizeTiebreakBucket(bucket) {
  bucket.point_win_pct = roundPctOrNull(bucket.points_won, bucket.points_played);
  bucket.net_diff = computeNetDiff(bucket.stats);
  return bucket;
}

function computeClutchPerformance(detailed, matchRecord) {
  var rules = resolveMatchRules(detailed, matchRecord);
  var format = rules.format;
  var deuceRule = rules.deuce_rule;

  var clutchStats = [0, 0, 0, 0, 0, 0];
  var neutralStats = [0, 0, 0, 0, 0, 0];
  var gpOutcomes = [0, 0, 0, 0, 0, 0];
  var advOutcomes = [0, 0, 0, 0, 0, 0];

  var gpWon = 0;
  var gpLost = 0;
  var advWon = 0;
  var advLost = 0;

  var gamePoints = makeConversionBucket();
  var setPoints = makeConversionBucket();
  var matchPoints = makeConversionBucket();

  var tbBucket = makeTiebreakBucket();
  var stbBucket = makeTiebreakBucket();

  var sets = detailed && Array.isArray(detailed.sets) ? detailed.sets : [];
  var allOutcomes = [];
  var sIdx;
  var gIdx;
  var pIdx;

  for (sIdx = 0; sIdx < sets.length; sIdx += 1) {
    var setEntry = sets[sIdx];
    var games = setEntry && Array.isArray(setEntry.games) ? setEntry.games : [];
    for (gIdx = 0; gIdx < games.length; gIdx += 1) {
      var gameEntry = games[gIdx];
      var pts = gameEntry && Array.isArray(gameEntry.points) ? gameEntry.points : [];
      if (pts.length > 0) {
        if (gameEntry.is_super_tiebreak) {
          stbBucket.played += 1;
          if (gameEntry.winner === 'our_team') {
            stbBucket.finished += 1;
            stbBucket.won += 1;
          } else if (gameEntry.winner === 'opponents') {
            stbBucket.finished += 1;
            stbBucket.lost += 1;
          }
        } else if (gameEntry.is_tiebreak) {
          tbBucket.played += 1;
          if (gameEntry.winner === 'our_team') {
            tbBucket.finished += 1;
            tbBucket.won += 1;
          } else if (gameEntry.winner === 'opponents') {
            tbBucket.finished += 1;
            tbBucket.lost += 1;
          }
        }
      }
      for (pIdx = 0; pIdx < pts.length; pIdx += 1) {
        allOutcomes.push(pts[pIdx].outcome);
      }
    }
  }

  var liveState = scoring.createEmptyState();
  var liveLog = scoring.createMatchLog(format, deuceRule);
  var probeState = scoring.createEmptyState();
  var probeLog = scoring.createMatchLog(format, deuceRule);
  var i;

  for (i = 0; i < allOutcomes.length; i += 1) {
    var outcome = allOutcomes[i];
    if (liveState.is_complete || outcome < 0 || outcome >= PointOutcome.COUNT) {
      continue;
    }

    var isTiebreak = Boolean(liveState.is_tiebreak);
    var isSuperTiebreak = Boolean(liveState.is_super_tiebreak);
    var isGoldenPoint = !isTiebreak && !isSuperTiebreak &&
      deuceRule === DeuceRule.GOLDEN_POINT &&
      liveState.my_points === 3 && liveState.opp_points === 3;
    var isAdvantageDeuce = !isTiebreak && !isSuperTiebreak &&
      deuceRule === DeuceRule.ADVANTAGE &&
      ((liveState.my_points === 3 && liveState.opp_points === 3) ||
        liveState.my_points === 4 || liveState.opp_points === 4);

    var curSetIdx = liveState.current_set;
    var prevMyGames = liveState.sets[curSetIdx].my_games;
    var prevOppGames = liveState.sets[curSetIdx].opp_games;

    scoring.copyStateInto(probeState, liveState);
    probeLog.history.length = 0;
    var winRes = scoring.recordPoint(probeLog, probeState, PointOutcome.ME_WINNER);
    var ourWinsMatch = (winRes.milestone === PointMilestone.MATCH_WON) && probeState.our_team_won;
    var ourWinsSet = (winRes.milestone === PointMilestone.SET_WON || winRes.milestone === PointMilestone.MATCH_WON);
    var ourWinsGame = !isTiebreak && !isSuperTiebreak &&
      (ourWinsSet || probeState.sets[curSetIdx].my_games > prevMyGames);

    scoring.copyStateInto(probeState, liveState);
    probeLog.history.length = 0;
    var loseRes = scoring.recordPoint(probeLog, probeState, PointOutcome.OPP_WINNER);
    var oppWinsMatch = (loseRes.milestone === PointMilestone.MATCH_WON) && !probeState.our_team_won;
    var oppWinsSet = (loseRes.milestone === PointMilestone.SET_WON || loseRes.milestone === PointMilestone.MATCH_WON);
    var oppWinsGame = !isTiebreak && !isSuperTiebreak &&
      (oppWinsSet || probeState.sets[curSetIdx].opp_games > prevOppGames);

    var ourPoint = scoring.isOurTeamPoint(outcome);
    var isClutch = isGoldenPoint || isAdvantageDeuce || isTiebreak || isSuperTiebreak ||
      ourWinsGame || oppWinsGame || ourWinsSet || oppWinsSet || ourWinsMatch || oppWinsMatch;

    if (isClutch) {
      clutchStats[outcome] += 1;
    } else {
      neutralStats[outcome] += 1;
    }

    if (isGoldenPoint) {
      gpOutcomes[outcome] += 1;
      if (ourPoint) gpWon += 1;
      else gpLost += 1;
    }

    if (isAdvantageDeuce) {
      advOutcomes[outcome] += 1;
      if (ourPoint) advWon += 1;
      else advLost += 1;
    }

    if (ourWinsGame) {
      gamePoints.opportunities += 1;
      if (ourPoint) gamePoints.converted += 1;
    }
    if (oppWinsGame) {
      gamePoints.faced += 1;
      if (ourPoint) gamePoints.saved += 1;
    }

    if (ourWinsSet) {
      setPoints.opportunities += 1;
      if (ourPoint) setPoints.converted += 1;
    }
    if (oppWinsSet) {
      setPoints.faced += 1;
      if (ourPoint) setPoints.saved += 1;
    }

    if (ourWinsMatch) {
      matchPoints.opportunities += 1;
      if (ourPoint) matchPoints.converted += 1;
    }
    if (oppWinsMatch) {
      matchPoints.faced += 1;
      if (ourPoint) matchPoints.saved += 1;
    }

    if (isSuperTiebreak) {
      stbBucket.points_played += 1;
      stbBucket.stats[outcome] += 1;
      if (ourPoint) stbBucket.points_won += 1;
      else stbBucket.points_lost += 1;
    } else if (isTiebreak) {
      tbBucket.points_played += 1;
      tbBucket.stats[outcome] += 1;
      if (ourPoint) tbBucket.points_won += 1;
      else tbBucket.points_lost += 1;
    }

    scoring.recordPoint(liveLog, liveState, outcome);
  }

  finalizeConversionBucket(gamePoints);
  finalizeConversionBucket(setPoints);
  finalizeConversionBucket(matchPoints);
  finalizeTiebreakBucket(tbBucket);
  finalizeTiebreakBucket(stbBucket);

  var combinedTbStats = [0, 0, 0, 0, 0, 0];
  for (i = 0; i < PointOutcome.COUNT; i += 1) {
    combinedTbStats[i] = tbBucket.stats[i] + stbBucket.stats[i];
  }
  var combinedTbPts = tbBucket.points_played + stbBucket.points_played;
  var combinedTbPtsWon = tbBucket.points_won + stbBucket.points_won;
  var combinedTbPtsLost = tbBucket.points_lost + stbBucket.points_lost;
  var combinedTbFinished = tbBucket.finished + stbBucket.finished;
  var combinedTbWon = tbBucket.won + stbBucket.won;
  var combinedTbLost = tbBucket.lost + stbBucket.lost;

  var clutchWon = clutchStats[PointOutcome.ME_WINNER] +
    clutchStats[PointOutcome.PARTNER_WINNER] +
    clutchStats[PointOutcome.OPP_UE];
  var clutchLost = clutchStats[PointOutcome.ME_UE] +
    clutchStats[PointOutcome.PARTNER_UE] +
    clutchStats[PointOutcome.OPP_WINNER];
  var totalClutch = clutchWon + clutchLost;
  var totalNeutral = neutralStats[0] + neutralStats[1] + neutralStats[2] +
    neutralStats[3] + neutralStats[4] + neutralStats[5];

  var gpTotal = gpWon + gpLost;
  var advTotal = advWon + advLost;

  return {
    format: format,
    deuce_rule: deuceRule,
    total_clutch_points: totalClutch,
    total_neutral_points: totalNeutral,
    clutch_points_won: clutchWon,
    clutch_points_lost: clutchLost,
    clutch_win_pct: roundPctOrNull(clutchWon, totalClutch),
    clutch_stats: clutchStats,
    neutral_stats: neutralStats,
    clutch_net_diff: computeNetDiff(clutchStats),
    neutral_net_diff: computeNetDiff(neutralStats),
    golden_point: {
      won: gpWon,
      lost: gpLost,
      total: gpTotal,
      win_pct: roundPctOrNull(gpWon, gpTotal),
      outcomes: gpOutcomes
    },
    advantage_deuce: {
      won: advWon,
      lost: advLost,
      total: advTotal,
      win_pct: roundPctOrNull(advWon, advTotal),
      outcomes: advOutcomes
    },
    conversion_and_saves: {
      game_points: gamePoints,
      set_points: setPoints,
      match_points: matchPoints
    },
    tiebreaks: {
      tiebreak: tbBucket,
      super_tiebreak: stbBucket,
      combined: {
        has_any: combinedTbPts > 0,
        points_played: combinedTbPts,
        points_won: combinedTbPtsWon,
        points_lost: combinedTbPtsLost,
        point_win_pct: roundPctOrNull(combinedTbPtsWon, combinedTbPts),
        stats: combinedTbStats,
        net_diff: computeNetDiff(combinedTbStats),
        played: tbBucket.played + stbBucket.played,
        finished: combinedTbFinished,
        won: combinedTbWon,
        lost: combinedTbLost,
        win_pct: roundPctOrNull(combinedTbWon, combinedTbFinished)
      }
    }
  };
}

function computeMatchAnalytics(detailed, matchRecord) {
  var timeline = computeTimeline(detailed, matchRecord);
  var wpOpts = matchRecord && typeof matchRecord === 'object'
    ? { format: matchRecord.format, deuce_rule: matchRecord.deuce_rule }
    : {};
  var wpAnalysis = winProbability.computeWinProbabilityAnalysis(detailed, wpOpts);

  timeline.win_probability = wpAnalysis.win_probability;
  timeline.point_importance = wpAnalysis.point_importance;
  timeline.wp_delta = wpAnalysis.wp_delta;
  timeline.wp_scope = wpAnalysis.wp_scope;
  timeline.wp_start = wpAnalysis.wp_start;
  timeline.wp_final = wpAnalysis.wp_final;
  timeline.set_final_wp = wpAnalysis.set_final_wp;

  return {
    timeline: timeline,
    clutch_impact: wpAnalysis.clutch_impact,
    turning_points: wpAnalysis.turning_points,
    profile: computeMatchProfile(detailed),
    clutch: computeClutchPerformance(detailed, matchRecord)
  };
}

module.exports = {
  MOMENTUM_ALPHA: MOMENTUM_ALPHA,
  computeTimeline: computeTimeline,
  computeMatchProfile: computeMatchProfile,
  computeClutchPerformance: computeClutchPerformance,
  computeMatchAnalytics: computeMatchAnalytics
};
