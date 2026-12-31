/*
 * Exact symmetric (p = 0.5) Markov Win Probability engine (ES5/ES2015 CommonJS).
 * Supports Golden Point, Advantage, Tiebreak (7 by 2), Super-Tiebreak (10 by 2),
 * Best of 3, Best of 3 with Super-Tiebreak, and per-Set Win Probability for Open-Ended.
 */
var scoring = require('./scoring');

var PointOutcome = scoring.PointOutcome;
var MatchFormat = scoring.MatchFormat;
var DeuceRule = scoring.DeuceRule;
var MatchStatus = scoring.MatchStatus;
var PointMilestone = scoring.PointMilestone;
var POINT_LABELS = ['0', '15', '30', '40'];

function buildGameTable() {
  var table = [];
  var a;
  var b;
  for (a = 0; a <= 4; a += 1) {
    table[a] = [];
    for (b = 0; b <= 4; b += 1) {
      table[a][b] = 0;
    }
  }
  for (b = 0; b <= 3; b += 1) {
    table[4][b] = 1;
  }
  for (a = 0; a <= 3; a += 1) {
    table[a][4] = 0;
  }
  table[3][3] = 0.5;
  for (a = 3; a >= 0; a -= 1) {
    for (b = 3; b >= 0; b -= 1) {
      if (a === 3 && b === 3) {
        continue;
      }
      table[a][b] = 0.5 * table[a + 1][b] + 0.5 * table[a][b + 1];
    }
  }
  return table;
}

function buildTiebreakTable(target) {
  var table = [];
  var a;
  var b;
  for (a = 0; a <= target; a += 1) {
    table[a] = [];
    for (b = 0; b <= target; b += 1) {
      table[a][b] = 0;
    }
  }
  for (b = 0; b <= target - 2; b += 1) {
    table[target][b] = 1;
  }
  for (a = 0; a <= target - 2; a += 1) {
    table[a][target] = 0;
  }
  table[target - 1][target - 1] = 0.5;
  table[target][target - 1] = 0.75;
  table[target - 1][target] = 0.25;
  for (a = target - 1; a >= 0; a -= 1) {
    for (b = target - 1; b >= 0; b -= 1) {
      if (a === target - 1 && b === target - 1) {
        continue;
      }
      table[a][b] = 0.5 * table[a + 1][b] + 0.5 * table[a][b + 1];
    }
  }
  return table;
}

function buildSetGamesTable() {
  var table = [];
  var g1;
  var g2;
  for (g1 = 0; g1 <= 7; g1 += 1) {
    table[g1] = [];
    for (g2 = 0; g2 <= 7; g2 += 1) {
      table[g1][g2] = 0;
    }
  }
  for (g2 = 0; g2 <= 4; g2 += 1) {
    table[6][g2] = 1;
  }
  for (g1 = 0; g1 <= 4; g1 += 1) {
    table[g1][6] = 0;
  }
  table[7][5] = 1;
  table[5][7] = 0;
  table[7][6] = 1;
  table[6][7] = 0;
  table[6][6] = 0.5;
  table[6][5] = 0.75;
  table[5][6] = 0.25;
  for (g1 = 5; g1 >= 0; g1 -= 1) {
    for (g2 = 5; g2 >= 0; g2 -= 1) {
      table[g1][g2] = 0.5 * table[g1 + 1][g2] + 0.5 * table[g1][g2 + 1];
    }
  }
  return table;
}

var GAME_TABLE = buildGameTable();
var TB7_TABLE = buildTiebreakTable(7);
var STB10_TABLE = buildTiebreakTable(10);
var SET_GAMES_TABLE = buildSetGamesTable();

function deuceMarginProb(diff) {
  if (diff >= 2) return 1;
  if (diff === 1) return 0.75;
  if (diff === 0) return 0.5;
  if (diff === -1) return 0.25;
  return 0;
}

function gameWinProbability(myPts, oppPts, deuceRule) {
  if (deuceRule === DeuceRule.ADVANTAGE) {
    if (myPts >= 3 && oppPts >= 3) {
      return deuceMarginProb(myPts - oppPts);
    }
    if (myPts >= 4) return 1;
    if (oppPts >= 4) return 0;
    return GAME_TABLE[myPts][oppPts];
  }
  if (myPts >= 4) return 1;
  if (oppPts >= 4) return 0;
  return GAME_TABLE[myPts][oppPts];
}

