/*
 * Persistent WatchSettings store & validator backed by localStorage (ES2015 CommonJS).
 * Tracks pending watch push so settings saved while disconnected sync automatically on connect.
 */
var scoring = require('./scoring');

var STORAGE_KEY = 'padel_stats_settings_v1';
var SCHEMA_VERSION = 1;

var ButtonGesture = Object.freeze({
  UP_SINGLE: 0,
  UP_DOUBLE: 1,
  UP_LONG: 2,
  DOWN_SINGLE: 3,
  DOWN_DOUBLE: 4,
  DOWN_LONG: 5,
  COUNT: 6
});

var OUTCOME_NAMES = [
  'Me Winner',
  'Partner Winner',
  'Opponents Unforced Error',
  'Me Unforced Error',
  'Partner Unforced Error',
  'Opponents Winner'
];

function isIntegerInRange(v, min, max) {
  return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= min && v <= max;
}

function getDefaultSettings() {
  return {
    default_format: scoring.MatchFormat.BEST_OF_3,
    default_deuce_rule: scoring.DeuceRule.GOLDEN_POINT,
    haptics_enabled: true,
    button_map: [
      scoring.PointOutcome.ME_WINNER,
      scoring.PointOutcome.PARTNER_WINNER,
      scoring.PointOutcome.OPP_UE,
      scoring.PointOutcome.ME_UE,
      scoring.PointOutcome.PARTNER_UE,
      scoring.PointOutcome.OPP_WINNER
    ]
  };
}

function cloneSettings(s) {
  return {
    default_format: s.default_format,
    default_deuce_rule: s.default_deuce_rule,
    haptics_enabled: Boolean(s.haptics_enabled),
    button_map: s.button_map.slice(0, ButtonGesture.COUNT)
  };
}

function validateButtonMap(buttonMap) {
  if (!Array.isArray(buttonMap) || buttonMap.length !== ButtonGesture.COUNT) {
    return {
      valid: false,
      error: 'Button Mapping must contain exactly 6 gesture assignments.'
    };
  }
  var counts = [0, 0, 0, 0, 0, 0];
  var i;
  for (i = 0; i < ButtonGesture.COUNT; i += 1) {
    var outcome = buttonMap[i];
    if (!isIntegerInRange(outcome, 0, scoring.PointOutcome.COUNT - 1)) {
      return {
        valid: false,
        error: 'Button Mapping contains an invalid Point Outcome value.'
      };
    }
    counts[outcome] += 1;
  }

  var duplicates = [];
  var missing = [];
  for (i = 0; i < scoring.PointOutcome.COUNT; i += 1) {
    if (counts[i] > 1) {
      duplicates.push(i);
    } else if (counts[i] === 0) {
      missing.push(i);
    }
  }

  if (duplicates.length > 0 || missing.length > 0) {
    var dupLabels = [];
    var missingLabels = [];
    for (i = 0; i < duplicates.length; i += 1) {
      dupLabels.push(OUTCOME_NAMES[duplicates[i]]);
    }
    for (i = 0; i < missing.length; i += 1) {
      missingLabels.push(OUTCOME_NAMES[missing[i]]);
    }
    return {
      valid: false,
      duplicates: duplicates,
      missing: missing,
      error: 'Each Point Outcome must be mapped once. Duplicate: ' +
        dupLabels.join(', ') + '; Unmapped: ' + missingLabels.join(', ') + '.'
    };
  }

  return { valid: true, duplicates: [], missing: [] };
}

