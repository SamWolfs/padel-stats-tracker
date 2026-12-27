'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const scoring = require('../src/pkjs/scoring');
const matchStoreMod = require('../src/pkjs/match_store');
const settingsStoreMod = require('../src/pkjs/settings_store');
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
    }
  };
}

function createMockPebble(options) {
  const opts = options || {};
  const sentAppMessages = [];
  const sentConfigMessages = [];
  let connected = opts.connected !== false;

  return {
    sentAppMessages,
    sentConfigMessages,
    setConnected(val) {
      connected = Boolean(val);
    },
    sendAppMessage(dict, onSuccess, onFailure) {
      sentAppMessages.push(dict);
      if (connected) {
        if (typeof onSuccess === 'function') {
          onSuccess({ data: { transactionId: sentAppMessages.length } });
        }
      } else if (typeof onFailure === 'function') {
        onFailure({ data: { transactionId: sentAppMessages.length }, error: { message: 'Disconnected' } });
      }
    },
    sendConfigMessage(msg) {
      sentConfigMessages.push(msg);
    }
  };
}

test('settings_store loads canonical defaults, persists across reload, and recovers from corrupt storage', () => {
  const storage = createMockStorage();
  const store = settingsStoreMod.createSettingsStore(storage);

  assert.deepEqual(store.getSettings(), {
    default_format: scoring.MatchFormat.BEST_OF_3,
    default_deuce_rule: scoring.DeuceRule.GOLDEN_POINT,
    haptics_enabled: true,
    button_map: [0, 1, 2, 3, 4, 5]
  });
  assert.equal(store.hasPendingPush(), false);

  const custom = {
    default_format: scoring.MatchFormat.SUPER_TIEBREAK,
    default_deuce_rule: scoring.DeuceRule.ADVANTAGE,
    haptics_enabled: false,
    button_map: [3, 4, 5, 0, 1, 2]
  };
  const updated = store.updateSettings(custom);
  assert.equal(updated.ok, true);
  assert.equal(store.hasPendingPush(), true);

  // Reload from same storage: settings and pending_push survive restart
  const reloaded = settingsStoreMod.createSettingsStore(storage);
  assert.deepEqual(reloaded.getSettings(), custom);
  assert.equal(reloaded.hasPendingPush(), true);

  reloaded.markPushed();
  assert.equal(reloaded.hasPendingPush(), false);
  const reloadedAfterPush = settingsStoreMod.createSettingsStore(storage);
  assert.equal(reloadedAfterPush.hasPendingPush(), false);

  // Corrupt JSON recovers safely to defaults
  const corruptStorage = createMockStorage({ [settingsStoreMod.STORAGE_KEY]: '{broken json' });
  const recovered = settingsStoreMod.createSettingsStore(corruptStorage);
  assert.deepEqual(recovered.getSettings(), settingsStoreMod.getDefaultSettings());
  assert.equal(recovered.hasPendingPush(), false);
});

test('settings_store validates 1-to-1 Button Mapping permutation, enum bounds, and polarity', () => {
  const storage = createMockStorage();
  const store = settingsStoreMod.createSettingsStore(storage);

  // Duplicate outcome (0 twice, 1 unmapped)
  const dup = store.updateSettings({
    default_format: 0,
    default_deuce_rule: 0,
    haptics_enabled: true,
    button_map: [0, 0, 2, 3, 4, 5]
  });
  assert.equal(dup.ok, false);
  assert.match(dup.error, /duplicate|each|unique|mapped/i);

  // Out-of-range outcome
  const oob = store.updateSettings({
    default_format: 0,
    default_deuce_rule: 0,
    haptics_enabled: true,
    button_map: [0, 1, 2, 3, 4, 6]
  });
  assert.equal(oob.ok, false);

  // Wrong array length
  const shortMap = store.updateSettings({
    default_format: 0,
    default_deuce_rule: 0,
    haptics_enabled: true,
    button_map: [0, 1, 2, 3, 4]
  });
  assert.equal(shortMap.ok, false);

  // Out-of-range format & deuce rule & non-boolean haptics
  assert.equal(store.updateSettings({
    default_format: 3,
    default_deuce_rule: 0,
    haptics_enabled: true,
    button_map: [0, 1, 2, 3, 4, 5]
  }).ok, false);

  assert.equal(store.updateSettings({
    default_format: 0,
    default_deuce_rule: 2,
    haptics_enabled: true,
    button_map: [0, 1, 2, 3, 4, 5]
  }).ok, false);

  assert.equal(store.updateSettings({
    default_format: 0,
    default_deuce_rule: 0,
    haptics_enabled: 'yes',
    button_map: [0, 1, 2, 3, 4, 5]
  }).ok, false);

  // Store remained untouched
  assert.deepEqual(store.getSettings(), settingsStoreMod.getDefaultSettings());
  assert.equal(store.hasPendingPush(), false);

  // Polarity checks
  assert.equal(settingsStoreMod.mappingCrossesPolarity([0, 1, 2, 3, 4, 5]), false);
  assert.equal(settingsStoreMod.mappingCrossesPolarity([2, 0, 1, 5, 3, 4]), false);
  assert.equal(settingsStoreMod.mappingCrossesPolarity([3, 1, 2, 0, 4, 5]), true);
  assert.equal(settingsStoreMod.mappingCrossesPolarity([3, 4, 5, 0, 1, 2]), true);
});

