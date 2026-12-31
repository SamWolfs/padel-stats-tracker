/*
 * Portable JSON backup/restore serialization, schema validation, and RFC 4180
 * CSV export for archived Match Records (ES2015 CommonJS for Webpack 1 / Acorn 3).
 */
var scoring = require('./scoring');
var isIntegerInRange = require('./validation').isIntegerInRange;

var BACKUP_APP_ID = 'padel-stats';
var BACKUP_SCHEMA_VERSION = 1;

function serializeBackupJson(records, options) {
  var list = Array.isArray(records) ? records : [];
  var opts = options && typeof options === 'object' ? options : {};
  var exportedAt = typeof opts.exportedAt === 'string' && opts.exportedAt
    ? opts.exportedAt
    : new Date().toISOString();

  var exportedMatches = [];
  var i;
  for (i = 0; i < list.length; i += 1) {
    var rec = list[i];
    if (!rec) {
      continue;
    }
    var byteLen = Math.ceil(rec.history_len / 2);
    var packed = Array.isArray(rec.packed_history) ? rec.packed_history.slice(0, byteLen) : [];
    var points = scoring.unpackHistory(packed, rec.history_len);
    exportedMatches.push({
      match_id: rec.match_id,
      start_timestamp: rec.start_timestamp,
      end_timestamp: rec.end_timestamp,
      format: rec.format,
      deuce_rule: rec.deuce_rule,
      status: rec.status,
      history_len: rec.history_len,
      packed_history: packed,
      points: points,
      partner: typeof rec.partner === 'string' ? rec.partner : '',
      opponents: typeof rec.opponents === 'string' ? rec.opponents : '',
      court: typeof rec.court === 'string' ? rec.court : '',
      notes: typeof rec.notes === 'string' ? rec.notes : ''
    });
  }

  var envelope = {
    app: BACKUP_APP_ID,
    schema_version: BACKUP_SCHEMA_VERSION,
    exported_at: exportedAt,
    match_count: exportedMatches.length,
    matches: exportedMatches
  };

  return JSON.stringify(envelope, null, 2);
}

function validateMetadataField(rec, fieldName, index) {
  if (!Object.prototype.hasOwnProperty.call(rec, fieldName) || rec[fieldName] === undefined) {
    return { ok: true, value: '' };
  }
  if (typeof rec[fieldName] !== 'string') {
    return {
      ok: false,
      error: 'Match at index ' + index + ' has invalid ' + fieldName + ' (expected string).'
    };
  }
  var val = fieldName === 'notes' ? rec[fieldName] : rec[fieldName].trim();
  return { ok: true, value: val };
}

