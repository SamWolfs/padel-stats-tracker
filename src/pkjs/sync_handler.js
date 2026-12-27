/*
 * PebbleKit JS sync & Manifest v2 configPage message handler (ES2015 CommonJS).
 */
var scoring = require('./scoring');
var aggregateStats = require('./aggregate_stats');
var backup = require('./backup');
var settingsStoreMod = require('./settings_store');

function getPayloadValue(payload, name, numericKey) {
  if (Object.prototype.hasOwnProperty.call(payload, name)) {
    return payload[name];
  }
  if (numericKey !== undefined && Object.prototype.hasOwnProperty.call(payload, String(numericKey))) {
    return payload[String(numericKey)];
  }
  return undefined;
}

function summarizeRecord(rec) {
  var unpacked = scoring.unpackHistory(rec.packed_history, rec.history_len);
  var detailed = scoring.replayDetailed({
    format: rec.format,
    deuce_rule: rec.deuce_rule,
    history: unpacked
  });
  var setSummaries = [];
  var i;
  for (i = 0; i < detailed.sets.length; i += 1) {
    setSummaries.push({
      my_games: detailed.sets[i].my_games,
      opp_games: detailed.sets[i].opp_games,
      is_super_tiebreak: detailed.sets[i].is_super_tiebreak
    });
  }
  return {
    match_id: rec.match_id,
    start_timestamp: rec.start_timestamp,
    end_timestamp: rec.end_timestamp,
    format: rec.format,
    deuce_rule: rec.deuce_rule,
    status: rec.status,
    history_len: rec.history_len,
    partner: rec.partner,
    opponents: rec.opponents,
    court: rec.court,
    notes: rec.notes,
    sets: setSummaries,
    our_team_won: detailed.state.our_team_won,
    is_complete: detailed.state.is_complete,
    total_points: detailed.total_points,
    stats: detailed.state.stats.slice(),
    net_diff: detailed.net_diff
  };
}

function buildDetailForRecord(rec) {
  var unpacked = scoring.unpackHistory(rec.packed_history, rec.history_len);
  return scoring.replayDetailed({
    format: rec.format,
    deuce_rule: rec.deuce_rule,
    history: unpacked
  });
}