function tiebreakWinProbability(myPts, oppPts, target) {
  var goal = typeof target === 'number' && target >= 2 ? target : 7;
  if (myPts >= goal && myPts >= oppPts + 2) return 1;
  if (oppPts >= goal && oppPts >= myPts + 2) return 0;
  if (myPts >= goal - 1 && oppPts >= goal - 1) {
    return deuceMarginProb(myPts - oppPts);
  }
  if (goal === 7) {
    return TB7_TABLE[myPts][oppPts];
  }
  if (goal === 10) {
    return STB10_TABLE[myPts][oppPts];
  }
  return buildTiebreakTable(goal)[myPts][oppPts];
}

function setWinProbabilityFromGames(myGames, oppGames) {
  if ((myGames >= 6 && myGames >= oppGames + 2) || (myGames === 7 && oppGames === 6)) {
    return 1;
  }
  if ((oppGames >= 6 && oppGames >= myGames + 2) || (oppGames === 7 && myGames === 6)) {
    return 0;
  }
  if (myGames >= 6 && oppGames >= 6) {
    return 0.5;
  }
  return SET_GAMES_TABLE[myGames][oppGames];
}

function setWinProbability(myGames, oppGames, myPts, oppPts, isTiebreak, deuceRule) {
  if ((myGames >= 6 && myGames >= oppGames + 2) || (myGames === 7 && oppGames === 6)) {
    return 1;
  }
  if ((oppGames >= 6 && oppGames >= myGames + 2) || (oppGames === 7 && myGames === 6)) {
    return 0;
  }
  if (isTiebreak) {
    return tiebreakWinProbability(myPts, oppPts, 7);
  }
  var pGame = gameWinProbability(myPts, oppPts, deuceRule);
  var pIfWinGame = setWinProbabilityFromGames(myGames + 1, oppGames);
  var pIfLoseGame = setWinProbabilityFromGames(myGames, oppGames + 1);
  return pGame * pIfWinGame + (1 - pGame) * pIfLoseGame;
}

function bestOf3SetsProb(mySets, oppSets) {
  if (mySets >= 2) return 1;
  if (oppSets >= 2) return 0;
  if (mySets === 1 && oppSets === 0) return 0.75;
  if (mySets === 0 && oppSets === 1) return 0.25;
  return 0.5;
}

function countCompletedSetsBeforeCurrent(state) {
  var mySets = 0;
  var oppSets = 0;
  var i;
  for (i = 0; i < state.current_set && i < state.sets.length; i += 1) {
    if (state.sets[i].my_games > state.sets[i].opp_games) {
      mySets += 1;
    } else if (state.sets[i].opp_games > state.sets[i].my_games) {
      oppSets += 1;
    }
  }
  return { mySets: mySets, oppSets: oppSets };
}

function matchWinProbability(state, format, deuceRule) {
  var curSet = state.sets[state.current_set] || { my_games: 0, opp_games: 0 };

  if (format === MatchFormat.OPEN_ENDED) {
    return setWinProbability(
      curSet.my_games,
      curSet.opp_games,
      state.my_points,
      state.opp_points,
      Boolean(state.is_tiebreak),
      deuceRule
    );
  }

  if (state.is_complete) {
    return state.our_team_won ? 1 : 0;
  }

  var counts = countCompletedSetsBeforeCurrent(state);
  var pCurSet;
  if (state.is_super_tiebreak) {
    pCurSet = tiebreakWinProbability(state.my_points, state.opp_points, 10);
  } else {
    pCurSet = setWinProbability(
      curSet.my_games,
      curSet.opp_games,
      state.my_points,
      state.opp_points,
      Boolean(state.is_tiebreak),
      deuceRule
    );
  }

  var pIfWinSet = bestOf3SetsProb(counts.mySets + 1, counts.oppSets);
  var pIfLoseSet = bestOf3SetsProb(counts.mySets, counts.oppSets + 1);
  return pCurSet * pIfWinSet + (1 - pCurSet) * pIfLoseSet;
}

function normalizeZero(val) {
  return val === 0 ? 0 : val;
}

function formatPointScoreBefore(myPts, oppPts) {
  if (myPts === 4 && oppPts === 3) {
    return 'Ad-In';
  }
  if (oppPts === 4 && myPts === 3) {
    return 'Ad-Out';
  }
  var myLabel = POINT_LABELS[myPts] !== undefined ? POINT_LABELS[myPts] : String(myPts);
  var oppLabel = POINT_LABELS[oppPts] !== undefined ? POINT_LABELS[oppPts] : String(oppPts);
  return myLabel + '-' + oppLabel;
}

function formatScoreBefore(state) {
  var setNum = state.current_set + 1;
  if (state.is_super_tiebreak) {
    return 'Super-Tiebreak \u00b7 ' + state.my_points + '-' + state.opp_points;
  }
  if (state.is_tiebreak) {
    return 'Set ' + setNum + ' \u00b7 Tiebreak ' + state.my_points + '-' + state.opp_points;
  }
  var curSet = state.sets[state.current_set] || { my_games: 0, opp_games: 0 };
  return 'Set ' + setNum + ' \u00b7 ' + curSet.my_games + '-' + curSet.opp_games +
    ' \u00b7 ' + formatPointScoreBefore(state.my_points, state.opp_points);
}

