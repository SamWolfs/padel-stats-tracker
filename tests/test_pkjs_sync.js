'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const scoring = require('../src/pkjs/scoring');
const matchStoreMod = require('../src/pkjs/match_store');
const syncHandlerMod = require('../src/pkjs/sync_handler');

function createMockStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    getItem(key) {
      return map.has(String(key)) ? map.get(String(key)) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    clear() {
      map.clear();
    },
    get length() {
      return map.size;
    }
  };
}

function createMockPebble() {
  const sentAppMessages = [];
  const sentConfigMessages = [];
  return {
    sentAppMessages,
    sentConfigMessages,
    sendAppMessage(dict, onSuccess) {
      sentAppMessages.push(dict);
      if (typeof onSuccess === 'function') {
        onSuccess({ data: { transactionId: sentAppMessages.length } });
      }
    },
    sendConfigMessage(msg) {
      sentConfigMessages.push(msg);
    }
  };
}

function makeWatchPayload({ matchId, startTs, endTs, format, deuceRule, status, history }) {
  return {
    MATCH_ID: matchId,
    START_TS: startTs,
    END_TS: endTs,
    MATCH_FORMAT: format,
    DEUCE_RULE: deuceRule,
    MATCH_STATUS: status,
    HISTORY_LEN: history.length,
    PACKED_HISTORY: scoring.packHistory(history)
  };
}

test('incoming AppMessage persists MatchRecord, ACKs match_id, and notifies config page', () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebble = createMockPebble();
  const handler = syncHandlerMod.createSyncHandler({ pebble, store });

  const O = scoring.PointOutcome;
  const history = [O.ME_WINNER, O.PARTNER_WINNER, O.OPP_UE, O.ME_WINNER];
  const payload = makeWatchPayload({
    matchId: 1700001001,
    startTs: 1700000500,
    endTs: 1700001000,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history
  });

  const result = handler.handleAppMessage(payload);
  assert.equal(result.accepted, true);
  assert.equal(result.duplicate, false);

  // Persisted cleanly across store reload
  const reloadedStore = matchStoreMod.createMatchStore(storage);
  assert.equal(reloadedStore.count(), 1);
  const saved = reloadedStore.getMatch(1700001001);
  assert.ok(saved);
  assert.equal(saved.match_id, 1700001001);
  assert.equal(saved.history_len, 4);
  assert.deepEqual(scoring.unpackHistory(saved.packed_history, saved.history_len), history);

  // Explicit match_id ACK sent back to watch
  assert.equal(pebble.sentAppMessages.length, 1);
  assert.deepEqual(pebble.sentAppMessages[0], { ACK_MATCH_ID: 1700001001 });

  // Live notification pushed to config page
  assert.equal(pebble.sentConfigMessages.length, 1);
  assert.equal(pebble.sentConfigMessages[0].type, 'matches_updated');
  assert.equal(pebble.sentConfigMessages[0].match_id, 1700001001);
});

test('duplicate match_id retry deduplicates idempotently while still sending ACK', () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebble = createMockPebble();
  const handler = syncHandlerMod.createSyncHandler({ pebble, store });

  const O = scoring.PointOutcome;
  const payload = makeWatchPayload({
    matchId: 42001,
    startTs: 1700010000,
    endTs: 1700011800,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history: [O.ME_WINNER, O.ME_UE, O.PARTNER_WINNER]
  });

  const first = handler.handleAppMessage(payload);
  assert.equal(first.accepted, true);
  assert.equal(first.duplicate, false);

  // Simulate pre-existing companion metadata on the stored record (for #6 compatibility)
  const raw = JSON.parse(storage.getItem(matchStoreMod.STORAGE_KEY));
  raw.matches[0].partner = 'Alex';
  storage.setItem(matchStoreMod.STORAGE_KEY, JSON.stringify(raw));

  const store2 = matchStoreMod.createMatchStore(storage);
  const handler2 = syncHandlerMod.createSyncHandler({ pebble, store: store2 });

  // Watch retries the exact same match_id because the first ACK was lost over BLE
  const retry = handler2.handleAppMessage(payload);
  assert.equal(retry.accepted, true);
  assert.equal(retry.duplicate, true);
  assert.equal(store2.count(), 1);
  assert.equal(store2.getMatch(42001).partner, 'Alex');

  // ACK MUST still be sent on duplicate so the watch can drop the record from flash
  assert.equal(pebble.sentAppMessages.length, 2);
  assert.deepEqual(pebble.sentAppMessages[1], { ACK_MATCH_ID: 42001 });
  // No spurious live config update push on duplicate retry
  assert.equal(pebble.sentConfigMessages.length, 1);
});

