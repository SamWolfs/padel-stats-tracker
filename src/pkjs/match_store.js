/*
 * Persistent MatchRecord archive backed by localStorage (ES2015 CommonJS).
 * Deduplicates synced matches idempotently on match_id and preserves
 * companion-edited metadata fields (partner, opponents, court, notes).
 */
var scoring = require('./scoring');

var STORAGE_KEY = 'padel_stats_matches_v1';
var SCHEMA_VERSION = 1;

function isIntegerInRange(v, min, max) {
  return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= min && v <= max;
}

function validateMatchRecord(rec) {
  if (!rec || typeof rec !== 'object') {
    return false;
  }
  if (!isIntegerInRange(rec.match_id, 1, 0x7FFFFFFF)) {
    return false;
  }
  if (!isIntegerInRange(rec.start_timestamp, 0, 0xFFFFFFFF)) {
    return false;
  }
  if (!isIntegerInRange(rec.end_timestamp, 0, 0xFFFFFFFF)) {
    return false;
  }
  if (!isIntegerInRange(rec.format, scoring.MatchFormat.BEST_OF_3, scoring.MatchFormat.OPEN_ENDED)) {
    return false;
  }
  if (!isIntegerInRange(rec.deuce_rule, scoring.DeuceRule.GOLDEN_POINT, scoring.DeuceRule.ADVANTAGE)) {
    return false;
  }
  if (!isIntegerInRange(rec.status, scoring.MatchStatus.COMPLETED, scoring.MatchStatus.OPEN_ENDED)) {
    return false;
  }
  if (!isIntegerInRange(rec.history_len, 1, scoring.MAX_HISTORY)) {
    return false;
  }
  if (!Array.isArray(rec.packed_history)) {
    return false;
  }
  var expectedBytes = Math.ceil(rec.history_len / 2);
  if (rec.packed_history.length < expectedBytes) {
    return false;
  }
  var i;
  for (i = 0; i < expectedBytes; i += 1) {
    if (!isIntegerInRange(rec.packed_history[i], 0, 255)) {
      return false;
    }
  }
  var unpacked = scoring.unpackHistory(rec.packed_history, rec.history_len);
  for (i = 0; i < unpacked.length; i += 1) {
    if (unpacked[i] < 0 || unpacked[i] >= scoring.PointOutcome.COUNT) {
      return false;
    }
  }
  return true;
}

function cloneRecord(rec) {
  return {
    match_id: rec.match_id,
    start_timestamp: rec.start_timestamp,
    end_timestamp: rec.end_timestamp,
    format: rec.format,
    deuce_rule: rec.deuce_rule,
    status: rec.status,
    history_len: rec.history_len,
    packed_history: rec.packed_history.slice(0, Math.ceil(rec.history_len / 2)),
    partner: typeof rec.partner === 'string' ? rec.partner : '',
    opponents: typeof rec.opponents === 'string' ? rec.opponents : '',
    court: typeof rec.court === 'string' ? rec.court : '',
    notes: typeof rec.notes === 'string' ? rec.notes : ''
  };
}

function compareMatchesNewestFirst(a, b) {
  var ta = a.end_timestamp || a.start_timestamp || 0;
  var tb = b.end_timestamp || b.start_timestamp || 0;
  if (tb !== ta) {
    return tb - ta;
  }
  if (b.start_timestamp !== a.start_timestamp) {
    return b.start_timestamp - a.start_timestamp;
  }
  return b.match_id - a.match_id;
}