function validateAndNormalizeRecord(rec, index) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
    return { ok: false, error: 'Match at index ' + index + ' must be an object.' };
  }
  if (!isIntegerInRange(rec.match_id, 1, 0x7FFFFFFF)) {
    return { ok: false, error: 'Match at index ' + index + ' has invalid match_id.' };
  }
  if (!isIntegerInRange(rec.start_timestamp, 0, 0xFFFFFFFF)) {
    return { ok: false, error: 'Match at index ' + index + ' has invalid start_timestamp.' };
  }
  if (!isIntegerInRange(rec.end_timestamp, 0, 0xFFFFFFFF)) {
    return { ok: false, error: 'Match at index ' + index + ' has invalid end_timestamp.' };
  }
  if (!isIntegerInRange(rec.format, scoring.MatchFormat.BEST_OF_3, scoring.MatchFormat.OPEN_ENDED)) {
    return { ok: false, error: 'Match at index ' + index + ' has invalid format.' };
  }
  if (!isIntegerInRange(rec.deuce_rule, scoring.DeuceRule.GOLDEN_POINT, scoring.DeuceRule.ADVANTAGE)) {
    return { ok: false, error: 'Match at index ' + index + ' has invalid deuce_rule.' };
  }
  if (!isIntegerInRange(rec.status, scoring.MatchStatus.COMPLETED, scoring.MatchStatus.OPEN_ENDED)) {
    return { ok: false, error: 'Match at index ' + index + ' has invalid status.' };
  }

  var hasPacked = Object.prototype.hasOwnProperty.call(rec, 'packed_history') && rec.packed_history !== undefined;
  var hasPoints = Object.prototype.hasOwnProperty.call(rec, 'points') && rec.points !== undefined;
  if (!hasPacked && !hasPoints) {
    return { ok: false, error: 'Match at index ' + index + ' is missing packed_history or points.' };
  }

  var validatedPoints = null;
  var i;
  if (hasPoints) {
    if (!Array.isArray(rec.points) || rec.points.length < 1 || rec.points.length > scoring.MAX_HISTORY) {
      return { ok: false, error: 'Match at index ' + index + ' has invalid points array length.' };
    }
    validatedPoints = [];
    for (i = 0; i < rec.points.length; i += 1) {
      if (!isIntegerInRange(rec.points[i], 0, scoring.PointOutcome.COUNT - 1)) {
        return {
          ok: false,
          error: 'Match at index ' + index + ' has invalid Point Outcome in points[' + i + '].'
        };
      }
      validatedPoints.push(rec.points[i]);
    }
  }

  var historyLen;
  var packedHistory;

  if (hasPacked) {
    if (!isIntegerInRange(rec.history_len, 1, scoring.MAX_HISTORY)) {
      return { ok: false, error: 'Match at index ' + index + ' has invalid history_len.' };
    }
    if (!Array.isArray(rec.packed_history)) {
      return { ok: false, error: 'Match at index ' + index + ' has invalid packed_history (expected array).' };
    }
    var expectedBytes = Math.ceil(rec.history_len / 2);
    if (rec.packed_history.length < expectedBytes) {
      return {
        ok: false,
        error: 'Match at index ' + index + ' has truncated packed_history (expected ' + expectedBytes + ' bytes).'
      };
    }
    packedHistory = [];
    for (i = 0; i < expectedBytes; i += 1) {
      if (!isIntegerInRange(rec.packed_history[i], 0, 255)) {
        return {
          ok: false,
          error: 'Match at index ' + index + ' has invalid byte in packed_history[' + i + '].'
        };
      }
      packedHistory.push(rec.packed_history[i]);
    }
    var unpacked = scoring.unpackHistory(packedHistory, rec.history_len);
    for (i = 0; i < unpacked.length; i += 1) {
      if (unpacked[i] < 0 || unpacked[i] >= scoring.PointOutcome.COUNT) {
        return {
          ok: false,
          error: 'Match at index ' + index + ' has invalid Point Outcome in packed_history at point ' + i + '.'
        };
      }
    }
    historyLen = rec.history_len;

    if (validatedPoints) {
      if (validatedPoints.length !== historyLen) {
        return {
          ok: false,
          error: 'Match at index ' + index + ' has mismatch between points length and history_len.'
        };
      }
      for (i = 0; i < historyLen; i += 1) {
        if (unpacked[i] !== validatedPoints[i]) {
          return {
            ok: false,
            error: 'Match at index ' + index + ' has mismatch between packed_history and points at index ' + i + '.'
          };
        }
      }
    }
  } else {
    // points-only record
    historyLen = validatedPoints.length;
    if (Object.prototype.hasOwnProperty.call(rec, 'history_len') && rec.history_len !== undefined) {
      if (!isIntegerInRange(rec.history_len, 1, scoring.MAX_HISTORY) || rec.history_len !== historyLen) {
        return {
          ok: false,
          error: 'Match at index ' + index + ' has mismatch between history_len and points length.'
        };
      }
    }
    packedHistory = scoring.packHistory(validatedPoints);
  }

  var partnerRes = validateMetadataField(rec, 'partner', index);
  if (!partnerRes.ok) return partnerRes;
  var opponentsRes = validateMetadataField(rec, 'opponents', index);
  if (!opponentsRes.ok) return opponentsRes;
  var courtRes = validateMetadataField(rec, 'court', index);
  if (!courtRes.ok) return courtRes;
  var notesRes = validateMetadataField(rec, 'notes', index);
  if (!notesRes.ok) return notesRes;

  return {
    ok: true,
    record: {
      match_id: rec.match_id,
      start_timestamp: rec.start_timestamp,
      end_timestamp: rec.end_timestamp,
      format: rec.format,
      deuce_rule: rec.deuce_rule,
      status: rec.status,
      history_len: historyLen,
      packed_history: packedHistory,
      partner: partnerRes.value,
      opponents: opponentsRes.value,
      court: courtRes.value,
      notes: notesRes.value
    }
  };
}

