/*
 * Deterministic padel scoring and replay engine (ES2015 CommonJS).
 * Mirrors src/c/scoring.c for exact watch <-> companion parity.
 */

var MAX_HISTORY = 512;
var MAX_SETS = 5;

var PointOutcome = {
  ME_WINNER: 0,
  PARTNER_WINNER: 1,
  OPP_UE: 2,
  ME_UE: 3,
  PARTNER_UE: 4,
  OPP_WINNER: 5,
  COUNT: 6
};

var MatchFormat = {
  BEST_OF_3: 0,
  SUPER_TIEBREAK: 1,
  OPEN_ENDED: 2
};

var DeuceRule = {
  GOLDEN_POINT: 0,
  ADVANTAGE: 1
};

var MatchStatus = {
  COMPLETED: 0,
  INCOMPLETE: 1,
  OPEN_ENDED: 2
};

var PointMilestone = {
  NONE: 0,
  SET_WON: 1,
  MATCH_WON: 2
};

function isOurTeamPoint(outcome) {
  return outcome === PointOutcome.ME_WINNER ||
    outcome === PointOutcome.PARTNER_WINNER ||
    outcome === PointOutcome.OPP_UE;
}

function createEmptyState() {
  var sets = [];
  var i;
  for (i = 0; i < MAX_SETS; i += 1) {
    sets.push({ my_games: 0, opp_games: 0 });
  }
  return {
    stats: [0, 0, 0, 0, 0, 0],
    my_points: 0,
    opp_points: 0,
    is_tiebreak: false,
    is_super_tiebreak: false,
    is_complete: false,
    our_team_won: false,
    sets: sets,
    current_set: 0
  };
}

function copyStateInto(target, source) {
  var i;
  for (i = 0; i < PointOutcome.COUNT; i += 1) {
    target.stats[i] = source.stats[i];
  }
  target.my_points = source.my_points;
  target.opp_points = source.opp_points;
  target.is_tiebreak = source.is_tiebreak;
  target.is_super_tiebreak = source.is_super_tiebreak;
  target.is_complete = source.is_complete;
  target.our_team_won = source.our_team_won;
  target.current_set = source.current_set;
  for (i = 0; i < MAX_SETS; i += 1) {
    target.sets[i].my_games = source.sets[i].my_games;
    target.sets[i].opp_games = source.sets[i].opp_games;
  }
}

function createMatchLog(format, deuceRule) {
  return {
    format: typeof format === 'number' ? format : MatchFormat.BEST_OF_3,
    deuce_rule: typeof deuceRule === 'number' ? deuceRule : DeuceRule.GOLDEN_POINT,
    history: []
  };
}

function countSetsWon(state, completedSets) {
  var mySets = 0;
  var oppSets = 0;
  var i;
  for (i = 0; i < completedSets && i < MAX_SETS; i += 1) {
    if (state.sets[i].my_games > state.sets[i].opp_games) {
      mySets += 1;
    } else if (state.sets[i].opp_games > state.sets[i].my_games) {
      oppSets += 1;
    }
  }
  return { mySets: mySets, oppSets: oppSets };
}

function finishSet(state, format) {
  state.my_points = 0;
  state.opp_points = 0;
  state.is_tiebreak = false;
  state.is_super_tiebreak = false;

  var completedSets = state.current_set + 1;
  var counts = countSetsWon(state, completedSets);

  if (format === MatchFormat.BEST_OF_3 || format === MatchFormat.SUPER_TIEBREAK) {
    if (counts.mySets >= 2 || counts.oppSets >= 2) {
      state.is_complete = true;
      state.our_team_won = counts.mySets > counts.oppSets;
      return PointMilestone.MATCH_WON;
    }
    if (format === MatchFormat.SUPER_TIEBREAK && counts.mySets === 1 && counts.oppSets === 1) {
      if (state.current_set + 1 < MAX_SETS) {
        state.current_set += 1;
      }
      state.is_super_tiebreak = true;
      return PointMilestone.SET_WON;
    }
  }

  if (state.current_set + 1 < MAX_SETS) {
    state.current_set += 1;
  } else {
    state.is_complete = true;
    state.our_team_won = false;
  }
  return PointMilestone.SET_WON;
}