function createMatchStore(storage) {
  var storeBackend = storage;
  var matches = [];

  function load() {
    matches = [];
    if (!storeBackend || typeof storeBackend.getItem !== 'function') {
      return;
    }
    var raw = null;
    try {
      raw = storeBackend.getItem(STORAGE_KEY);
    } catch (e) {
      return;
    }
    if (!raw) {
      return;
    }
    try {
      var parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.matches)) {
        var i;
        for (i = 0; i < parsed.matches.length; i += 1) {
          if (validateMatchRecord(parsed.matches[i])) {
            matches.push(cloneRecord(parsed.matches[i]));
          }
        }
        matches.sort(compareMatchesNewestFirst);
      }
    } catch (e2) {
      matches = [];
    }
  }

  function save() {
    if (!storeBackend || typeof storeBackend.setItem !== 'function') {
      return;
    }
    var payload = JSON.stringify({
      version: SCHEMA_VERSION,
      matches: matches
    });
    storeBackend.setItem(STORAGE_KEY, payload);
  }

  function findIndexById(matchId) {
    var i;
    for (i = 0; i < matches.length; i += 1) {
      if (matches[i].match_id === matchId) {
        return i;
      }
    }
    return -1;
  }

  function listMatches() {
    var out = [];
    var i;
    for (i = 0; i < matches.length; i += 1) {
      out.push(cloneRecord(matches[i]));
    }
    return out;
  }

  function getMatch(matchId) {
    var idx = findIndexById(matchId);
    return idx >= 0 ? cloneRecord(matches[idx]) : null;
  }

  function upsertSyncedMatch(record) {
    if (!validateMatchRecord(record)) {
      return { saved: false, duplicate: false, record: null };
    }
    var existingIdx = findIndexById(record.match_id);
    if (existingIdx >= 0) {
      return { saved: true, duplicate: true, record: cloneRecord(matches[existingIdx]) };
    }
    var normalized = cloneRecord(record);
    matches.push(normalized);
    matches.sort(compareMatchesNewestFirst);
    save();
    return { saved: true, duplicate: false, record: cloneRecord(normalized) };
  }

  function sanitizeTrimmed(value) {
    if (typeof value !== 'string') {
      return '';
    }
    return value.trim();
  }

  function sanitizeNotes(value) {
    if (typeof value !== 'string') {
      return '';
    }
    return value;
  }

  function updateMatchMetadata(matchId, metadata) {
    var idx = findIndexById(matchId);
    if (idx < 0) {
      return { updated: false, record: null };
    }
    var patch = metadata && typeof metadata === 'object' ? metadata : {};
    var target = matches[idx];
    if (Object.prototype.hasOwnProperty.call(patch, 'partner')) {
      target.partner = sanitizeTrimmed(patch.partner);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'opponents')) {
      target.opponents = sanitizeTrimmed(patch.opponents);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'court')) {
      target.court = sanitizeTrimmed(patch.court);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'notes')) {
      target.notes = sanitizeNotes(patch.notes);
    }
    save();
    return { updated: true, record: cloneRecord(target) };
  }

  function deleteMatch(matchId) {
    var idx = findIndexById(matchId);
    if (idx < 0) {
      return { deleted: false, match_id: matchId };
    }
    matches.splice(idx, 1);
    save();
    return { deleted: true, match_id: matchId };
  }

  function mergeMatches(records) {
    if (!Array.isArray(records)) {
      return { merged: false, imported: 0, skipped: 0, total: matches.length };
    }
    var i;
    for (i = 0; i < records.length; i += 1) {
      if (!validateMatchRecord(records[i])) {
        return { merged: false, imported: 0, skipped: 0, total: matches.length };
      }
    }
    var imported = 0;
    var skipped = 0;
    for (i = 0; i < records.length; i += 1) {
      var rec = records[i];
      if (findIndexById(rec.match_id) >= 0) {
        skipped += 1;
      } else {
        matches.push(cloneRecord(rec));
        imported += 1;
      }
    }
    if (imported > 0) {
      matches.sort(compareMatchesNewestFirst);
      save();
    }
    return {
      merged: true,
      imported: imported,
      skipped: skipped,
      total: matches.length
    };
  }

  function count() {
    return matches.length;
  }

  load();

  return {
    listMatches: listMatches,
    getMatch: getMatch,
    upsertSyncedMatch: upsertSyncedMatch,
    updateMatchMetadata: updateMatchMetadata,
    deleteMatch: deleteMatch,
    mergeMatches: mergeMatches,
    count: count,
    reload: load
  };
}

module.exports = {
  STORAGE_KEY: STORAGE_KEY,
  SCHEMA_VERSION: SCHEMA_VERSION,
  validateMatchRecord: validateMatchRecord,
  createMatchStore: createMatchStore
};