test('malformed incoming AppMessage is rejected without persisting or ACKing', () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebble = createMockPebble();
  const handler = syncHandlerMod.createSyncHandler({ pebble, store });

  // Missing packed bytes / invalid match_id / invalid outcome nibble
  const bad1 = handler.handleAppMessage({ MATCH_ID: 0, HISTORY_LEN: 2, PACKED_HISTORY: [0] });
  assert.equal(bad1.accepted, false);

  const bad2 = handler.handleAppMessage({
    MATCH_ID: 123,
    START_TS: 1700000000,
    END_TS: 1700000100,
    MATCH_FORMAT: 0,
    DEUCE_RULE: 0,
    MATCH_STATUS: 1,
    HISTORY_LEN: 2,
    PACKED_HISTORY: [0x99] // nibble 9 >= OUTCOME_COUNT (6)
  });
  assert.equal(bad2.accepted, false);

  assert.equal(store.count(), 0);
  assert.equal(pebble.sentAppMessages.length, 0);
});

test('configmessage serves chronological Match History and detailed Match Detail replay', () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebble = createMockPebble();
  const handler = syncHandlerMod.createSyncHandler({ pebble, store });

  const O = scoring.PointOutcome;
  // Match 1 (older): Completed 6-0, 6-0 win
  const completedHistory = [];
  for (let i = 0; i < 48; i += 1) {
    completedHistory.push(i % 2 === 0 ? O.ME_WINNER : O.PARTNER_WINNER);
  }
  handler.handleAppMessage(makeWatchPayload({
    matchId: 100,
    startTs: 1700000000,
    endTs: 1700003600,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED,
    history: completedHistory
  }));

  // Match 2 (newer): Open-Ended match 1-0 games + 15-15
  const openHistory = [O.ME_WINNER, O.PARTNER_WINNER, O.OPP_UE, O.ME_WINNER, O.PARTNER_WINNER, O.ME_UE];
  handler.handleAppMessage(makeWatchPayload({
    matchId: 200,
    startTs: 1700050000,
    endTs: 1700051200,
    format: scoring.MatchFormat.OPEN_ENDED,
    deuceRule: scoring.DeuceRule.ADVANTAGE,
    status: scoring.MatchStatus.OPEN_ENDED,
    history: openHistory
  }));

  let historyReply = null;
  handler.handleConfigMessage({ type: 'get_matches' }, (r) => { historyReply = r; });
  assert.equal(historyReply.ok, true);
  assert.equal(historyReply.matches.length, 2);
  // Chronological newest-first
  assert.equal(historyReply.matches[0].match_id, 200);
  assert.equal(historyReply.matches[0].status, scoring.MatchStatus.OPEN_ENDED);
  assert.equal(historyReply.matches[0].net_diff.opponents, -1);
  assert.deepEqual(historyReply.matches[0].sets, [{ my_games: 1, opp_games: 0, is_tiebreak: false, is_super_tiebreak: false }]);
  assert.equal(historyReply.matches[1].match_id, 100);
  assert.equal(historyReply.matches[1].status, scoring.MatchStatus.COMPLETED);
  assert.equal(historyReply.matches[1].our_team_won, true);
  assert.equal(historyReply.matches[1].net_diff.opponents, 0);
  assert.deepEqual(historyReply.matches[1].sets, [
    { my_games: 6, opp_games: 0, is_tiebreak: false, is_super_tiebreak: false },
    { my_games: 6, opp_games: 0, is_tiebreak: false, is_super_tiebreak: false }
  ]);

  let detailReply = null;
  handler.handleConfigMessage({ type: 'get_match_detail', match_id: 100 }, (r) => { detailReply = r; });
  assert.equal(detailReply.ok, true);
  assert.equal(detailReply.match.match_id, 100);
  assert.equal(detailReply.detail.sets.length, 2);
  assert.equal(detailReply.detail.sets[0].my_games, 6);
  assert.equal(detailReply.detail.sets[0].stats[O.ME_WINNER], 12);
  assert.equal(detailReply.detail.net_diff.team, 48);
  assert.equal(detailReply.detail.net_diff.opponents, 0);
  assert.equal(detailReply.detail.sets[0].net_diff.opponents, 0);
  assert.equal(detailReply.detail.sets[0].games.length, 6);

  let missingReply = null;
  handler.handleConfigMessage({ type: 'get_match_detail', match_id: 999 }, (r) => { missingReply = r; });
  assert.equal(missingReply.ok, false);
});