function resolveRules(detailed, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var format;
  var deuceRule;
  var sets = detailed && Array.isArray(detailed.sets) ? detailed.sets : [];
  var sIdx;
  var gIdx;
  var pIdx;

  if (typeof opts.format === 'number') {
    format = opts.format;
  } else if (detailed && typeof detailed.format === 'number') {
    format = detailed.format;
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

  if (typeof opts.deuce_rule === 'number') {
    deuceRule = opts.deuce_rule;
  } else if (detailed && typeof detailed.deuce_rule === 'number') {
    deuceRule = detailed.deuce_rule;
  } else {
    deuceRule = DeuceRule.GOLDEN_POINT;
    for (sIdx = 0; sIdx < sets.length; sIdx += 1) {
      var games = sets[sIdx] && Array.isArray(sets[sIdx].games) ? sets[sIdx].games : [];
      for (gIdx = 0; gIdx < games.length; gIdx += 1) {
        var pts = games[gIdx] && Array.isArray(games[gIdx].points) ? games[gIdx].points : [];
        for (pIdx = 0; pIdx < pts.length; pIdx += 1) {
          if (pts[pIdx].score_after === 'Ad-In' || pts[pIdx].score_after === 'Ad-Out') {
            deuceRule = DeuceRule.ADVANTAGE;
            break;
          }
        }
        if (deuceRule === DeuceRule.ADVANTAGE) break;
      }
      if (deuceRule === DeuceRule.ADVANTAGE) break;
    }
  }

  return { format: format, deuceRule: deuceRule };
}

function compareTurningPoints(a, b) {
  var magDiff = Math.abs(b.wp_delta) - Math.abs(a.wp_delta);
  if (Math.abs(magDiff) > 1e-12) {
    return magDiff;
  }
  return a.point_index - b.point_index;
}

function selectTurningPoints(candidates) {
  if (candidates.length === 0) {
    return [];
  }
  var bestPos = null;
  var bestNeg = null;
  var i;
  for (i = 0; i < candidates.length; i += 1) {
    var c = candidates[i];
    if (c.wp_delta > 0) {
      if (!bestPos || compareTurningPoints(c, bestPos) < 0) {
        bestPos = c;
      }
    } else if (c.wp_delta < 0) {
      if (!bestNeg || compareTurningPoints(c, bestNeg) < 0) {
        bestNeg = c;
      }
    }
  }

  var selected = [];
  var selectedIdx = {};
  if (bestPos) {
    selected.push(bestPos);
    selectedIdx[bestPos.point_index] = true;
  }
  if (bestNeg) {
    selected.push(bestNeg);
    selectedIdx[bestNeg.point_index] = true;
  }

  var sorted = candidates.slice().sort(compareTurningPoints);
  for (i = 0; i < sorted.length && selected.length < 3; i += 1) {
    if (!selectedIdx[sorted[i].point_index]) {
      selected.push(sorted[i]);
      selectedIdx[sorted[i].point_index] = true;
    }
  }

  selected.sort(compareTurningPoints);
  return selected;
}

function computeWinProbabilityAnalysis(detailed, options) {
  var rules = resolveRules(detailed, options);
  var format = rules.format;
  var deuceRule = rules.deuceRule;
  var isOpenEnded = format === MatchFormat.OPEN_ENDED;
  var wpScope = isOpenEnded ? 'set' : 'match';

  var winProbSeries = [];
  var importanceSeries = [];
  var deltaSeries = [];
  var setFinalWp = [];
  var candidates = [];

  var meImpact = 0;
  var partnerImpact = 0;
  var oppImpact = 0;

  var state = scoring.createEmptyState();
  var actualLog = scoring.createMatchLog(format, deuceRule);
  var scratch = scoring.createEmptyState();
  var scratchLog = scoring.createMatchLog(format, deuceRule);

  var sets = detailed && Array.isArray(detailed.sets) ? detailed.sets : [];
  var pointCount = 0;
  var sIdx;
  var gIdx;
  var pIdx;

  for (sIdx = 0; sIdx < sets.length; sIdx += 1) {
    var setEntry = sets[sIdx];
    var games = setEntry && Array.isArray(setEntry.games) ? setEntry.games : [];
    var setHasPoints = false;
    var lastSetWp = 50;

    for (gIdx = 0; gIdx < games.length; gIdx += 1) {
      var gameEntry = games[gIdx];
      var points = gameEntry && Array.isArray(gameEntry.points) ? gameEntry.points : [];
      for (pIdx = 0; pIdx < points.length; pIdx += 1) {
        var pt = points[pIdx];
        var outcome = pt.outcome;
        if (state.is_complete || outcome < 0 || outcome >= PointOutcome.COUNT) {
          continue;
        }

        var scoreBefore = formatScoreBefore(state);
        var setNumber = state.current_set + 1;
        var wpBefore = matchWinProbability(state, format, deuceRule);

        scoring.copyStateInto(scratch, state);
        scratchLog.history.length = 0;
        var winRes = scoring.recordPoint(scratchLog, scratch, PointOutcome.ME_WINNER);
        var wpWin = (isOpenEnded && winRes.milestone !== PointMilestone.NONE)
          ? 1
          : matchWinProbability(scratch, format, deuceRule);

        scoring.copyStateInto(scratch, state);
        scratchLog.history.length = 0;
        var loseRes = scoring.recordPoint(scratchLog, scratch, PointOutcome.OPP_WINNER);
        var wpLose = (isOpenEnded && loseRes.milestone !== PointMilestone.NONE)
          ? 0
          : matchWinProbability(scratch, format, deuceRule);

        actualLog.history.length = 0;
        scoring.recordPoint(actualLog, state, outcome);

        var ourPoint = scoring.isOurTeamPoint(outcome);
        var wpAfter = ourPoint ? wpWin : wpLose;

        var wpBeforePct = normalizeZero(wpBefore * 100);
        var wpAfterPct = normalizeZero(wpAfter * 100);
        var importancePct = normalizeZero((wpWin - wpLose) * 100);
        var deltaPct = normalizeZero((wpAfter - wpBefore) * 100);
        var absDeltaPct = Math.abs(deltaPct);

        if (outcome === PointOutcome.ME_WINNER) {
          meImpact += absDeltaPct;
        } else if (outcome === PointOutcome.ME_UE) {
          meImpact -= absDeltaPct;
        } else if (outcome === PointOutcome.PARTNER_WINNER) {
          partnerImpact += absDeltaPct;
        } else if (outcome === PointOutcome.PARTNER_UE) {
          partnerImpact -= absDeltaPct;
        } else if (outcome === PointOutcome.OPP_WINNER) {
          oppImpact += absDeltaPct;
        } else if (outcome === PointOutcome.OPP_UE) {
          oppImpact -= absDeltaPct;
        }

        pointCount += 1;
        setHasPoints = true;
        lastSetWp = wpAfterPct;

        winProbSeries.push(wpAfterPct);
        importanceSeries.push(importancePct);
        deltaSeries.push(deltaPct);

        if (absDeltaPct > 0) {
          candidates.push({
            point_index: typeof pt.index === 'number' ? pt.index : pointCount,
            set_number: setNumber,
            score_before: scoreBefore,
            score_after: pt.score_after || '',
            outcome: outcome,
            our_team_point: ourPoint,
            wp_before: wpBeforePct,
            wp_after: wpAfterPct,
            wp_delta: deltaPct,
            point_importance: importancePct,
            direction: deltaPct > 0 ? 'positive' : 'negative'
          });
        }
      }
    }

    if (setHasPoints) {
      setFinalWp.push(lastSetWp);
    }
  }

  var wpFinal = pointCount > 0 ? winProbSeries[pointCount - 1] : 50;
  var expectedNet = 0;
  var k;
  if (pointCount > 0) {
    if (isOpenEnded) {
      for (k = 0; k < setFinalWp.length; k += 1) {
        expectedNet += (setFinalWp[k] - 50);
      }
    } else {
      expectedNet = wpFinal - 50;
    }
  }

  return {
    wp_scope: wpScope,
    wp_start: 50,
    wp_final: normalizeZero(wpFinal),
    win_probability: winProbSeries,
    point_importance: importanceSeries,
    wp_delta: deltaSeries,
    set_final_wp: setFinalWp,
    clutch_impact: {
      me: normalizeZero(meImpact),
      partner: normalizeZero(partnerImpact),
      team: normalizeZero(meImpact + partnerImpact),
      opponents: normalizeZero(oppImpact),
      expected_net: normalizeZero(expectedNet)
    },
    turning_points: selectTurningPoints(candidates)
  };
}

module.exports = {
  gameWinProbability: gameWinProbability,
  tiebreakWinProbability: tiebreakWinProbability,
  setWinProbabilityFromGames: setWinProbabilityFromGames,
  setWinProbability: setWinProbability,
  matchWinProbability: matchWinProbability,
  computeWinProbabilityAnalysis: computeWinProbabilityAnalysis
};