function validateSettings(candidate) {
  if (!candidate || typeof candidate !== 'object') {
    return { valid: false, error: 'Settings payload must be an object.' };
  }
  if (!isIntegerInRange(candidate.default_format,
      scoring.MatchFormat.BEST_OF_3, scoring.MatchFormat.OPEN_ENDED)) {
    return { valid: false, error: 'Invalid default Match Format.' };
  }
  if (!isIntegerInRange(candidate.default_deuce_rule,
      scoring.DeuceRule.GOLDEN_POINT, scoring.DeuceRule.ADVANTAGE)) {
    return { valid: false, error: 'Invalid default Deuce Rule.' };
  }
  if (typeof candidate.haptics_enabled !== 'boolean') {
    return { valid: false, error: 'Haptics setting must be a boolean.' };
  }
  var mapCheck = validateButtonMap(candidate.button_map);
  if (!mapCheck.valid) {
    return { valid: false, error: mapCheck.error };
  }
  return {
    valid: true,
    settings: cloneSettings(candidate)
  };
}

function mappingCrossesPolarity(buttonMap) {
  if (!Array.isArray(buttonMap) || buttonMap.length !== ButtonGesture.COUNT) {
    return false;
  }
  var i;
  for (i = ButtonGesture.UP_SINGLE; i <= ButtonGesture.UP_LONG; i += 1) {
    if (!scoring.isOurTeamPoint(buttonMap[i])) {
      return true;
    }
  }
  for (i = ButtonGesture.DOWN_SINGLE; i <= ButtonGesture.DOWN_LONG; i += 1) {
    if (scoring.isOurTeamPoint(buttonMap[i])) {
      return true;
    }
  }
  return false;
}

function toAppMessagePayload(settings) {
  return {
    CFG_FORMAT: settings.default_format,
    CFG_DEUCE: settings.default_deuce_rule,
    CFG_HAPTICS: settings.haptics_enabled ? 1 : 0,
    CFG_BUTTON_MAP: settings.button_map.slice(0, ButtonGesture.COUNT)
  };
}

function createSettingsStore(storage) {
  var storeBackend = storage;
  var current = getDefaultSettings();
  var pendingPush = false;

  function load() {
    current = getDefaultSettings();
    pendingPush = false;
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
      if (parsed && parsed.settings) {
        var check = validateSettings(parsed.settings);
        if (check.valid) {
          current = check.settings;
          pendingPush = Boolean(parsed.pending_push);
        }
      }
    } catch (e2) {
      current = getDefaultSettings();
      pendingPush = false;
    }
  }

  function save() {
    if (!storeBackend || typeof storeBackend.setItem !== 'function') {
      return;
    }
    var payload = JSON.stringify({
      version: SCHEMA_VERSION,
      settings: current,
      pending_push: pendingPush
    });
    storeBackend.setItem(STORAGE_KEY, payload);
  }

  function getSettings() {
    return cloneSettings(current);
  }

  function hasPendingPush() {
    return pendingPush;
  }

  function updateSettings(candidate) {
    var check = validateSettings(candidate);
    if (!check.valid) {
      return { ok: false, error: check.error };
    }
    current = check.settings;
    pendingPush = true;
    save();
    return {
      ok: true,
      settings: cloneSettings(current),
      pending_push: pendingPush
    };
  }

  function resetToDefaults() {
    current = getDefaultSettings();
    pendingPush = true;
    save();
    return {
      ok: true,
      settings: cloneSettings(current),
      pending_push: pendingPush
    };
  }

  function markPushed() {
    if (pendingPush) {
      pendingPush = false;
      save();
    }
  }

  load();

  return {
    getSettings: getSettings,
    hasPendingPush: hasPendingPush,
    updateSettings: updateSettings,
    resetToDefaults: resetToDefaults,
    markPushed: markPushed,
    reload: load
  };
}

module.exports = {
  STORAGE_KEY: STORAGE_KEY,
  SCHEMA_VERSION: SCHEMA_VERSION,
  ButtonGesture: ButtonGesture,
  getDefaultSettings: getDefaultSettings,
  validateButtonMap: validateButtonMap,
  validateSettings: validateSettings,
  mappingCrossesPolarity: mappingCrossesPolarity,
  toAppMessagePayload: toAppMessagePayload,
  createSettingsStore: createSettingsStore
};
