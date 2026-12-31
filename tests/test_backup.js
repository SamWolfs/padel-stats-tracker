'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const scoring = require('../src/pkjs/scoring');
const backup = require('../src/pkjs/backup');

const O = scoring.PointOutcome;

function makeSampleRecord(overrides) {
  const history = overrides && overrides.history
    ? overrides.history
    : [O.ME_WINNER, O.PARTNER_WINNER, O.OPP_UE, O.ME_UE, O.PARTNER_UE, O.OPP_WINNER];
  const base = {
    match_id: 1001,
    start_timestamp: 1700000000,
    end_timestamp: 1700003600,
    format: scoring.MatchFormat.BEST_OF_3,
    deuce_rule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history_len: history.length,
    packed_history: scoring.packHistory(history),
    partner: 'Elena',
    opponents: 'Marco & Luis',
    court: 'Club Central Court 2',
    notes: 'Windy match, strong lobs'
  };
  if (overrides) {
    Object.keys(overrides).forEach((k) => {
      if (k !== 'history') {
        base[k] = overrides[k];
      }
    });
  }
  return base;
}

test('serializeBackupJson exports schema metadata and Match Records with both packed and unpacked Point history', () => {
  const history = [O.ME_WINNER, O.PARTNER_WINNER, O.OPP_UE, O.ME_WINNER, O.ME_UE];
  const rec = makeSampleRecord({ match_id: 42, history });

  const json = backup.serializeBackupJson([rec], { exportedAt: '2026-12-27T12:00:00.000Z' });
  const parsed = JSON.parse(json);

  assert.equal(parsed.app, 'padel-stats');
  assert.equal(parsed.schema_version, 1);
  assert.equal(parsed.exported_at, '2026-12-27T12:00:00.000Z');
  assert.equal(parsed.match_count, 1);
  assert.equal(parsed.matches.length, 1);

  const exported = parsed.matches[0];
  assert.equal(exported.match_id, 42);
  assert.equal(exported.start_timestamp, 1700000000);
  assert.equal(exported.end_timestamp, 1700003600);
  assert.equal(exported.format, scoring.MatchFormat.BEST_OF_3);
  assert.equal(exported.deuce_rule, scoring.DeuceRule.GOLDEN_POINT);
  assert.equal(exported.status, scoring.MatchStatus.INCOMPLETE);
  assert.equal(exported.history_len, 5);
  assert.deepEqual(exported.packed_history, scoring.packHistory(history));
  assert.deepEqual(exported.points, history);
  assert.equal(exported.partner, 'Elena');
  assert.equal(exported.opponents, 'Marco & Luis');
  assert.equal(exported.court, 'Club Central Court 2');
  assert.equal(exported.notes, 'Windy match, strong lobs');
  assert.deepEqual(Object.keys(exported).sort(), [
    'court',
    'deuce_rule',
    'end_timestamp',
    'format',
    'history_len',
    'match_id',
    'notes',
    'opponents',
    'packed_history',
    'partner',
    'points',
    'start_timestamp',
    'status'
  ]);
});

test('parseAndValidateBackup round-trips exported JSON and supports points-only records', () => {
  const history = [O.ME_WINNER, O.PARTNER_UE, O.OPP_WINNER, O.OPP_UE];
  const rec = makeSampleRecord({ match_id: 77, history, notes: 'Line 1\nLine 2' });
  const json = backup.serializeBackupJson([rec]);

  const res = backup.parseAndValidateBackup(json);
  assert.equal(res.ok, true);
  assert.equal(res.duplicate_in_file, 0);
  assert.equal(res.records.length, 1);
  assert.equal(res.records[0].match_id, 77);
  assert.equal(res.records[0].history_len, 4);
  assert.deepEqual(res.records[0].packed_history, scoring.packHistory(history));
  assert.equal(res.records[0].partner, 'Elena');
  assert.equal(res.records[0].opponents, 'Marco & Luis');
  assert.equal(res.records[0].court, 'Club Central Court 2');
  assert.equal(res.records[0].notes, 'Line 1\nLine 2');

  // Also accepts a valid record providing unpacked points without packed_history
  const pointsOnlyJson = JSON.stringify({
    app: 'padel-stats',
    schema_version: 1,
    matches: [{
      match_id: 88,
      start_timestamp: 1700001000,
      end_timestamp: 1700002000,
      format: scoring.MatchFormat.OPEN_ENDED,
      deuce_rule: scoring.DeuceRule.ADVANTAGE,
      status: scoring.MatchStatus.OPEN_ENDED,
      points: [O.ME_WINNER, O.ME_UE, O.PARTNER_WINNER]
    }]
  });
  const res2 = backup.parseAndValidateBackup(pointsOnlyJson);
  assert.equal(res2.ok, true);
  assert.equal(res2.records.length, 1);
  assert.equal(res2.records[0].history_len, 3);
  assert.deepEqual(
    scoring.unpackHistory(res2.records[0].packed_history, res2.records[0].history_len),
    [O.ME_WINNER, O.ME_UE, O.PARTNER_WINNER]
  );
  assert.equal(res2.records[0].partner, '');
});