test('get_matches setSummaries includes is_tiebreak flag for 7-6 Tiebreak sets', () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebble = createMockPebble();
  const handler = syncHandlerMod.createSyncHandler({ pebble, store });

  const O = scoring.PointOutcome;
  // Build a 6-6 set then win tiebreak 7-0 -> 7-6 Tiebreak
  const tbHistory = [];
  for (let g = 0; g < 6; g += 1) {
    for (let p = 0; p < 4; p += 1) tbHistory.push(O.ME_WINNER);
    for (let p = 0; p < 4; p += 1) tbHistory.push(O.OPP_WINNER);
  }
  for (let p = 0; p < 7; p += 1) tbHistory.push(O.ME_WINNER);

  handler.handleAppMessage(makeWatchPayload({
    matchId: 250,
    startTs: 1700060000,
    endTs: 1700061800,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history: tbHistory
  }));

  let historyReply = null;
  handler.handleConfigMessage({ type: 'get_matches' }, (r) => { historyReply = r; });
  assert.equal(historyReply.ok, true);
  assert.deepEqual(historyReply.matches[0].sets, [
    { my_games: 7, opp_games: 6, is_tiebreak: true, is_super_tiebreak: false }
  ]);
});

test('start notifies watch with PKJS_READY and corrupt localStorage recovers cleanly', () => {
  const storage = createMockStorage({ [matchStoreMod.STORAGE_KEY]: '{not valid json' });
  const store = matchStoreMod.createMatchStore(storage);
  assert.equal(store.count(), 0);

  const pebble = createMockPebble();
  const handler = syncHandlerMod.createSyncHandler({ pebble, store });
  handler.start();
  assert.equal(pebble.sentAppMessages.length, 1);
  assert.deepEqual(pebble.sentAppMessages[0], { PKJS_READY: 1 });
});

test('update_match_metadata persists Partner, Opponents, court, and notes across localStorage reload', () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebble = createMockPebble();
  const handler = syncHandlerMod.createSyncHandler({ pebble, store });

  const O = scoring.PointOutcome;
  handler.handleAppMessage(makeWatchPayload({
    matchId: 501,
    startTs: 1700100000,
    endTs: 1700103600,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history: [O.ME_WINNER, O.PARTNER_WINNER, O.ME_UE]
  }));

  let updateReply = null;
  handler.handleConfigMessage({
    type: 'update_match_metadata',
    match_id: 501,
    partner: '  Elena  ',
    opponents: ' Marco & Luis ',
    court: ' Club Padel Court 3 ',
    notes: 'Great lobs in the wind.\nNeed better bandeja.'
  }, (r) => { updateReply = r; });

  assert.equal(updateReply.ok, true);
  assert.equal(updateReply.match.partner, 'Elena');
  assert.equal(updateReply.match.opponents, 'Marco & Luis');
  assert.equal(updateReply.match.court, 'Club Padel Court 3');
  assert.equal(updateReply.match.notes, 'Great lobs in the wind.\nNeed better bandeja.');
  assert.equal(updateReply.summary.partner, 'Elena');
  assert.equal(updateReply.summary.opponents, 'Marco & Luis');

  // Verify persistence across fresh store reload
  const reloadedStore = matchStoreMod.createMatchStore(storage);
  const reloadedHandler = syncHandlerMod.createSyncHandler({ pebble, store: reloadedStore });
  let historyReply = null;
  reloadedHandler.handleConfigMessage({ type: 'get_matches' }, (r) => { historyReply = r; });
  assert.equal(historyReply.ok, true);
  assert.equal(historyReply.matches.length, 1);
  assert.equal(historyReply.matches[0].partner, 'Elena');
  assert.equal(historyReply.matches[0].opponents, 'Marco & Luis');
  assert.equal(historyReply.matches[0].court, 'Club Padel Court 3');
  assert.equal(historyReply.matches[0].notes, 'Great lobs in the wind.\nNeed better bandeja.');

  // Updating nonexistent match fails cleanly
  let missingReply = null;
  reloadedHandler.handleConfigMessage({
    type: 'update_match_metadata',
    match_id: 9999,
    partner: 'Nobody'
  }, (r) => { missingReply = r; });
  assert.equal(missingReply.ok, false);
});