function awardGame(state, format, ourGame) {
  var cur = state.sets[state.current_set];
  if (ourGame) {
    cur.my_games += 1;
  } else {
    cur.opp_games += 1;
  }
  state.my_points = 0;
  state.opp_points = 0;

  if ((cur.my_games >= 6 && cur.my_games >= cur.opp_games + 2) ||
      (cur.opp_games >= 6 && cur.opp_games >= cur.my_games + 2)) {
    return finishSet(state, format);
  }

  if (cur.my_games === 6 && cur.opp_games === 6) {
    state.is_tiebreak = true;
  }

  return PointMilestone.NONE;
}

function applyTiebreakPoint(state, format, ourPoint) {
  if (ourPoint) {
    state.my_points += 1;
  } else {
    state.opp_points += 1;
  }

  if ((state.my_points >= 7 && state.my_points >= state.opp_points + 2) ||
      (state.opp_points >= 7 && state.opp_points >= state.my_points + 2)) {
    var cur = state.sets[state.current_set];
    if (state.my_points > state.opp_points) {
      cur.my_games += 1;
    } else {
      cur.opp_games += 1;
    }
    return finishSet(state, format);
  }

  return PointMilestone.NONE;
}

function applySuperTiebreakPoint(state, format, ourPoint) {
  if (ourPoint) {
    state.my_points += 1;
  } else {
    state.opp_points += 1;
  }

  if ((state.my_points >= 10 && state.my_points >= state.opp_points + 2) ||
      (state.opp_points >= 10 && state.opp_points >= state.my_points + 2)) {
    var cur = state.sets[state.current_set];
    cur.my_games = state.my_points;
    cur.opp_games = state.opp_points;
    return finishSet(state, format);
  }

  return PointMilestone.NONE;
}

function applyOutcome(state, format, deuceRule, outcome) {
  if (state.is_complete || outcome < 0 || outcome >= PointOutcome.COUNT) {
    return PointMilestone.NONE;
  }

  state.stats[outcome] += 1;
  var ourPoint = isOurTeamPoint(outcome);

  if (state.is_super_tiebreak) {
    return applySuperTiebreakPoint(state, format, ourPoint);
  }

  if (state.is_tiebreak) {
    return applyTiebreakPoint(state, format, ourPoint);
  }

  if (deuceRule === DeuceRule.ADVANTAGE) {
    if (ourPoint) {
      if (state.my_points === 4) {
        return awardGame(state, format, true);
      }
      if (state.opp_points === 4) {
        state.opp_points = 3;
        return PointMilestone.NONE;
      }
      if (state.my_points === 3) {
        if (state.opp_points === 3) {
          state.my_points = 4;
          return PointMilestone.NONE;
        }
        return awardGame(state, format, true);
      }
      state.my_points += 1;
    } else {
      if (state.opp_points === 4) {
        return awardGame(state, format, false);
      }
      if (state.my_points === 4) {
        state.my_points = 3;
        return PointMilestone.NONE;
      }
      if (state.opp_points === 3) {
        if (state.my_points === 3) {
          state.opp_points = 4;
          return PointMilestone.NONE;
        }
        return awardGame(state, format, false);
      }
      state.opp_points += 1;
    }
    return PointMilestone.NONE;
  }

  if (ourPoint) {
    if (state.my_points >= 3) {
      return awardGame(state, format, true);
    }
    state.my_points += 1;
  } else {
    if (state.opp_points >= 3) {
      return awardGame(state, format, false);
    }
    state.opp_points += 1;
  }

  return PointMilestone.NONE;
}

function replay(log) {
  var state = createEmptyState();
  var i;
  for (i = 0; i < log.history.length; i += 1) {
    applyOutcome(state, log.format, log.deuce_rule, log.history[i]);
  }
  return state;
}

function recordPoint(log, state, outcome) {
  if (state.is_complete || log.history.length >= MAX_HISTORY ||
      outcome < 0 || outcome >= PointOutcome.COUNT) {
    return { recorded: false, milestone: PointMilestone.NONE };
  }
  log.history.push(outcome);
  var milestone = applyOutcome(state, log.format, log.deuce_rule, outcome);
  return { recorded: true, milestone: milestone };
}

function undoPoint(log, state) {
  if (log.history.length === 0) {
    return false;
  }
  log.history.pop();
  copyStateInto(state, replay(log));
  return true;
}