test('parseAndValidateBackup rejects malformed JSON, bad schema versions, invalid records, and mismatched points', () => {
  // Empty input
  let r = backup.parseAndValidateBackup('   ');
  assert.equal(r.ok, false);
  assert.match(r.error, /empty/i);

  // Invalid JSON syntax
  r = backup.parseAndValidateBackup('{not valid json');
  assert.equal(r.ok, false);
  assert.match(r.error, /invalid json/i);

  // Root is not an object
  r = backup.parseAndValidateBackup('[]');
  assert.equal(r.ok, false);
  assert.match(r.error, /object/i);

  // Wrong schema_version
  r = backup.parseAndValidateBackup(JSON.stringify({ app: 'padel-stats', schema_version: 99, matches: [] }));
  assert.equal(r.ok, false);
  assert.match(r.error, /schema_version/i);

  // Wrong app identifier
  r = backup.parseAndValidateBackup(JSON.stringify({ app: 'other-app', schema_version: 1, matches: [] }));
  assert.equal(r.ok, false);
  assert.match(r.error, /app/i);

  // Missing matches array
  r = backup.parseAndValidateBackup(JSON.stringify({ app: 'padel-stats', schema_version: 1, matches: 'nope' }));
  assert.equal(r.ok, false);
  assert.match(r.error, /matches/i);

  // Invalid match_id
  r = backup.parseAndValidateBackup(JSON.stringify({
    app: 'padel-stats',
    schema_version: 1,
    matches: [makeSampleRecord({ match_id: 0 })]
  }));
  assert.equal(r.ok, false);
  assert.match(r.error, /match_id/i);

  // Invalid outcome nibble in packed_history
  const badRec = makeSampleRecord({ match_id: 55 });
  badRec.packed_history = [0x99, 0x00, 0x00];
  r = backup.parseAndValidateBackup(JSON.stringify({
    app: 'padel-stats',
    schema_version: 1,
    matches: [badRec]
  }));
  assert.equal(r.ok, false);
  assert.match(r.error, /point outcome|packed_history/i);

  // Mismatched packed_history vs unpacked points
  const validJson = JSON.parse(backup.serializeBackupJson([makeSampleRecord({ match_id: 56 })]));
  validJson.matches[0].points[0] = O.OPP_WINNER; // disagrees with packed_history[0] (ME_WINNER)
  r = backup.parseAndValidateBackup(JSON.stringify(validJson));
  assert.equal(r.ok, false);
  assert.match(r.error, /mismatch/i);

  // Non-string metadata field
  const badMeta = makeSampleRecord({ match_id: 57, partner: 12345 });
  r = backup.parseAndValidateBackup(JSON.stringify({
    app: 'padel-stats',
    schema_version: 1,
    matches: [badMeta]
  }));
  assert.equal(r.ok, false);
  assert.match(r.error, /partner/i);
});