test('configmessage save_settings and reset_settings push exact AppMessage payload to watch', () => {
  const storage = createMockStorage();
  const matchStore = matchStoreMod.createMatchStore(storage);
  const settingsStore = settingsStoreMod.createSettingsStore(storage);
  const pebble = createMockPebble({ connected: true });
  const handler = syncHandlerMod.createSyncHandler({
    pebble,
    store: matchStore,
    settingsStore
  });

  // Initial get_settings
  let getReply = null;
  handler.handleConfigMessage({ type: 'get_settings' }, (r) => { getReply = r; });
  assert.equal(getReply.ok, true);
  assert.deepEqual(getReply.settings, settingsStoreMod.getDefaultSettings());
  assert.equal(getReply.pending_push, false);

  // Save valid remapped settings
  const custom = {
    default_format: scoring.MatchFormat.OPEN_ENDED,
    default_deuce_rule: scoring.DeuceRule.ADVANTAGE,
    haptics_enabled: false,
    button_map: [3, 1, 2, 0, 4, 5]
  };
  let saveReply = null;
  handler.handleConfigMessage({ type: 'save_settings', settings: custom }, (r) => { saveReply = r; });
  assert.equal(saveReply.ok, true);
  assert.equal(saveReply.pushed, true);
  assert.equal(saveReply.pending_push, false);
  assert.deepEqual(saveReply.settings, custom);

  assert.equal(pebble.sentAppMessages.length, 1);
  assert.deepEqual(pebble.sentAppMessages[0], {
    CFG_FORMAT: 2,
    CFG_DEUCE: 1,
    CFG_HAPTICS: 0,
    CFG_BUTTON_MAP: [3, 1, 2, 0, 4, 5]
  });

  // Invalid save is rejected without sending AppMessage
  let badReply = null;
  handler.handleConfigMessage({
    type: 'save_settings',
    settings: {
      default_format: 0,
      default_deuce_rule: 0,
      haptics_enabled: true,
      button_map: [1, 1, 2, 3, 4, 5]
    }
  }, (r) => { badReply = r; });
  assert.equal(badReply.ok, false);
  assert.equal(pebble.sentAppMessages.length, 1);

  // Reset to defaults pushes canonical defaults
  let resetReply = null;
  handler.handleConfigMessage({ type: 'reset_settings' }, (r) => { resetReply = r; });
  assert.equal(resetReply.ok, true);
  assert.equal(resetReply.pushed, true);
  assert.deepEqual(resetReply.settings, settingsStoreMod.getDefaultSettings());
  assert.equal(pebble.sentAppMessages.length, 2);
  assert.deepEqual(pebble.sentAppMessages[1], {
    CFG_FORMAT: 0,
    CFG_DEUCE: 0,
    CFG_HAPTICS: 1,
    CFG_BUTTON_MAP: [0, 1, 2, 3, 4, 5]
  });
});

test('settings saved while watch is disconnected automatically push when watch connects', () => {
  const storage = createMockStorage();
  const matchStore = matchStoreMod.createMatchStore(storage);
  const settingsStore = settingsStoreMod.createSettingsStore(storage);
  const pebble = createMockPebble({ connected: false });
  const handler = syncHandlerMod.createSyncHandler({
    pebble,
    store: matchStore,
    settingsStore
  });

  const custom = {
    default_format: scoring.MatchFormat.SUPER_TIEBREAK,
    default_deuce_rule: scoring.DeuceRule.ADVANTAGE,
    haptics_enabled: false,
    button_map: [5, 4, 3, 2, 1, 0]
  };

  // Save while watch disconnected -> persisted locally with pending_push=true
  let saveReply = null;
  handler.handleConfigMessage({ type: 'save_settings', settings: custom }, (r) => { saveReply = r; });
  assert.equal(saveReply.ok, true);
  assert.equal(saveReply.pushed, false);
  assert.equal(saveReply.pending_push, true);
  assert.equal(settingsStore.hasPendingPush(), true);

  // Scenario A: pkjs restarts and watch connects on ready -> start() sends PKJS_READY then settings
  const reloadedSettings = settingsStoreMod.createSettingsStore(storage);
  const pebbleReconnect = createMockPebble({ connected: true });
  const handlerReconnect = syncHandlerMod.createSyncHandler({
    pebble: pebbleReconnect,
    store: matchStore,
    settingsStore: reloadedSettings
  });

  handlerReconnect.start();
  assert.equal(pebbleReconnect.sentAppMessages.length, 2);
  assert.deepEqual(pebbleReconnect.sentAppMessages[0], { PKJS_READY: 1 });
  assert.deepEqual(pebbleReconnect.sentAppMessages[1], {
    CFG_FORMAT: 1,
    CFG_DEUCE: 1,
    CFG_HAPTICS: 0,
    CFG_BUTTON_MAP: [5, 4, 3, 2, 1, 0]
  });
  assert.equal(reloadedSettings.hasPendingPush(), false);

  // Scenario B: settings saved while offline, then watch sends WATCH_READY ping
  pebbleReconnect.setConnected(false);
  handlerReconnect.handleConfigMessage({
    type: 'save_settings',
    settings: {
      default_format: 0,
      default_deuce_rule: 1,
      haptics_enabled: true,
      button_map: [1, 0, 2, 3, 4, 5]
    }
  }, () => {});
  assert.equal(reloadedSettings.hasPendingPush(), true);

  pebbleReconnect.setConnected(true);
  const prevCount = pebbleReconnect.sentAppMessages.length;
  handlerReconnect.handleAppMessage({ WATCH_READY: 1 });
  assert.equal(pebbleReconnect.sentAppMessages.length, prevCount + 1);
  assert.deepEqual(pebbleReconnect.sentAppMessages[prevCount], {
    CFG_FORMAT: 0,
    CFG_DEUCE: 1,
    CFG_HAPTICS: 1,
    CFG_BUTTON_MAP: [1, 0, 2, 3, 4, 5]
  });
  assert.equal(reloadedSettings.hasPendingPush(), false);
});