function createSyncHandler(options) {
  var pebble = options.pebble;
  var store = options.store;
  var settingsStore = options.settingsStore || null;
  var messageKeys = options.messageKeys || {};

  function notifyConfigPage(msg) {
    if (pebble && typeof pebble.sendConfigMessage === 'function') {
      try {
        pebble.sendConfigMessage(msg);
      } catch (e) {
        console.log('Padel Stats PKJS: sendConfigMessage skipped: ' + e);
      }
    }
  }

  function pushSettingsToWatch(onDone) {
    if (!settingsStore) {
      if (typeof onDone === 'function') onDone(false);
      return;
    }
    if (!pebble || typeof pebble.sendAppMessage !== 'function') {
      if (typeof onDone === 'function') onDone(false);
      return;
    }
    var payload = settingsStoreMod.toAppMessagePayload(settingsStore.getSettings());
    pebble.sendAppMessage(
      payload,
      function () {
        settingsStore.markPushed();
        console.log('Padel Stats PKJS: settings pushed to watch');
        notifyConfigPage({
          type: 'settings_updated',
          settings: settingsStore.getSettings(),
          pending_push: false
        });
        if (typeof onDone === 'function') onDone(true);
      },
      function () {
        console.log('Padel Stats PKJS: settings push deferred (watch disconnected)');
        if (typeof onDone === 'function') onDone(false);
      }
    );
  }

  function pushPendingSettingsIfNeeded() {
    if (settingsStore && settingsStore.hasPendingPush()) {
      pushSettingsToWatch();
    }
  }

  function sendAck(matchId) {
    if (!pebble || typeof pebble.sendAppMessage !== 'function') {
      return;
    }
    pebble.sendAppMessage(
      { ACK_MATCH_ID: matchId },
      function () {
        console.log('Padel Stats PKJS: ACK sent for match_id=' + matchId);
        pushPendingSettingsIfNeeded();
      },
      function () {
        console.log('Padel Stats PKJS: ACK send failed for match_id=' + matchId);
      }
    );
  }

  function start() {
    if (!pebble || typeof pebble.sendAppMessage !== 'function') {
      return;
    }
    pebble.sendAppMessage(
      { PKJS_READY: 1 },
      function () {
        console.log('Padel Stats PKJS: notified watch ready');
        pushPendingSettingsIfNeeded();
      },
      function () {
        console.log('Padel Stats PKJS: watch not ready for PKJS_READY ping');
      }
    );
  }

  function handleAppMessage(payload) {
    if (!payload || typeof payload !== 'object') {
      return { accepted: false, duplicate: false };
    }
    var watchReady = getPayloadValue(payload, 'WATCH_READY', messageKeys.WATCH_READY);
    if (watchReady !== undefined) {
      pushPendingSettingsIfNeeded();
      return { accepted: false, duplicate: false, watch_ready: true };
    }
    var matchId = getPayloadValue(payload, 'MATCH_ID', messageKeys.MATCH_ID);
    if (matchId === undefined) {
      return { accepted: false, duplicate: false };
    }

    var record = {
      match_id: matchId,
      start_timestamp: getPayloadValue(payload, 'START_TS', messageKeys.START_TS),
      end_timestamp: getPayloadValue(payload, 'END_TS', messageKeys.END_TS),
      format: getPayloadValue(payload, 'MATCH_FORMAT', messageKeys.MATCH_FORMAT),
      deuce_rule: getPayloadValue(payload, 'DEUCE_RULE', messageKeys.DEUCE_RULE),
      status: getPayloadValue(payload, 'MATCH_STATUS', messageKeys.MATCH_STATUS),
      history_len: getPayloadValue(payload, 'HISTORY_LEN', messageKeys.HISTORY_LEN),
      packed_history: getPayloadValue(payload, 'PACKED_HISTORY', messageKeys.PACKED_HISTORY)
    };

    var res = store.upsertSyncedMatch(record);
    if (!res.saved) {
      console.log('Padel Stats PKJS: rejected invalid match payload match_id=' + matchId);
      return { accepted: false, duplicate: false };
    }

    sendAck(record.match_id);
    if (!res.duplicate) {
      notifyConfigPage({
        type: 'matches_updated',
        match_id: record.match_id
      });
    }
    return { accepted: true, duplicate: res.duplicate, record: res.record };
  }

  function handleConfigMessage(data, respond) {
    var msg = data && typeof data === 'object' ? data : {};
    var type = msg.type;

    if (type === 'get_matches') {
      var stored = store.listMatches();
      var summaries = [];
      var i;
      for (i = 0; i < stored.length; i += 1) {
        summaries.push(summarizeRecord(stored[i]));
      }
      respond({ ok: true, matches: summaries });
      return;
    }

    if (type === 'get_match_detail') {
      var id = Number(msg.match_id);
      var rec = store.getMatch(id);
      if (!rec) {
        respond({ ok: false, error: 'Match not found' });
        return;
      }
      respond({
        ok: true,
        match: rec,
        detail: buildDetailForRecord(rec)
      });
      return;
    }

    if (type === 'update_match_metadata') {
      var updateId = Number(msg.match_id);
      var patch = {};
      if (Object.prototype.hasOwnProperty.call(msg, 'partner')) patch.partner = msg.partner;
      if (Object.prototype.hasOwnProperty.call(msg, 'opponents')) patch.opponents = msg.opponents;
      if (Object.prototype.hasOwnProperty.call(msg, 'court')) patch.court = msg.court;
      if (Object.prototype.hasOwnProperty.call(msg, 'notes')) patch.notes = msg.notes;
      var updateRes = store.updateMatchMetadata(updateId, patch);
      if (!updateRes.updated) {
        respond({ ok: false, error: 'Match not found' });
        return;
      }
      respond({
        ok: true,
        match: updateRes.record,
        summary: summarizeRecord(updateRes.record)
      });
      return;
    }

    if (type === 'delete_match') {
      var deleteId = Number(msg.match_id);
      var deleteRes = store.deleteMatch(deleteId);
      if (!deleteRes.deleted) {
        respond({ ok: false, error: 'Match not found' });
        return;
      }
      respond({
        ok: true,
        deleted_match_id: deleteId
      });
      return;
    }

    if (type === 'get_aggregate_stats') {
      var partnerFilter = typeof msg.partner === 'string' ? msg.partner : '';
      var statsResult = aggregateStats.computeAggregateStats(store.listMatches(), {
        partner: partnerFilter
      });
      respond({
        ok: true,
        stats: statsResult
      });
      return;
    }

    if (type === 'export_json') {
      var allForJson = store.listMatches();
      respond({
        ok: true,
        filename: backup.buildExportFilename('padel-stats-backup', 'json'),
        mime_type: 'application/json',
        match_count: allForJson.length,
        content: backup.serializeBackupJson(allForJson)
      });
      return;
    }

    if (type === 'export_csv') {
      var allForCsv = store.listMatches();
      respond({
        ok: true,
        filename: backup.buildExportFilename('padel-stats-matches', 'csv'),
        mime_type: 'text/csv;charset=utf-8',
        match_count: allForCsv.length,
        content: backup.serializeMatchesCsv(allForCsv)
      });
      return;
    }

    if (type === 'import_json') {
      var parsedBackup = backup.parseAndValidateBackup(msg.json);
      if (!parsedBackup.ok) {
        respond({
          ok: false,
          error: parsedBackup.error
        });
        return;
      }
      var mergeRes = store.mergeMatches(parsedBackup.records);
      if (!mergeRes.merged) {
        respond({
          ok: false,
          error: 'Could not merge validated backup records.'
        });
        return;
      }
      respond({
        ok: true,
        imported: mergeRes.imported,
        skipped: mergeRes.skipped + parsedBackup.duplicate_in_file,
        total: mergeRes.total
      });
      return;
    }

    if (type === 'get_settings') {
      if (!settingsStore) {
        respond({ ok: false, error: 'Settings store unavailable' });
        return;
      }
      respond({
        ok: true,
        settings: settingsStore.getSettings(),
        pending_push: settingsStore.hasPendingPush()
      });
      return;
    }

    if (type === 'save_settings') {
      if (!settingsStore) {
        respond({ ok: false, error: 'Settings store unavailable' });
        return;
      }
      var updated = settingsStore.updateSettings(msg.settings);
      if (!updated.ok) {
        respond({ ok: false, error: updated.error });
        return;
      }
      pushSettingsToWatch(function (pushed) {
        respond({
          ok: true,
          settings: settingsStore.getSettings(),
          pushed: pushed,
          pending_push: settingsStore.hasPendingPush()
        });
      });
      return;
    }

    if (type === 'reset_settings') {
      if (!settingsStore) {
        respond({ ok: false, error: 'Settings store unavailable' });
        return;
      }
      settingsStore.resetToDefaults();
      pushSettingsToWatch(function (pushed) {
        respond({
          ok: true,
          settings: settingsStore.getSettings(),
          pushed: pushed,
          pending_push: settingsStore.hasPendingPush()
        });
      });
      return;
    }

    respond({ ok: false, error: 'Unknown message type: ' + String(type) });
  }

  return {
    start: start,
    handleAppMessage: handleAppMessage,
    handleConfigMessage: handleConfigMessage,
    summarizeRecord: summarizeRecord,
    buildDetailForRecord: buildDetailForRecord
  };
}

module.exports = {
  createSyncHandler: createSyncHandler,
  summarizeRecord: summarizeRecord,
  buildDetailForRecord: buildDetailForRecord
};