function parseAndValidateBackup(rawInput) {
  if (typeof rawInput !== 'string') {
    return { ok: false, error: 'Backup JSON input must be a string.' };
  }
  if (rawInput.trim() === '') {
    return { ok: false, error: 'Backup JSON is empty.' };
  }
  var parsed;
  try {
    parsed = JSON.parse(rawInput);
  } catch (err) {
    return { ok: false, error: 'Invalid JSON syntax: ' + (err && err.message ? err.message : String(err)) };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Backup root must be a JSON object.' };
  }
  if (parsed.schema_version !== BACKUP_SCHEMA_VERSION) {
    return {
      ok: false,
      error: 'Unsupported or missing schema_version (expected ' + BACKUP_SCHEMA_VERSION + ').'
    };
  }
  if (Object.prototype.hasOwnProperty.call(parsed, 'app') && parsed.app !== BACKUP_APP_ID) {
    return {
      ok: false,
      error: 'Unrecognized backup app identifier (expected "' + BACKUP_APP_ID + '").'
    };
  }
  if (!Array.isArray(parsed.matches)) {
    return { ok: false, error: 'Backup must contain a "matches" array.' };
  }

  var records = [];
  var seenIds = {};
  var duplicateInFile = 0;
  var i;
  for (i = 0; i < parsed.matches.length; i += 1) {
    var validated = validateAndNormalizeRecord(parsed.matches[i], i);
    if (!validated.ok) {
      return { ok: false, error: validated.error };
    }
    var idKey = String(validated.record.match_id);
    if (Object.prototype.hasOwnProperty.call(seenIds, idKey)) {
      duplicateInFile += 1;
    } else {
      seenIds[idKey] = true;
      records.push(validated.record);
    }
  }

  return {
    ok: true,
    records: records,
    duplicate_in_file: duplicateInFile
  };
}

var CSV_HEADERS = [
  'match_id',
  'date',
  'format',
  'deuce_rule',
  'status',
  'result',
  'set_scores',
  'partner',
  'opponents',
  'court',
  'me_winners',
  'partner_winners',
  'opponents_unforced_errors',
  'me_unforced_errors',
  'partner_unforced_errors',
  'opponents_winners',
  'me_net_differential',
  'partner_net_differential',
  'team_net_differential',
  'total_points',
  'notes',
  'opponents_net_differential',
  'duration_seconds'
];

var FORMAT_LABELS = {
  0: 'Best of 3',
  1: 'Best of 3 (Super-Tiebreak)',
  2: 'Open-Ended'
};

var DEUCE_LABELS = {
  0: 'Golden Point',
  1: 'Advantage'
};

var STATUS_LABELS = {
  0: 'Completed',
  1: 'Incomplete',
  2: 'Open-Ended'
};