function applyRuleDefaults(log, state, defaultFormat, defaultDeuceRule) {
  if (log.history.length > 0) {
    return false;
  }
  log.format = defaultFormat;
  log.deuce_rule = defaultDeuceRule;
  copyStateInto(state, replay(log));
  return true;
}

function getMatchStatus(log, state) {
  if (log.format === MatchFormat.OPEN_ENDED) {
    return MatchStatus.OPEN_ENDED;
  }
  return state.is_complete ? MatchStatus.COMPLETED : MatchStatus.INCOMPLETE;
}

function isAtCapacity(log) {
  return log.history.length >= MAX_HISTORY;
}

function netDiffMe(state) {
  return state.stats[PointOutcome.ME_WINNER] - state.stats[PointOutcome.ME_UE];
}

function netDiffPartner(state) {
  return state.stats[PointOutcome.PARTNER_WINNER] - state.stats[PointOutcome.PARTNER_UE];
}

function netDiffTeam(state) {
  return netDiffMe(state) + netDiffPartner(state);
}

function netDiffOpponents(state) {
  return state.stats[PointOutcome.OPP_WINNER] - state.stats[PointOutcome.OPP_UE];
}

var POINT_LABELS = ['0', '15', '30', '40', 'Ad'];

var OUTCOME_ATTRIBUTION = [
  { key: 'me', sign: 1 },         // ME_WINNER
  { key: 'partner', sign: 1 },    // PARTNER_WINNER
  { key: 'opponents', sign: -1 }, // OPP_UE
  { key: 'me', sign: -1 },        // ME_UE
  { key: 'partner', sign: -1 },   // PARTNER_UE
  { key: 'opponents', sign: 1 }   // OPP_WINNER
];

function applyOutcomeAttribution(totals, outcome, magnitude) {
  var entry = OUTCOME_ATTRIBUTION[outcome];
  if (!entry) {
    return;
  }
  totals[entry.key] += entry.sign * magnitude;
}