test('delete_match permanently removes a Match Record from localStorage while keeping others', () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebble = createMockPebble();
  const handler = syncHandlerMod.createSyncHandler({ pebble, store });

  const O = scoring.PointOutcome;
  handler.handleAppMessage(makeWatchPayload({
    matchId: 601,
    startTs: 1700200000,
    endTs: 1700201000,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history: [O.ME_WINNER, O.ME_UE]
  }));
  handler.handleAppMessage(makeWatchPayload({
    matchId: 602,
    startTs: 1700202000,
    endTs: 1700203000,
    format: scoring.MatchFormat.OPEN_ENDED,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.OPEN_ENDED,
    history: [O.PARTNER_WINNER]
  }));

  let deleteReply = null;
  handler.handleConfigMessage({ type: 'delete_match', match_id: 601 }, (r) => { deleteReply = r; });
  assert.equal(deleteReply.ok, true);
  assert.equal(deleteReply.deleted_match_id, 601);

  // Verify persistence across reload
  const reloadedStore = matchStoreMod.createMatchStore(storage);
  assert.equal(reloadedStore.count(), 1);
  assert.equal(reloadedStore.getMatch(601), null);
  assert.ok(reloadedStore.getMatch(602));

  // Deleting again fails cleanly
  const reloadedHandler = syncHandlerMod.createSyncHandler({ pebble, store: reloadedStore });
  let repeatReply = null;
  reloadedHandler.handleConfigMessage({ type: 'delete_match', match_id: 601 }, (r) => { repeatReply = r; });
  assert.equal(repeatReply.ok, false);
});

test('get_aggregate_stats serves Partner-filtered Aggregate Stats and updates after edits and deletions', () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebble = createMockPebble();
  const handler = syncHandlerMod.createSyncHandler({ pebble, store });

  const O = scoring.PointOutcome;
  const winHist = [];
  for (let i = 0; i < 48; i += 1) winHist.push(O.ME_WINNER);
  const lossHist = [];
  for (let i = 0; i < 48; i += 1) lossHist.push(O.OPP_WINNER);

  handler.handleAppMessage(makeWatchPayload({
    matchId: 701,
    startTs: 1700300000,
    endTs: 1700303600,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED,
    history: winHist
  }));
  handler.handleAppMessage(makeWatchPayload({
    matchId: 702,
    startTs: 1700310000,
    endTs: 1700313600,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED,
    history: lossHist
  }));
  handler.handleAppMessage(makeWatchPayload({
    matchId: 703,
    startTs: 1700320000,
    endTs: 1700321000,
    format: scoring.MatchFormat.OPEN_ENDED,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.OPEN_ENDED,
    history: [O.PARTNER_WINNER, O.PARTNER_WINNER, O.ME_UE]
  }));

  handler.handleConfigMessage({ type: 'update_match_metadata', match_id: 701, partner: 'Elena' }, () => {});
  handler.handleConfigMessage({ type: 'update_match_metadata', match_id: 702, partner: 'Carlos' }, () => {});
  handler.handleConfigMessage({ type: 'update_match_metadata', match_id: 703, partner: 'Elena' }, () => {});

  let allStats = null;
  handler.handleConfigMessage({ type: 'get_aggregate_stats' }, (r) => { allStats = r; });
  assert.equal(allStats.ok, true);
  assert.equal(allStats.stats.total_matches, 3);
  assert.equal(allStats.stats.completed_matches, 2);
  assert.equal(allStats.stats.wins, 1);
  assert.equal(allStats.stats.losses, 1);
  assert.equal(allStats.stats.win_rate_pct, 50);
  assert.deepEqual(allStats.stats.partners, ['Carlos', 'Elena']);

  let elenaStats = null;
  handler.handleConfigMessage({ type: 'get_aggregate_stats', partner: 'Elena' }, (r) => { elenaStats = r; });
  assert.equal(elenaStats.ok, true);
  assert.equal(elenaStats.stats.total_matches, 2);
  assert.equal(elenaStats.stats.completed_matches, 1);
  assert.equal(elenaStats.stats.open_ended_matches, 1);
  assert.equal(elenaStats.stats.wins, 1);
  assert.equal(elenaStats.stats.losses, 0);
  assert.equal(elenaStats.stats.win_rate_pct, 100);

  // Deleting Carlos's loss raises overall win rate to 100%
  handler.handleConfigMessage({ type: 'delete_match', match_id: 702 }, () => {});
  let afterDelete = null;
  handler.handleConfigMessage({ type: 'get_aggregate_stats' }, (r) => { afterDelete = r; });
  assert.equal(afterDelete.stats.completed_matches, 1);
  assert.equal(afterDelete.stats.wins, 1);
  assert.equal(afterDelete.stats.losses, 0);
  assert.equal(afterDelete.stats.win_rate_pct, 100);
  assert.deepEqual(afterDelete.stats.partners, ['Elena']);
});

