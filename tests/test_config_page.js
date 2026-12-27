'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const scoring = require('../src/pkjs/scoring');
const matchStoreMod = require('../src/pkjs/match_store');
const settingsStoreMod = require('../src/pkjs/settings_store');
const syncHandlerMod = require('../src/pkjs/sync_handler');

const CONFIG_HTML_PATH = path.join(__dirname, '..', 'config.html');

function createMockStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(String(k)) ? map.get(String(k)) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); }
  };
}

function createFakeElement(id) {
  const listeners = {};
  const classSet = new Set();
  const attrs = {};
  return {
    id,
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    dataset: {},
    classList: {
      add(...cls) { cls.forEach((c) => classSet.add(c)); },
      remove(...cls) { cls.forEach((c) => classSet.delete(c)); },
      toggle(c, force) {
        if (force === undefined) {
          if (classSet.has(c)) classSet.delete(c);
          else classSet.add(c);
        } else if (force) {
          classSet.add(c);
        } else {
          classSet.delete(c);
        }
      },
      contains(c) { return classSet.has(c); }
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k] !== undefined ? attrs[k] : null; },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    dispatchEvent(event) {
      const fns = listeners[event.type] || [];
      fns.forEach((fn) => fn(event));
    },
    click() {
      this.dispatchEvent({ type: 'click', target: this, preventDefault() {} });
    }
  };
}

function mountConfigPage(syncHandler, pebbleHarness) {
  const html = fs.readFileSync(CONFIG_HTML_PATH, 'utf8');
  const scriptMatches = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptMatches.length >= 1, 'config.html must contain an inline <script>');
  const scriptSource = scriptMatches.map((m) => m[1]).join('\n');

  // Collect all element IDs declared in config.html
  const elements = new Map();
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
    elements.set(m[1], createFakeElement(m[1]));
  }

  const readyListeners = [];
  const messageListeners = [];

  const PebbleBridge = {
    readyTargets() { return ['pkjs']; },
    addEventListener(type, cb) {
      if (type === 'ready') {
        readyListeners.push(cb);
        cb({ type: 'ready', target: 'pkjs' });
      } else if (type === 'message') {
        messageListeners.push(cb);
      }
    },
    removeEventListener() {},
    sendMessage(target, payload) {
      if (target !== 'pkjs') {
        return Promise.resolve({ ok: false, error: 'Unsupported target' });
      }
      return new Promise((resolve) => {
        const wirePayload = JSON.parse(JSON.stringify(payload));
        syncHandler.handleConfigMessage(wirePayload, (reply) => resolve(JSON.parse(JSON.stringify(reply))));
      });
    }
  };

  pebbleHarness.onPushToConfig = (msg) => {
    messageListeners.forEach((cb) => cb({ type: 'message', target: 'pkjs', data: msg }));
  };

  const domReadyListeners = [];
  const documentStub = {
    readyState: 'complete',
    getElementById(id) {
      return elements.get(id) || null;
    },
    addEventListener(type, cb) {
      if (type === 'DOMContentLoaded') domReadyListeners.push(cb);
    }
  };

  const sandbox = {
    window: null,
    document: documentStub,
    Pebble: PebbleBridge,
    console,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    Promise,
    setTimeout,
    clearTimeout
  };
  sandbox.window = sandbox;

  vm.runInNewContext(scriptSource, sandbox, { filename: 'config.html' });
  domReadyListeners.forEach((cb) => cb());

  return {
    window: sandbox,
    elements,
    async flushMicrotasks() {
      await new Promise((r) => setTimeout(r, 10));
    }
  };
}