function computeNetDiffFromStats(stats) {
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

function resolveMatchRules(detailed, options) {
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

function replayDetailed(log) {
  var state = createEmptyState();
  var sets = [];
  var currentGame = null;
  var totalPoints = 0;
  var i;

  for (i = 0; i < log.history.length; i += 1) {
    var outcome = log.history[i];
    if (state.is_complete || outcome < 0 || outcome >= PointOutcome.COUNT) {
      continue;
    }

    var setIdx = state.current_set;
    var prevMyGames = state.sets[setIdx].my_games;
    var prevOppGames = state.sets[setIdx].opp_games;
    var wasTiebreak = state.is_tiebreak;
    var wasSuperTiebreak = state.is_super_tiebreak;
    var prevMyPts = state.my_points;
    var prevOppPts = state.opp_points;

    while (sets.length <= setIdx) {
      sets.push({
        set_number: sets.length + 1,
        my_games: 0,
        opp_games: 0,
        is_tiebreak: false,
        is_super_tiebreak: false,
        is_complete: false,
        stats: [0, 0, 0, 0, 0, 0],
        net_diff: { me: 0, partner: 0, team: 0, opponents: 0 },
        total_points: 0,
        games: []
      });
    }

    var setEntry = sets[setIdx];
    if (!currentGame) {
      currentGame = {
        game_number: setEntry.games.length + 1,
        is_tiebreak: wasTiebreak,
        is_super_tiebreak: wasSuperTiebreak,
        winner: null,
        my_games_after: prevMyGames,
        opp_games_after: prevOppGames,
        points: []
      };
      setEntry.games.push(currentGame);
    }

    var ourPoint = isOurTeamPoint(outcome);
    var milestone = applyOutcome(state, log.format, log.deuce_rule, outcome);

    totalPoints += 1;
    setEntry.stats[outcome] += 1;
    setEntry.total_points += 1;
    if (wasTiebreak) {
      setEntry.is_tiebreak = true;
    }
    if (wasSuperTiebreak) {
      setEntry.is_super_tiebreak = true;
    }

    var afterMyGames = state.sets[setIdx].my_games;
    var afterOppGames = state.sets[setIdx].opp_games;
    var gameFinished = (milestone !== PointMilestone.NONE) ||
      (afterMyGames !== prevMyGames) ||
      (afterOppGames !== prevOppGames);

    var scoreAfter;
    if (wasSuperTiebreak) {
      if (gameFinished) {
        scoreAfter = 'STB ' + afterMyGames + '-' + afterOppGames;
      } else {
        scoreAfter = 'STB ' + state.my_points + '-' + state.opp_points;
      }
    } else if (wasTiebreak) {
      if (gameFinished) {
        var finalMyTb = ourPoint ? (prevMyPts + 1) : prevMyPts;
        var finalOppTb = ourPoint ? prevOppPts : (prevOppPts + 1);
        scoreAfter = 'TB ' + finalMyTb + '-' + finalOppTb;
      } else {
        scoreAfter = 'TB ' + state.my_points + '-' + state.opp_points;
      }
    } else if (gameFinished) {
      scoreAfter = 'Game';
    } else if (state.my_points === 4) {
      scoreAfter = 'Ad-In';
    } else if (state.opp_points === 4) {
      scoreAfter = 'Ad-Out';
    } else {
      scoreAfter = POINT_LABELS[state.my_points] + '-' + POINT_LABELS[state.opp_points];
    }

    currentGame.points.push({
      index: totalPoints,
      outcome: outcome,
      our_team_point: ourPoint,
      score_after: scoreAfter,
      milestone: milestone
    });
    currentGame.my_games_after = afterMyGames;
    currentGame.opp_games_after = afterOppGames;
    setEntry.my_games = afterMyGames;
    setEntry.opp_games = afterOppGames;

    if (gameFinished) {
      currentGame.winner = ourPoint ? 'our_team' : 'opponents';
      currentGame = null;
    }
    if (milestone !== PointMilestone.NONE) {
      setEntry.is_complete = true;
    }
  }

  for (i = 0; i < sets.length; i += 1) {
    sets[i].net_diff = computeNetDiffFromStats(sets[i].stats);
  }

  return {
    state: state,
    format: log.format,
    deuce_rule: log.deuce_rule,
    status: getMatchStatus(log, state),
    net_diff: computeNetDiffFromStats(state.stats),
    total_points: totalPoints,
    sets: sets
  };
}

function packHistory(outcomes) {
  var bytes = [];
  var i;
  for (i = 0; i < outcomes.length; i += 2) {
    var lo = outcomes[i] & 0x0F;
    var hi = (i + 1 < outcomes.length) ? (outcomes[i + 1] & 0x0F) : 0;
    bytes.push(lo | (hi << 4));
  }
  return bytes;
}

function unpackHistory(bytes, historyLen) {
  var out = [];
  var i;
  for (i = 0; i < historyLen; i += 1) {
    var b = bytes[i >> 1] || 0;
    out.push((i & 1) === 0 ? (b & 0x0F) : ((b >> 4) & 0x0F));
  }
  return out;
}

function replayRecord(rec) {
  return replay({
    format: rec.format,
    deuce_rule: rec.deuce_rule,
    history: unpackHistory(rec.packed_history, rec.history_len)
  });
}

function replayRecordDetailed(rec) {
  return replayDetailed({
    format: rec.format,
    deuce_rule: rec.deuce_rule,
    history: unpackHistory(rec.packed_history, rec.history_len)
  });
}

module.exports = {
  MAX_HISTORY: MAX_HISTORY,
  MAX_SETS: MAX_SETS,
  PointOutcome: PointOutcome,
  MatchFormat: MatchFormat,
  DeuceRule: DeuceRule,
  MatchStatus: MatchStatus,
  PointMilestone: PointMilestone,
  isOurTeamPoint: isOurTeamPoint,
  createEmptyState: createEmptyState,
  copyStateInto: copyStateInto,
  createMatchLog: createMatchLog,
  replay: replay,
  replayDetailed: replayDetailed,
  replayRecord: replayRecord,
  replayRecordDetailed: replayRecordDetailed,
  recordPoint: recordPoint,
  undoPoint: undoPoint,
  applyRuleDefaults: applyRuleDefaults,
  getMatchStatus: getMatchStatus,
  isAtCapacity: isAtCapacity,
  netDiffMe: netDiffMe,
  netDiffPartner: netDiffPartner,
  netDiffTeam: netDiffTeam,
  netDiffOpponents: netDiffOpponents,
  computeNetDiffFromStats: computeNetDiffFromStats,
  applyOutcomeAttribution: applyOutcomeAttribution,
  resolveMatchRules: resolveMatchRules,
  packHistory: packHistory,
  unpackHistory: unpackHistory
};