test('export_json -> wipe -> import_json round-trip restores Match Records with Point logs and metadata', () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebble = createMockPebble();
  const handler = syncHandlerMod.createSyncHandler({ pebble, store });

  const O = scoring.PointOutcome;
  const hist1 = [];
  for (let i = 0; i < 48; i += 1) hist1.push(i % 2 === 0 ? O.ME_WINNER : O.PARTNER_WINNER);
  const hist2 = [O.ME_WINNER, O.OPP_UE, O.ME_UE, O.PARTNER_UE, O.OPP_WINNER];

  handler.handleAppMessage(makeWatchPayload({
    matchId: 801,
    startTs: 1700400000,
    endTs: 1700403600,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED,
    history: hist1
  }));
  handler.handleAppMessage(makeWatchPayload({
    matchId: 802,
    startTs: 1700410000,
    endTs: 1700411200,
    format: scoring.MatchFormat.OPEN_ENDED,
    deuceRule: scoring.DeuceRule.ADVANTAGE,
    status: scoring.MatchStatus.OPEN_ENDED,
    history: hist2
  }));
  handler.handleConfigMessage({
    type: 'update_match_metadata',
    match_id: 801,
    partner: 'Elena',
    opponents: 'Marco & Luis',
    court: 'Court 4',
    notes: 'Great net play\nWatch cross-court lob'
  }, () => {});

  let exported = null;
  handler.handleConfigMessage({ type: 'export_json' }, (r) => { exported = r; });
  assert.equal(exported.ok, true);
  assert.equal(exported.match_count, 2);
  assert.match(exported.filename, /^padel-stats-backup-\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(exported.mime_type, 'application/json');

  // Wipe localStorage completely and create a fresh store/handler (simulating phone switch/reinstall)
  storage.clear();
  const freshStore = matchStoreMod.createMatchStore(storage);
  assert.equal(freshStore.count(), 0);
  const freshHandler = syncHandlerMod.createSyncHandler({ pebble, store: freshStore });

  let importReply = null;
  freshHandler.handleConfigMessage({ type: 'import_json', json: exported.content }, (r) => { importReply = r; });
  assert.equal(importReply.ok, true);
  assert.equal(importReply.imported, 2);
  assert.equal(importReply.skipped, 0);
  assert.equal(importReply.total, 2);

  // Reload from localStorage to verify full persistence
  const reloadedStore = matchStoreMod.createMatchStore(storage);
  assert.equal(reloadedStore.count(), 2);
  const restored801 = reloadedStore.getMatch(801);
  assert.equal(restored801.partner, 'Elena');
  assert.equal(restored801.opponents, 'Marco & Luis');
  assert.equal(restored801.court, 'Court 4');
  assert.equal(restored801.notes, 'Great net play\nWatch cross-court lob');
  assert.deepEqual(scoring.unpackHistory(restored801.packed_history, restored801.history_len), hist1);

  const restored802 = reloadedStore.getMatch(802);
  assert.equal(restored802.status, scoring.MatchStatus.OPEN_ENDED);
  assert.equal(restored802.deuce_rule, scoring.DeuceRule.ADVANTAGE);
  assert.deepEqual(scoring.unpackHistory(restored802.packed_history, restored802.history_len), hist2);
});