function makeSyncPayload({ matchId, startTs, endTs, format, deuceRule, status, history }) {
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

test('config.html is 100% offline with zero external CDN or network dependencies', () => {
  const html = fs.readFileSync(CONFIG_HTML_PATH, 'utf8');
  assert.doesNotMatch(html, /https?:\/\//i, 'no http:// or https:// URLs allowed');
  assert.doesNotMatch(html, /<script[^>]+src=/i, 'no external script src allowed');
  assert.doesNotMatch(html, /<link[^>]+rel=["']stylesheet["']/i, 'no external stylesheet links allowed');
  assert.doesNotMatch(html, /@import\s+/i, 'no CSS @import allowed');
});

test('config.html renders chronological Match History with W/L and Match Status badges, and opens Match Detail', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = {
    sendAppMessage() {},
    sendConfigMessage(msg) {
      if (pebbleHarness.onPushToConfig) pebbleHarness.onPushToConfig(msg);
    }
  };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;
  // Match 1 (older): Completed 6-0, 6-0 win (24 Me W + 24 Partner W)
  const m1History = [];
  for (let i = 0; i < 48; i += 1) {
    m1History.push(i % 2 === 0 ? O.ME_WINNER : O.PARTNER_WINNER);
  }
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 101,
    startTs: 1700000000,
    endTs: 1700003600,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED,
    history: m1History
  }));

  // Match 2 (middle): Incomplete 1-0 games + 40-40 Ad-In
  const m2History = [
    O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, // Game 1 -> 1-0
    O.ME_WINNER, O.PARTNER_WINNER, O.OPP_UE,            // 40-0
    O.ME_UE, O.PARTNER_UE, O.OPP_WINNER,                // 40-40
    O.ME_WINNER                                         // Ad-In
  ];
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 102,
    startTs: 1700010000,
    endTs: 1700011200,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.ADVANTAGE,
    status: scoring.MatchStatus.INCOMPLETE,
    history: m2History
  }));

  // Match 3 (newest): Open-Ended
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 103,
    startTs: 1700020000,
    endTs: 1700020900,
    format: scoring.MatchFormat.OPEN_ENDED,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.OPEN_ENDED,
    history: [O.PARTNER_WINNER, O.ME_UE, O.OPP_WINNER, O.ME_WINNER]
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  const historyEl = page.elements.get('history-list');
  assert.ok(historyEl, '#history-list element must exist');
  const historyHtml = historyEl.innerHTML;

  // Verify chronological ordering: 103 before 102 before 101
  const idx103 = historyHtml.indexOf('data-match-id="103"');
  const idx102 = historyHtml.indexOf('data-match-id="102"');
  const idx101 = historyHtml.indexOf('data-match-id="101"');
  assert.ok(idx103 >= 0 && idx102 > idx103 && idx101 > idx102, 'matches must be newest-first');

  // Verify status & W/L badges and set scores
  assert.match(historyHtml, /Open-Ended/);
  assert.match(historyHtml, /Incomplete/);
  assert.match(historyHtml, /Completed/);
  assert.match(historyHtml, /WIN/);
  assert.match(historyHtml, /6-0/);

  // Open Match Detail for Match 102 (Advantage match with Ad-In)
  await page.window.PadelCompanion.openMatchDetail(102);
  await page.flushMicrotasks();

  const detailView = page.elements.get('view-detail');
  const historyView = page.elements.get('view-history');
  assert.equal(detailView.hidden, false);
  assert.equal(historyView.hidden, true);

  const detailHtml = page.elements.get('detail-content').innerHTML;
  assert.match(detailHtml, /Incomplete/);
  assert.match(detailHtml, /Advantage/);
  assert.match(detailHtml, /Our Team/);
  assert.match(detailHtml, /Net Differential|Net/);
  assert.match(detailHtml, /Set 1/);
  assert.match(detailHtml, /Ad-In/);
  assert.match(detailHtml, /40-40/);

  // Return to Match History
  page.window.PadelCompanion.showHistory();
  assert.equal(historyView.hidden, false);
  assert.equal(detailView.hidden, true);

  // Live push: a 4th match syncs over AppMessage while config page is open
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 104,
    startTs: 1700030000,
    endTs: 1700030600,
    format: scoring.MatchFormat.SUPER_TIEBREAK,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history: [O.ME_WINNER, O.ME_WINNER]
  }));
  await page.flushMicrotasks();

  assert.match(historyEl.innerHTML, /data-match-id="104"/, 'live matches_updated push refreshes Match History');
});

test('config.html renders empty state and Completed Loss + Super-Tiebreak detail', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = {
    sendAppMessage() {},
    sendConfigMessage(msg) {
      if (pebbleHarness.onPushToConfig) pebbleHarness.onPushToConfig(msg);
    }
  };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();
  assert.match(page.elements.get('history-list').innerHTML, /No Match Records Yet/);

  const O = scoring.PointOutcome;
  // Set 1: 6-0 Us, Set 2: 0-6 Opp, Set 3: Super-Tiebreak 6-10 Opp (Completed Loss)
  const history = [];
  for (let i = 0; i < 24; i += 1) history.push(O.ME_WINNER);
  for (let i = 0; i < 24; i += 1) history.push(O.OPP_WINNER);
  for (let i = 0; i < 6; i += 1) {
    history.push(O.PARTNER_WINNER);
    history.push(O.ME_UE);
  }
  for (let i = 0; i < 4; i += 1) history.push(O.OPP_WINNER);

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 205,
    startTs: 1700040000,
    endTs: 1700043600,
    format: scoring.MatchFormat.SUPER_TIEBREAK,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED,
    history
  }));
  await page.flushMicrotasks();

  const historyHtml = page.elements.get('history-list').innerHTML;
  assert.match(historyHtml, /LOSS/);
  assert.match(historyHtml, /Completed/);
  assert.match(historyHtml, /6-10/);

  await page.window.PadelCompanion.openMatchDetail(205);
  await page.flushMicrotasks();
  const detailHtml = page.elements.get('detail-content').innerHTML;
  assert.match(detailHtml, /Super-Tiebreak/);
  assert.match(detailHtml, /STB 6-10/);
  assert.match(detailHtml, /Set 3/);
});