function parseRfc4180Csv(csvText) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < csvText.length && csvText[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (i + 1 < csvText.length && csvText[i + 1] === '\n') {
        i += 1;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

test('serializeMatchesCsv outputs RFC 4180 flat summary table escaping commas, quotes, and newlines', () => {
  // Empty export still produces header row
  const emptyCsv = backup.serializeMatchesCsv([]);
  const emptyRows = parseRfc4180Csv(emptyCsv);
  assert.equal(emptyRows.length, 1);
  assert.deepEqual(emptyRows[0], [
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
  ]);

  // Match 1: Completed Super-Tiebreak WIN (6-0, 0-6, 10-2 STB)
  const stbHistory = [];
  for (let i = 0; i < 24; i += 1) stbHistory.push(O.ME_WINNER);       // Set 1: 6-0
  for (let i = 0; i < 24; i += 1) stbHistory.push(O.OPP_WINNER);      // Set 2: 0-6
  stbHistory.push(O.ME_UE, O.PARTNER_UE);                             // STB: 0-2
  for (let i = 0; i < 10; i += 1) stbHistory.push(O.PARTNER_WINNER);  // STB: 10-2

  const rec1 = makeSampleRecord({
    match_id: 201,
    start_timestamp: 1700000000,
    end_timestamp: 1700003600,
    format: scoring.MatchFormat.SUPER_TIEBREAK,
    deuce_rule: scoring.DeuceRule.ADVANTAGE,
    status: scoring.MatchStatus.COMPLETED,
    history: stbHistory,
    partner: 'Alex, Jr.',
    opponents: 'Marco "El Rayo" & Luis',
    court: 'Club Padel, Court 3',
    notes: 'Line 1, with comma\nLine 2 "quoted" shot'
  });

  // Match 2: Incomplete match with 3 points
  const rec2 = makeSampleRecord({
    match_id: 202,
    start_timestamp: 1700010000,
    end_timestamp: 1700011200,
    format: scoring.MatchFormat.BEST_OF_3,
    deuce_rule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history: [O.ME_WINNER, O.OPP_UE, O.ME_UE],
    partner: '',
    opponents: '',
    court: '',
    notes: ''
  });

  // Match 3: Missing start_timestamp -> blank duration_seconds
  const rec3 = makeSampleRecord({
    match_id: 203,
    start_timestamp: 0,
    end_timestamp: 1700011200,
    status: scoring.MatchStatus.INCOMPLETE,
    history: [O.OPP_WINNER, O.OPP_UE]
  });

  // Match 4: Zero-length match (end_timestamp === start_timestamp) -> blank duration_seconds
  const rec4 = makeSampleRecord({
    match_id: 204,
    start_timestamp: 1700010000,
    end_timestamp: 1700010000,
    status: scoring.MatchStatus.INCOMPLETE,
    history: [O.ME_WINNER]
  });

  // Match 5: Inverted timestamps (end_timestamp < start_timestamp) -> blank duration_seconds
  const rec5 = makeSampleRecord({
    match_id: 205,
    start_timestamp: 1700011200,
    end_timestamp: 1700010000,
    status: scoring.MatchStatus.INCOMPLETE,
    history: [O.OPP_WINNER]
  });

  const csv = backup.serializeMatchesCsv([rec1, rec2, rec3, rec4, rec5]);
  assert.ok(csv.includes('\r\n'), 'RFC 4180 CSV uses CRLF line endings');
  assert.ok(csv.includes('"Marco ""El Rayo"" & Luis"'), 'embedded double quotes must be doubled per RFC 4180');

  const rows = parseRfc4180Csv(csv);
  assert.equal(rows.length, 6);

  const r1 = rows[1];
  assert.equal(r1[0], '201');
  assert.equal(r1[1], '2023-11-14T23:13:20.000Z');
  assert.equal(r1[2], 'Best of 3 (Super-Tiebreak)');
  assert.equal(r1[3], 'Advantage');
  assert.equal(r1[4], 'Completed');
  assert.equal(r1[5], 'Win');
  assert.equal(r1[6], '6-0, 0-6, 10-2 (STB)');
  assert.equal(r1[7], 'Alex, Jr.');
  assert.equal(r1[8], 'Marco "El Rayo" & Luis');
  assert.equal(r1[9], 'Club Padel, Court 3');
  assert.equal(r1[10], '24'); // me_winners
  assert.equal(r1[11], '10'); // partner_winners
  assert.equal(r1[12], '0');  // opponents_unforced_errors
  assert.equal(r1[13], '1');  // me_unforced_errors
  assert.equal(r1[14], '1');  // partner_unforced_errors
  assert.equal(r1[15], '24'); // opponents_winners
  assert.equal(r1[16], '23'); // me_net_differential (24 - 1)
  assert.equal(r1[17], '9');  // partner_net_differential (10 - 1)
  assert.equal(r1[18], '32'); // team_net_differential (23 + 9)
  assert.equal(r1[19], '60'); // total_points
  assert.equal(r1[20], 'Line 1, with comma\nLine 2 "quoted" shot');
  assert.equal(r1[21], '24');   // opponents_net_differential (24 - 0)
  assert.equal(r1[22], '3600'); // duration_seconds

  const r2 = rows[2];
  assert.equal(r2[0], '202');
  assert.equal(r2[2], 'Best of 3');
  assert.equal(r2[3], 'Golden Point');
  assert.equal(r2[4], 'Incomplete');
  assert.equal(r2[5], '');
  assert.equal(r2[6], '0-0');
  assert.equal(r2[10], '1');
  assert.equal(r2[12], '1');
  assert.equal(r2[13], '1');
  assert.equal(r2[16], '0');
  assert.equal(r2[18], '0');
  assert.equal(r2[19], '3');
  assert.equal(r2[21], '-1');   // opponents_net_differential (0 - 1)
  assert.equal(r2[22], '1200'); // duration_seconds

  const r3 = rows[3];
  assert.equal(r3[0], '203');
  assert.equal(r3[21], '0');
  assert.equal(r3[22], '');

  const r4 = rows[4];
  assert.equal(r4[0], '204');
  assert.equal(r4[21], '0');
  assert.equal(r4[22], '');

  const r5 = rows[5];
  assert.equal(r5[0], '205');
  assert.equal(r5[21], '1');
  assert.equal(r5[22], '');
});