test('import_json merges idempotently on match_id and rejects malformed backups without mutating localStorage', () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebble = createMockPebble();
  const handler = syncHandlerMod.createSyncHandler({ pebble, store });

  const O = scoring.PointOutcome;
  handler.handleAppMessage(makeWatchPayload({
    matchId: 901,
    startTs: 1700500000,
    endTs: 1700501000,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history: [O.ME_WINNER, O.PARTNER_WINNER]
  }));
  store.updateMatchMetadata(901, { partner: 'ExistingPartner', notes: 'Keep me' });

  // Build backup containing duplicate 901 (with different metadata) + new 902 + duplicate 902 inside file
  const backupPayload = JSON.stringify({
    app: 'padel-stats',
    schema_version: 1,
    matches: [
      {
        match_id: 901,
        start_timestamp: 1700500000,
        end_timestamp: 1700501000,
        format: scoring.MatchFormat.BEST_OF_3,
        deuce_rule: scoring.DeuceRule.GOLDEN_POINT,
        status: scoring.MatchStatus.INCOMPLETE,
        history_len: 2,
        packed_history: scoring.packHistory([O.ME_WINNER, O.PARTNER_WINNER]),
        partner: 'ShouldNotOverwrite',
        notes: 'Overwritten'
      },
      {
        match_id: 902,
        start_timestamp: 1700510000,
        end_timestamp: 1700511000,
        format: scoring.MatchFormat.OPEN_ENDED,
        deuce_rule: scoring.DeuceRule.GOLDEN_POINT,
        status: scoring.MatchStatus.OPEN_ENDED,
        history_len: 2,
        packed_history: scoring.packHistory([O.OPP_UE, O.ME_WINNER]),
        partner: 'NewPartner'
      },
      {
        match_id: 902,
        start_timestamp: 1700510000,
        end_timestamp: 1700511000,
        format: scoring.MatchFormat.OPEN_ENDED,
        deuce_rule: scoring.DeuceRule.GOLDEN_POINT,
        status: scoring.MatchStatus.OPEN_ENDED,
        history_len: 2,
        packed_history: scoring.packHistory([O.OPP_UE, O.ME_WINNER]),
        partner: 'DuplicateInFile'
      }
    ]
  });

  let mergeReply = null;
  handler.handleConfigMessage({ type: 'import_json', json: backupPayload }, (r) => { mergeReply = r; });
  assert.equal(mergeReply.ok, true);
  assert.equal(mergeReply.imported, 1);
  assert.equal(mergeReply.skipped, 2);
  assert.equal(mergeReply.total, 2);
  assert.equal(store.getMatch(901).partner, 'ExistingPartner');
  assert.equal(store.getMatch(901).notes, 'Keep me');
  assert.equal(store.getMatch(902).partner, 'NewPartner');

  // Re-importing the exact same payload is completely idempotent
  let repeatReply = null;
  handler.handleConfigMessage({ type: 'import_json', json: backupPayload }, (r) => { repeatReply = r; });
  assert.equal(repeatReply.ok, true);
  assert.equal(repeatReply.imported, 0);
  assert.equal(repeatReply.skipped, 3);
  assert.equal(repeatReply.total, 2);

  // Snapshot raw localStorage before attempting malformed imports
  const rawBefore = storage.getItem(matchStoreMod.STORAGE_KEY);

  // Malformed JSON syntax
  let badReply1 = null;
  handler.handleConfigMessage({ type: 'import_json', json: '{broken' }, (r) => { badReply1 = r; });
  assert.equal(badReply1.ok, false);
  assert.match(badReply1.error, /invalid json/i);
  assert.equal(storage.getItem(matchStoreMod.STORAGE_KEY), rawBefore);

  // Atomicity: first record valid (903), second record invalid (bad match_id) -> NEITHER is saved
  const partialBad = JSON.stringify({
    app: 'padel-stats',
    schema_version: 1,
    matches: [
      {
        match_id: 903,
        start_timestamp: 1700520000,
        end_timestamp: 1700521000,
        format: scoring.MatchFormat.BEST_OF_3,
        deuce_rule: scoring.DeuceRule.GOLDEN_POINT,
        status: scoring.MatchStatus.INCOMPLETE,
        history_len: 1,
        packed_history: scoring.packHistory([O.ME_WINNER])
      },
      {
        match_id: -5,
        start_timestamp: 1700520000,
        end_timestamp: 1700521000,
        format: scoring.MatchFormat.BEST_OF_3,
        deuce_rule: scoring.DeuceRule.GOLDEN_POINT,
        status: scoring.MatchStatus.INCOMPLETE,
        history_len: 1,
        packed_history: scoring.packHistory([O.ME_WINNER])
      }
    ]
  });
  let badReply2 = null;
  handler.handleConfigMessage({ type: 'import_json', json: partialBad }, (r) => { badReply2 = r; });
  assert.equal(badReply2.ok, false);
  assert.match(badReply2.error, /index 1/i);
  assert.equal(store.getMatch(903), null);
  assert.equal(store.count(), 2);
  assert.equal(storage.getItem(matchStoreMod.STORAGE_KEY), rawBefore);
});