function escapeCsvCell(value) {
  var str = value === null || value === undefined ? '' : String(value);
  if (str.indexOf('"') >= 0 || str.indexOf(',') >= 0 ||
      str.indexOf('\n') >= 0 || str.indexOf('\r') >= 0) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

function formatCsvRow(cells) {
  var out = [];
  var i;
  for (i = 0; i < cells.length; i += 1) {
    out.push(escapeCsvCell(cells[i]));
  }
  return out.join(',');
}

function formatIsoTimestamp(ts) {
  if (!ts || ts <= 0) {
    return '';
  }
  var d = new Date(ts * 1000);
  if (isNaN(d.getTime())) {
    return '';
  }
  return d.toISOString();
}

function formatSetScores(sets) {
  if (!sets || sets.length === 0) {
    return '0-0';
  }
  var parts = [];
  var i;
  for (i = 0; i < sets.length; i += 1) {
    var s = sets[i];
    var suffix = s.is_super_tiebreak ? ' (STB)' : '';
    parts.push(s.my_games + '-' + s.opp_games + suffix);
  }
  return parts.join(', ');
}

function serializeMatchesCsv(records) {
  var list = Array.isArray(records) ? records : [];
  var lines = [formatCsvRow(CSV_HEADERS)];
  var O = scoring.PointOutcome;
  var i;
  for (i = 0; i < list.length; i += 1) {
    var rec = list[i];
    if (!rec) {
      continue;
    }
    var detailed = scoring.replayRecordDetailed(rec);
    var stats = detailed.state.stats;
    var ts = rec.end_timestamp || rec.start_timestamp || 0;
    var resultLabel = '';
    if (rec.status === scoring.MatchStatus.COMPLETED) {
      resultLabel = detailed.state.our_team_won ? 'Win' : 'Loss';
    }
    var durationSeconds = (typeof rec.start_timestamp === 'number' &&
      typeof rec.end_timestamp === 'number' &&
      rec.start_timestamp > 0 &&
      rec.end_timestamp > rec.start_timestamp)
      ? (rec.end_timestamp - rec.start_timestamp)
      : '';
    lines.push(formatCsvRow([
      rec.match_id,
      formatIsoTimestamp(ts),
      FORMAT_LABELS[rec.format] || 'Best of 3',
      DEUCE_LABELS[rec.deuce_rule] || 'Golden Point',
      STATUS_LABELS[rec.status] || 'Incomplete',
      resultLabel,
      formatSetScores(detailed.sets),
      typeof rec.partner === 'string' ? rec.partner : '',
      typeof rec.opponents === 'string' ? rec.opponents : '',
      typeof rec.court === 'string' ? rec.court : '',
      stats[O.ME_WINNER],
      stats[O.PARTNER_WINNER],
      stats[O.OPP_UE],
      stats[O.ME_UE],
      stats[O.PARTNER_UE],
      stats[O.OPP_WINNER],
      detailed.net_diff.me,
      detailed.net_diff.partner,
      detailed.net_diff.team,
      detailed.total_points,
      typeof rec.notes === 'string' ? rec.notes : '',
      detailed.net_diff.opponents,
      durationSeconds
    ]));
  }
  return lines.join('\r\n') + '\r\n';
}

function buildExportFilename(prefix, ext, nowDate) {
  var d = nowDate instanceof Date ? nowDate : new Date();
  var yyyy = String(d.getUTCFullYear());
  var mm = String(d.getUTCMonth() + 1);
  var dd = String(d.getUTCDate());
  if (mm.length < 2) mm = '0' + mm;
  if (dd.length < 2) dd = '0' + dd;
  return prefix + '-' + yyyy + '-' + mm + '-' + dd + '.' + ext;
}

module.exports = {
  BACKUP_APP_ID: BACKUP_APP_ID,
  BACKUP_SCHEMA_VERSION: BACKUP_SCHEMA_VERSION,
  CSV_HEADERS: CSV_HEADERS,
  serializeBackupJson: serializeBackupJson,
  parseAndValidateBackup: parseAndValidateBackup,
  serializeMatchesCsv: serializeMatchesCsv,
  buildExportFilename: buildExportFilename
};