test('config.html Watch Settings validates 1-to-1 Button Mapping, persists & pushes to watch, and resets to defaults', async () => {
  const storage = createMockStorage();
  const matchStore = matchStoreMod.createMatchStore(storage);
  const settingsStore = settingsStoreMod.createSettingsStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const sentAppMessages = [];
  let watchConnected = true;

  const mockPebble = {
    sendAppMessage(dict, onSuccess, onFailure) {
      sentAppMessages.push(dict);
      if (watchConnected) {
        if (typeof onSuccess === 'function') onSuccess({ data: { transactionId: sentAppMessages.length } });
      } else if (typeof onFailure === 'function') {
        onFailure({ error: { message: 'Disconnected' } });
      }
    },
    sendConfigMessage(msg) {
      if (pebbleHarness.onPushToConfig) pebbleHarness.onPushToConfig(msg);
    }
  };
  const syncHandler = syncHandlerMod.createSyncHandler({
    pebble: mockPebble,
    store: matchStore,
    settingsStore
  });

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  // Switch to Watch Settings tab
  const settingsTabBtn = page.elements.get('btn-tab-settings');
  assert.ok(settingsTabBtn, '#btn-tab-settings button must exist');
  settingsTabBtn.click();
  await page.flushMicrotasks();

  const viewSettings = page.elements.get('view-settings');
  const viewHistory = page.elements.get('view-history');
  assert.equal(viewSettings.hidden, false);
  assert.equal(viewHistory.hidden, true);

  // Loaded defaults into controls
  assert.equal(page.elements.get('cfg-format').value, '0');
  assert.equal(page.elements.get('cfg-deuce').value, '0');
  assert.equal(page.elements.get('cfg-haptics').checked, true);
  for (let i = 0; i < 6; i += 1) {
    assert.equal(page.elements.get('cfg-map-' + i).value, String(i));
  }
  assert.equal(page.elements.get('btn-save-settings').disabled, false);
  assert.equal(page.elements.get('cfg-validation-error').hidden, true);

  // Create a duplicate assignment (both UP Single and UP Double mapped to Partner Winner = 1)
  const map0 = page.elements.get('cfg-map-0');
  map0.value = '1';
  map0.dispatchEvent({ type: 'change', target: map0 });

  assert.equal(page.elements.get('btn-save-settings').disabled, true);
  assert.equal(page.elements.get('cfg-validation-error').hidden, false);
  assert.match(page.elements.get('cfg-validation-error').textContent, /Duplicate|Unmapped/i);

  // Attempting save while invalid sends nothing to watch
  await page.window.PadelCompanion.saveSettings();
  assert.equal(sentAppMessages.length, 0);

  // Fix into valid cross-polarity permutation: swap UP Single (Me W=0) and DOWN Single (Me UE=3)
  map0.value = '3';
  map0.dispatchEvent({ type: 'change', target: map0 });
  const map3 = page.elements.get('cfg-map-3');
  map3.value = '0';
  map3.dispatchEvent({ type: 'change', target: map3 });

  assert.equal(page.elements.get('btn-save-settings').disabled, false);
  assert.equal(page.elements.get('cfg-validation-error').hidden, true);
  assert.equal(page.elements.get('cfg-polarity-note').hidden, false);

  // Update default Match Format, Deuce Rule, and Haptics Off, then Save
  page.elements.get('cfg-format').value = '1';
  page.elements.get('cfg-deuce').value = '1';
  page.elements.get('cfg-haptics').checked = false;

  page.elements.get('btn-save-settings').click();
  await page.flushMicrotasks();

  assert.equal(sentAppMessages.length, 1);
  assert.deepEqual(sentAppMessages[0], {
    CFG_FORMAT: 1,
    CFG_DEUCE: 1,
    CFG_HAPTICS: 0,
    CFG_BUTTON_MAP: [3, 1, 2, 0, 4, 5]
  });
  assert.match(page.elements.get('cfg-sync-status').textContent, /Synced to watch/i);

  // Save while watch is disconnected shows deferred sync notice, then auto-clears on reconnect
  watchConnected = false;
  page.elements.get('cfg-format').value = '2';
  page.elements.get('btn-save-settings').click();
  await page.flushMicrotasks();
  assert.equal(settingsStore.hasPendingPush(), true);
  assert.match(page.elements.get('cfg-sync-status').textContent, /when watch connects|pending/i);

  watchConnected = true;
  syncHandler.handleAppMessage({ WATCH_READY: 1 });
  await page.flushMicrotasks();
  assert.equal(settingsStore.hasPendingPush(), false);
  assert.match(page.elements.get('cfg-sync-status').textContent, /Synced to watch/i);

  // Reset to Defaults restores canonical controls and pushes defaults to watch
  page.elements.get('btn-reset-settings').click();
  await page.flushMicrotasks();

  assert.equal(page.elements.get('cfg-format').value, '0');
  assert.equal(page.elements.get('cfg-deuce').value, '0');
  assert.equal(page.elements.get('cfg-haptics').checked, true);
  for (let i = 0; i < 6; i += 1) {
    assert.equal(page.elements.get('cfg-map-' + i).value, String(i));
  }
  assert.equal(page.elements.get('cfg-polarity-note').hidden, true);
  assert.deepEqual(sentAppMessages[sentAppMessages.length - 1], {
    CFG_FORMAT: 0,
    CFG_DEUCE: 0,
    CFG_HAPTICS: 1,
    CFG_BUTTON_MAP: [0, 1, 2, 3, 4, 5]
  });
});