test('export_csv returns RFC 4180 summary table with filename and edited metadata', () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebble = createMockPebble();
  const handler = syncHandlerMod.createSyncHandler({ pebble, store });

  const O = scoring.PointOutcome;
  handler.handleAppMessage(makeWatchPayload({
    matchId: 950,
    startTs: 1700600000,
    endTs: 1700601800,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history: [O.ME_WINNER, O.PARTNER_WINNER, O.ME_UE]
  }));
  store.updateMatchMetadata(950, {
    partner: 'Alex',
    opponents: 'Marco, Luis',
    notes: 'Said "great lob"\nNext set tighter'
  });

  let csvReply = null;
  handler.handleConfigMessage({ type: 'export_csv' }, (r) => { csvReply = r; });
  assert.equal(csvReply.ok, true);
  assert.equal(csvReply.match_count, 1);
  assert.match(csvReply.filename, /^padel-stats-matches-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.match(csvReply.mime_type, /^text\/csv/);
  assert.match(csvReply.content, /^match_id,date,format,.*notes,opponents_net_differential,duration_seconds\r\n/);
  assert.ok(csvReply.content.includes('"Marco, Luis"'));
  assert.ok(csvReply.content.includes('"Said ""great lob""\nNext set tighter",0,1800\r\n'));
});

test('get_match_detail includes deterministic analytics timeline for Net Differential, Momentum, and Set boundaries', () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebble = createMockPebble();
  const handler = syncHandlerMod.createSyncHandler({ pebble, store });

  const O = scoring.PointOutcome;
  // Set 1: 6-0 Us (24 Me Winners)
  // Set 2: 1 point (Opponents Winner) -> total 25 points, Set boundary after point 24
  const history = [];
  for (let i = 0; i < 24; i += 1) history.push(O.ME_WINNER);
  history.push(O.OPP_WINNER);

  handler.handleAppMessage(makeWatchPayload({
    matchId: 960,
    startTs: 1700650000,
    endTs: 1700652000,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history
  }));

  let detailReply1 = null;
  let detailReply2 = null;
  handler.handleConfigMessage({ type: 'get_match_detail', match_id: 960 }, (r) => { detailReply1 = r; });
  handler.handleConfigMessage({ type: 'get_match_detail', match_id: 960 }, (r) => { detailReply2 = r; });

  assert.equal(detailReply1.ok, true);
  assert.ok(detailReply1.detail.analytics, 'detail must include analytics');
  assert.deepEqual(detailReply1.detail.analytics, detailReply2.detail.analytics, 'analytics must be deterministic');

  const tl = detailReply1.detail.analytics.timeline;
  assert.equal(tl.total_points, 25);
  assert.equal(tl.net_diff.me.length, 25);
  assert.equal(tl.net_diff.me[23], 24);
  assert.equal(tl.net_diff.me[24], 24);
  assert.equal(tl.net_diff.partner[24], 0);
  assert.equal(tl.net_diff.team[24], 24);
  assert.equal(tl.net_diff.opponents[23], 0);
  assert.equal(tl.net_diff.opponents[24], 1);
  assert.equal(tl.momentum.length, 25);
  assert.equal(tl.momentum[0], 25);
  assert.ok(tl.momentum[23] > 99 && tl.momentum[23] <= 100);
  assert.ok(tl.momentum[24] < tl.momentum[23] && tl.momentum[24] >= -100);
  assert.deepEqual(tl.set_boundaries, [
    { set_number: 2, point_index: 24, is_super_tiebreak: false }
  ]);

  // Coaching diagnostics (profile & clutch) are also attached deterministically
  const profile = detailReply1.detail.analytics.profile;
  assert.ok(profile, 'detail.analytics must include profile');
  assert.equal(profile.point_ending_split.total_points, 25);
  assert.equal(profile.point_ending_split.our_winners.count, 24);
  assert.equal(profile.point_ending_split.opponents_winners.count, 1);
  assert.equal(profile.workload.me_share_pct, 100);
  assert.equal(profile.workload.partner_share_pct, 0);
  assert.equal(profile.set_fade.sets.length, 2);
  assert.ok(profile.set_fade.delta !== null);
  assert.equal(profile.mental_reset.team.eligible_points, 0);
  assert.equal(profile.mental_reset.team.bounce_back_pct, null);

  const clutch = detailReply1.detail.analytics.clutch;
  assert.ok(clutch, 'detail.analytics must include clutch');
  assert.equal(clutch.deuce_rule, scoring.DeuceRule.GOLDEN_POINT);
  assert.equal(clutch.conversion_and_saves.game_points.converted, 6);
  assert.equal(clutch.conversion_and_saves.set_points.converted, 1);
  assert.equal(clutch.total_clutch_points + clutch.total_neutral_points, 25);
});

test('get_match_detail serves Win Probability, Clutch Impact, Top Turning Points, and Open-Ended Set WP scope', () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebble = createMockPebble();
  const handler = syncHandlerMod.createSyncHandler({ pebble, store });

  const O = scoring.PointOutcome;
  // Match 970: Completed Best of 3 Advantage win (6-0, 6-0) with a mix of outcomes including a deuce
  const bo3Hist = [];
  // Game 1 with deuce -> Ad-In -> Game
  bo3Hist.push(O.ME_WINNER, O.PARTNER_WINNER, O.OPP_UE, O.OPP_WINNER, O.ME_UE, O.PARTNER_UE, O.ME_WINNER, O.PARTNER_WINNER);
  // Remaining 11 games straight
  for (let i = 0; i < 44; i += 1) bo3Hist.push(i % 2 === 0 ? O.ME_WINNER : O.OPP_UE);

  handler.handleAppMessage(makeWatchPayload({
    matchId: 970,
    startTs: 1700800000,
    endTs: 1700802400,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.ADVANTAGE,
    status: scoring.MatchStatus.COMPLETED,
    history: bo3Hist
  }));

  // Match 971: Open-Ended 2-set match
  const oeHist = new Array(24).fill(O.PARTNER_WINNER).concat([O.OPP_WINNER, O.ME_UE]);
  handler.handleAppMessage(makeWatchPayload({
    matchId: 971,
    startTs: 1700810000,
    endTs: 1700811800,
    format: scoring.MatchFormat.OPEN_ENDED,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.OPEN_ENDED,
    history: oeHist
  }));

  let bo3Reply = null;
  handler.handleConfigMessage({ type: 'get_match_detail', match_id: 970 }, (res) => { bo3Reply = res; });
  assert.equal(bo3Reply.ok, true);
  const bo3Analytics = bo3Reply.detail.analytics;
  assert.equal(bo3Analytics.duration_seconds, 2400);
  assert.equal(bo3Analytics.timeline.wp_scope, 'match');
  assert.ok(Math.abs(bo3Analytics.timeline.wp_final - 100) < 1e-9);
  assert.ok(
    Math.abs(((bo3Analytics.clutch_impact.me + bo3Analytics.clutch_impact.partner) - bo3Analytics.clutch_impact.opponents) - 50) < 1e-9
  );
  assert.ok(bo3Analytics.turning_points.some((tp) => tp.direction === 'positive'));
  assert.ok(bo3Analytics.turning_points.some((tp) => tp.direction === 'negative'));

  let oeReply = null;
  handler.handleConfigMessage({ type: 'get_match_detail', match_id: 971 }, (res) => { oeReply = res; });
  assert.equal(oeReply.ok, true);
  const oeAnalytics = oeReply.detail.analytics;
  assert.equal(oeAnalytics.timeline.wp_scope, 'set');
  assert.equal(oeAnalytics.timeline.set_final_wp.length, 2);
  assert.ok(Math.abs(oeAnalytics.timeline.set_final_wp[0] - 100) < 1e-9);
  assert.ok(oeAnalytics.timeline.set_final_wp[1] < 50);
});

