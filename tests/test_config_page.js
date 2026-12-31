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

function createFakeElement(id, tagName) {
  const listeners = {};
  const classSet = new Set();
  const attrs = {};
  return {
    id,
    tagName: (tagName || 'DIV').toUpperCase(),
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    files: [],
    style: {},
    dataset: {},
    href: '',
    download: '',
    selected: false,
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
    removeAttribute(k) { delete attrs[k]; },
    focus() {},
    select() { this.selected = true; },
    setSelectionRange() {},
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
    },
    submit() {
      this.dispatchEvent({ type: 'submit', target: this, preventDefault() {} });
    },
    change(newValue) {
      this.value = newValue;
      this.dispatchEvent({ type: 'change', target: this, preventDefault() {} });
    }
  };
}

function mountConfigPage(syncHandler, pebbleHarness, envOptions) {
  const env = envOptions || {};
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
  const sentConfigMessages = [];
  const readyMode = env.readyMode || 'emit-on-listen';

  const PebbleBridge = {
    readyTargets() {
      if (readyMode === 'not-ready') return [];
      return ['pkjs'];
    },
    addEventListener(type, cb) {
      if (type === 'ready') {
        readyListeners.push(cb);
        if (readyMode === 'emit-on-listen') {
          cb({ type: 'ready', target: 'pkjs' });
        }
      } else if (type === 'message') {
        messageListeners.push(cb);
      }
    },
    removeEventListener() {},
    sendMessage(target, payload) {
      sentConfigMessages.push({ target, payload });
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

  const downloads = [];
  const clipboardWrites = [];
  const execCopyCalls = [];
  const blobStore = new Map();
  const revokedUrls = [];
  const scheduledTimers = [];
  let nextBlobId = 1;

  class FakeBlob {
    constructor(parts, options) {
      this.content = parts.join('');
      this.type = options && options.type ? options.type : '';
    }
  }

  const fakeUrl = {
    createObjectURL(blob) {
      const url = 'blob:padel-test-' + (nextBlobId++);
      blobStore.set(url, blob);
      return url;
    },
    revokeObjectURL(url) {
      revokedUrls.push(url);
      blobStore.delete(url);
    }
  };

  const bodyChildren = [];
  const domReadyListeners = [];
  const documentElement = createFakeElement('', 'HTML');
  const localStorageStub = env.localStorage || createMockStorage();
  const documentStub = {
    readyState: 'complete',
    documentElement,
    body: {
      appendChild(el) {
        bodyChildren.push(el);
        return el;
      },
      removeChild(el) {
        const idx = bodyChildren.indexOf(el);
        if (idx >= 0) bodyChildren.splice(idx, 1);
        return el;
      }
    },
    createElement(tag) {
      const el = createFakeElement('', tag);
      if (String(tag).toLowerCase() === 'a') {
        el.click = function () {
          const blob = blobStore.get(el.href);
          downloads.push({
            filename: el.download,
            href: el.href,
            mimeType: blob ? blob.type : '',
            content: blob ? blob.content : ''
          });
        };
      }
      return el;
    },
    execCommand(cmd) {
      if (cmd === 'copy') {
        const ta = bodyChildren.find((c) => c.tagName === 'TEXTAREA');
        if (env.execCommandCopy === false) {
          return false;
        }
        execCopyCalls.push(ta ? ta.value : '');
        return true;
      }
      return false;
    },
    getElementById(id) {
      return elements.get(id) || null;
    },
    addEventListener(type, cb) {
      if (type === 'DOMContentLoaded') domReadyListeners.push(cb);
    }
  };

  let navigatorStub;
  if (env.clipboardMode === 'none') {
    navigatorStub = {};
  } else if (env.clipboardMode === 'reject') {
    navigatorStub = {
      clipboard: {
        writeText() {
          return Promise.reject(new Error('WebView clipboard denied'));
        }
      }
    };
  } else {
    navigatorStub = {
      clipboard: {
        writeText(text) {
          clipboardWrites.push(text);
          return Promise.resolve();
        }
      }
    };
  }

  const sandboxSetTimeout = env.captureTimers
    ? function (fn, delay) {
        const entry = { fn, delay, cleared: false };
        scheduledTimers.push(entry);
        return entry;
      }
    : function (fn, delay) {
        const t = setTimeout(fn, delay);
        if (t && typeof t.unref === 'function') t.unref();
        return t;
      };
  const sandboxClearTimeout = env.captureTimers
    ? function (entry) {
        if (entry) entry.cleared = true;
      }
    : clearTimeout;

  const sandbox = {
    window: null,
    document: documentStub,
    navigator: navigatorStub,
    localStorage: localStorageStub,
    Blob: FakeBlob,
    URL: fakeUrl,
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
    encodeURIComponent,
    setTimeout: sandboxSetTimeout,
    clearTimeout: sandboxClearTimeout
  };
  sandbox.window = sandbox;

  vm.runInNewContext(scriptSource, sandbox, { filename: 'config.html' });
  domReadyListeners.forEach((cb) => cb());

  return {
    window: sandbox,
    documentElement,
    localStorage: localStorageStub,
    elements,
    downloads,
    clipboardWrites,
    execCopyCalls,
    blobStore,
    revokedUrls,
    scheduledTimers,
    sentConfigMessages,
    emitReady(target) {
      readyListeners.forEach((cb) => cb({ type: 'ready', target: target || 'pkjs' }));
    },
    async flushMicrotasks() {
      await new Promise((r) => setTimeout(r, 15));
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
  const scriptMatches = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.equal(scriptMatches.length, 1, 'config.html should contain a single unified <script> module');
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

test('config.html edits and persists Partner, Opponents, court, and notes across companion reload', async () => {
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
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 301,
    startTs: 1700050000,
    endTs: 1700051800,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history: [O.ME_WINNER, O.PARTNER_WINNER, O.ME_UE, O.OPP_WINNER]
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  await page.window.PadelCompanion.openMatchDetail(301);
  await page.flushMicrotasks();

  page.elements.get('meta-partner').value = 'Elena';
  page.elements.get('meta-opponents').value = 'Marco & Luis';
  page.elements.get('meta-court').value = 'Club Central Court 2';
  page.elements.get('meta-notes').value = 'Windy evening, strong volleys';
  page.elements.get('metadata-form').submit();
  await page.flushMicrotasks();

  // Immediately visible in Match Detail
  const detailHtml = page.elements.get('detail-content').innerHTML;
  assert.match(detailHtml, /Elena/);
  assert.match(detailHtml, /Marco &amp; Luis/);
  assert.match(detailHtml, /Club Central Court 2/);
  assert.match(detailHtml, /Windy evening, strong volleys/);

  // Immediately visible in Match History cards
  const historyHtml = page.elements.get('history-list').innerHTML;
  assert.match(historyHtml, /Partner: Elena/);
  assert.match(historyHtml, /vs Marco &amp; Luis/);

  // Simulate full companion + PKJS reload from localStorage
  const reloadedStore = matchStoreMod.createMatchStore(storage);
  const reloadedHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store: reloadedStore });
  const reloadedPage = mountConfigPage(reloadedHandler, pebbleHarness);
  await reloadedPage.flushMicrotasks();

  assert.match(reloadedPage.elements.get('history-list').innerHTML, /Partner: Elena/);
  assert.match(reloadedPage.elements.get('history-list').innerHTML, /vs Marco &amp; Luis/);

  await reloadedPage.window.PadelCompanion.openMatchDetail(301);
  await reloadedPage.flushMicrotasks();
  assert.equal(reloadedPage.elements.get('meta-partner').value, 'Elena');
  assert.equal(reloadedPage.elements.get('meta-opponents').value, 'Marco & Luis');
  assert.equal(reloadedPage.elements.get('meta-court').value, 'Club Central Court 2');
  assert.equal(reloadedPage.elements.get('meta-notes').value, 'Windy evening, strong volleys');
});

test('config.html Aggregate Stats enforces Match Status W/L exclusion, Partner filter, and delete with confirmation', async () => {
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
  // Match 401: Completed WIN with Alex (6-0, 6-0: 24 Me W, 24 Partner W)
  const histWinAlex = [];
  for (let i = 0; i < 48; i += 1) histWinAlex.push(i % 2 === 0 ? O.ME_WINNER : O.PARTNER_WINNER);
  // Match 402: Completed LOSS with Alex (0-6, 0-6: 24 Me UE, 24 Partner UE)
  const histLossAlex = [];
  for (let i = 0; i < 48; i += 1) histLossAlex.push(i % 2 === 0 ? O.ME_UE : O.PARTNER_UE);
  // Match 403: Incomplete with Alex (3 Me W, 1 Partner W, 2 Opp W)
  const histIncAlex = [O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.PARTNER_WINNER, O.OPP_WINNER, O.OPP_WINNER];
  // Match 404: Completed WIN with Sam (6-0, 6-0: 48 Me W)
  const histWinSam = [];
  for (let i = 0; i < 48; i += 1) histWinSam.push(O.ME_WINNER);
  // Match 405: Open-Ended untagged (4 Me W, 2 Partner UE, 4 Opp UE)
  const histOpen = [
    O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.ME_WINNER,
    O.PARTNER_UE, O.PARTNER_UE,
    O.OPP_UE, O.OPP_UE, O.OPP_UE, O.OPP_UE
  ];

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 401, startTs: 1700060000, endTs: 1700063600,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED, history: histWinAlex
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 402, startTs: 1700070000, endTs: 1700073600,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED, history: histLossAlex
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 403, startTs: 1700080000, endTs: 1700081200,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE, history: histIncAlex
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 404, startTs: 1700090000, endTs: 1700093600,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED, history: histWinSam
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 405, startTs: 1700100000, endTs: 1700101200,
    format: scoring.MatchFormat.OPEN_ENDED, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.OPEN_ENDED, history: histOpen
  }));

  store.updateMatchMetadata(401, { partner: 'Alex' });
  store.updateMatchMetadata(402, { partner: 'Alex' });
  store.updateMatchMetadata(403, { partner: 'Alex' });
  store.updateMatchMetadata(404, { partner: 'Sam' });

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  // Switch to Aggregate Stats tab
  page.elements.get('tab-stats').click();
  await page.flushMicrotasks();

  assert.equal(page.elements.get('view-stats').hidden, false);
  assert.equal(page.elements.get('view-history').hidden, true);

  // All Partners: 2W-1L = 66.7% (Completed only), averages across all 5 matches (Our Team: 20.8 W, 10.0 UE, +10.8 Net)
  let statsHtml = page.elements.get('stats-content').innerHTML;
  assert.match(statsHtml, /66\.7%/);
  assert.match(statsHtml, /2W\s*-\s*1L/);
  assert.match(statsHtml, /3 Completed/);
  assert.match(statsHtml, /1 Incomplete/);
  assert.match(statsHtml, /1 Open-Ended/);
  assert.match(statsHtml, /20\.8/);
  assert.match(statsHtml, /10\.0/);
  assert.match(statsHtml, /\+10\.8/);

  // Partner dropdown contains All Partners, Alex, and Sam
  const filterEl = page.elements.get('stats-partner-filter');
  assert.match(filterEl.innerHTML, /All Partners/);
  assert.match(filterEl.innerHTML, /value="Alex"/);
  assert.match(filterEl.innerHTML, /value="Sam"/);

  // Filter by Alex: 1W-1L = 50.0% (2 Completed, 1 Incomplete), Our Team avg 17.3 W, 16.0 UE, +1.3 Net
  filterEl.change('Alex');
  await page.flushMicrotasks();

  statsHtml = page.elements.get('stats-content').innerHTML;
  assert.match(statsHtml, /50\.0%/);
  assert.match(statsHtml, /1W\s*-\s*1L/);
  assert.match(statsHtml, /2 Completed/);
  assert.match(statsHtml, /1 Incomplete/);
  assert.match(statsHtml, /17\.3/);
  assert.match(statsHtml, /16\.0/);
  assert.match(statsHtml, /\+1\.3/);

  // Return to All Partners
  filterEl.change('');
  await page.flushMicrotasks();
  assert.match(page.elements.get('stats-content').innerHTML, /66\.7%/);

  // Delete Match 402 (Alex's Completed LOSS) with confirmation
  await page.window.PadelCompanion.openMatchDetail(402);
  await page.flushMicrotasks();

  const confirmBox = page.elements.get('delete-confirm-box');
  assert.equal(confirmBox.hidden, true, 'confirmation prompt hidden before clicking Delete');

  page.elements.get('btn-delete-match').click();
  assert.equal(confirmBox.hidden, false, 'clicking Delete reveals confirmation prompt');
  assert.equal(store.count(), 5, 'match must NOT be deleted before confirmation');

  // Cancel keeps match intact
  page.elements.get('btn-cancel-delete').click();
  assert.equal(confirmBox.hidden, true);
  assert.equal(store.count(), 5);

  // Confirm delete permanently removes Match 402
  page.elements.get('btn-delete-match').click();
  page.elements.get('btn-confirm-delete').click();
  await page.flushMicrotasks();

  assert.equal(page.elements.get('view-history').hidden, false);
  assert.doesNotMatch(page.elements.get('history-list').innerHTML, /data-match-id="402"/);

  // Verify permanent deletion in localStorage after reload
  const verifyStore = matchStoreMod.createMatchStore(storage);
  assert.equal(verifyStore.count(), 4);
  assert.equal(verifyStore.getMatch(402), null);

  // Aggregate Stats refreshed: now 2W-0L = 100.0%
  page.elements.get('tab-stats').click();
  await page.flushMicrotasks();
  statsHtml = page.elements.get('stats-content').innerHTML;
  assert.match(statsHtml, /100\.0%/);
  assert.match(statsHtml, /2W\s*-\s*0L/);

  // Filter by Sam, then delete Sam's only match (404) -> Partner filter resets cleanly to All Partners
  page.elements.get('stats-partner-filter').change('Sam');
  await page.flushMicrotasks();
  assert.equal(page.window.PadelCompanion.getState().selectedPartner, 'Sam');

  await page.window.PadelCompanion.openMatchDetail(404);
  await page.flushMicrotasks();
  page.elements.get('btn-delete-match').click();
  page.elements.get('btn-confirm-delete').click();
  await page.flushMicrotasks();

  assert.equal(page.window.PadelCompanion.getState().selectedPartner, '');
  assert.doesNotMatch(page.elements.get('stats-partner-filter').innerHTML, /value="Sam"/);
});

test('config.html Aggregate Stats shows -- win rate with averages when no Completed matches exist', async () => {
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
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 501, startTs: 1700110000, endTs: 1700111000,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE, history: [O.ME_WINNER, O.ME_WINNER, O.ME_UE]
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 502, startTs: 1700120000, endTs: 1700121000,
    format: scoring.MatchFormat.OPEN_ENDED, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.OPEN_ENDED, history: [O.PARTNER_WINNER, O.PARTNER_WINNER, O.PARTNER_WINNER, O.PARTNER_UE]
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  page.elements.get('tab-stats').click();
  await page.flushMicrotasks();

  const statsHtml = page.elements.get('stats-content').innerHTML;
  assert.match(statsHtml, /No Completed matches/);
  assert.match(statsHtml, /0 Completed/);
  assert.match(statsHtml, /1 Incomplete/);
  assert.match(statsHtml, /1 Open-Ended/);
  assert.match(statsHtml, /2\.5/); // Our Team avg winners across 2 matches
  assert.match(statsHtml, /\+1\.5/); // Our Team avg net diff across 2 matches
});

test('config.html Backup & Restore JSON export -> wipe -> paste & file restore round-trip refreshes History and Aggregate Stats', async () => {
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
  const winHist = [];
  for (let i = 0; i < 48; i += 1) winHist.push(i % 2 === 0 ? O.ME_WINNER : O.PARTNER_WINNER);

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 601, startTs: 1700200000, endTs: 1700203600,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED, history: winHist
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 602, startTs: 1700210000, endTs: 1700211200,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.ADVANTAGE,
    status: scoring.MatchStatus.INCOMPLETE, history: [O.ME_WINNER, O.ME_UE, O.OPP_UE, O.PARTNER_WINNER]
  }));
  store.updateMatchMetadata(601, {
    partner: 'Elena',
    opponents: 'Marco & Luis',
    court: 'Club Court 1',
    notes: 'Solid serves\nGreat bandeja'
  });
  store.updateMatchMetadata(602, {
    partner: 'Alex',
    opponents: 'Diego & Pablo',
    court: 'Outdoor 3',
    notes: 'Rain stopped play'
  });

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  // Navigate to Backup & Restore tab
  page.elements.get('tab-backup').click();
  await page.flushMicrotasks();
  assert.equal(page.elements.get('view-backup').hidden, false);
  assert.equal(page.elements.get('view-history').hidden, true);

  // Download JSON backup
  page.elements.get('btn-download-json').click();
  await page.flushMicrotasks();
  assert.equal(page.downloads.length, 1);
  assert.match(page.downloads[0].filename, /^padel-stats-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const downloadedJson = page.downloads[0].content;
  const parsedExport = JSON.parse(downloadedJson);
  assert.equal(parsedExport.schema_version, 1);
  assert.equal(parsedExport.matches.length, 2);
  assert.equal(parsedExport.matches[0].points.length, 4); // newest first (602)

  // Copy JSON backup via navigator.clipboard
  page.elements.get('btn-copy-json').click();
  await page.flushMicrotasks();
  assert.equal(page.clipboardWrites.length, 1);
  assert.equal(JSON.parse(page.clipboardWrites[0]).matches.length, 2);

  // Wipe localStorage completely and mount a fresh companion instance
  storage.clear();
  const wipedStore = matchStoreMod.createMatchStore(storage);
  assert.equal(wipedStore.count(), 0);
  const wipedHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store: wipedStore });
  const freshPage = mountConfigPage(wipedHandler, pebbleHarness);
  await freshPage.flushMicrotasks();
  assert.match(freshPage.elements.get('history-list').innerHTML, /No Match Records Yet/);

  // Restore via Paste JSON to Restore
  freshPage.elements.get('tab-backup').click();
  await freshPage.flushMicrotasks();
  freshPage.elements.get('input-paste-json').value = page.clipboardWrites[0];
  freshPage.elements.get('btn-restore-paste').click();
  await freshPage.flushMicrotasks();

  const importStatusEl = freshPage.elements.get('backup-import-status');
  assert.match(importStatusEl.textContent, /2/);
  assert.equal(importStatusEl.classList.contains('is-error'), false);

  // Match History & Aggregate Stats must be refreshed immediately
  assert.match(freshPage.elements.get('history-list').innerHTML, /data-match-id="601"/);
  assert.match(freshPage.elements.get('history-list').innerHTML, /Partner: Elena/);
  assert.match(freshPage.elements.get('history-list').innerHTML, /data-match-id="602"/);
  assert.match(freshPage.elements.get('stats-content').innerHTML, /100\.0%/);
  assert.match(freshPage.elements.get('stats-content').innerHTML, /1W\s*-\s*0L/);
  assert.match(freshPage.elements.get('stats-partner-filter').innerHTML, /value="Elena"/);
  assert.match(freshPage.elements.get('stats-partner-filter').innerHTML, /value="Alex"/);

  // Wipe again and restore via JSON File Upload
  storage.clear();
  const wipedStore2 = matchStoreMod.createMatchStore(storage);
  const wipedHandler2 = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store: wipedStore2 });
  const filePage = mountConfigPage(wipedHandler2, pebbleHarness);
  await filePage.flushMicrotasks();

  const fileInput = filePage.elements.get('input-import-file');
  fileInput.files = [{
    name: 'backup.json',
    text: async () => downloadedJson
  }];
  fileInput.dispatchEvent({ type: 'change', target: fileInput, preventDefault() {} });
  await filePage.flushMicrotasks();

  assert.equal(wipedStore2.count(), 2);
  assert.equal(wipedStore2.getMatch(601).notes, 'Solid serves\nGreat bandeja');
  assert.match(filePage.elements.get('history-list').innerHTML, /data-match-id="601"/);
  assert.match(filePage.elements.get('stats-content').innerHTML, /100\.0%/);
});

test('config.html Backup & Restore performs duplicate-safe merge and rejects malformed JSON without mutating localStorage', async () => {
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
  const winHist = [];
  for (let i = 0; i < 48; i += 1) winHist.push(O.ME_WINNER);
  const lossHist = [];
  for (let i = 0; i < 48; i += 1) lossHist.push(O.OPP_WINNER);

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 701, startTs: 1700300000, endTs: 1700303600,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED, history: winHist
  }));
  store.updateMatchMetadata(701, { partner: 'OriginalPartner' });

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();
  page.elements.get('tab-backup').click();
  await page.flushMicrotasks();

  // Merge payload: duplicate 701 (attempted overwrite) + new 702 (Completed LOSS)
  const mergeJson = JSON.stringify({
    app: 'padel-stats',
    schema_version: 1,
    matches: [
      {
        match_id: 701,
        start_timestamp: 1700300000,
        end_timestamp: 1700303600,
        format: scoring.MatchFormat.BEST_OF_3,
        deuce_rule: scoring.DeuceRule.GOLDEN_POINT,
        status: scoring.MatchStatus.COMPLETED,
        history_len: 48,
        packed_history: scoring.packHistory(winHist),
        partner: 'OverwrittenPartner'
      },
      {
        match_id: 702,
        start_timestamp: 1700310000,
        end_timestamp: 1700313600,
        format: scoring.MatchFormat.BEST_OF_3,
        deuce_rule: scoring.DeuceRule.GOLDEN_POINT,
        status: scoring.MatchStatus.COMPLETED,
        history_len: 48,
        packed_history: scoring.packHistory(lossHist),
        partner: 'Sam'
      }
    ]
  });

  page.elements.get('input-paste-json').value = mergeJson;
  page.elements.get('btn-restore-paste').click();
  await page.flushMicrotasks();

  assert.equal(store.count(), 2);
  assert.equal(store.getMatch(701).partner, 'OriginalPartner');
  assert.equal(store.getMatch(702).partner, 'Sam');
  assert.match(page.elements.get('backup-import-status').textContent, /1.*imported|Restored 1/i);
  assert.match(page.elements.get('backup-import-status').textContent, /1.*skip|duplicate/i);
  // Aggregate Stats refreshed immediately: 1W-1L = 50.0%
  assert.match(page.elements.get('stats-content').innerHTML, /50\.0%/);
  assert.match(page.elements.get('stats-content').innerHTML, /1W\s*-\s*1L/);

  // Snapshot localStorage and test malformed JSON rejection
  const snapshotBefore = storage.getItem(matchStoreMod.STORAGE_KEY);

  page.elements.get('input-paste-json').value = '{broken json!!!';
  page.elements.get('btn-restore-paste').click();
  await page.flushMicrotasks();

  const statusEl = page.elements.get('backup-import-status');
  assert.equal(statusEl.classList.contains('is-error'), true);
  assert.match(statusEl.textContent, /invalid json/i);
  assert.equal(storage.getItem(matchStoreMod.STORAGE_KEY), snapshotBefore);

  // Schema-invalid JSON rejection
  page.elements.get('input-paste-json').value = JSON.stringify({
    app: 'padel-stats',
    schema_version: 1,
    matches: [{ match_id: 0 }]
  });
  page.elements.get('btn-restore-paste').click();
  await page.flushMicrotasks();

  assert.equal(statusEl.classList.contains('is-error'), true);
  assert.match(statusEl.textContent, /match_id/i);
  assert.equal(storage.getItem(matchStoreMod.STORAGE_KEY), snapshotBefore);
});

test('config.html CSV export (download + copy) and WebView clipboard fallbacks work cleanly', async () => {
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
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 801, startTs: 1700400000, endTs: 1700401800,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE, history: [O.ME_WINNER, O.PARTNER_WINNER, O.ME_UE]
  }));
  store.updateMatchMetadata(801, {
    partner: 'Alex, Sr.',
    opponents: 'Marco "Ace" & Luis',
    notes: 'Line 1\nLine 2, strong net'
  });

  // 1) WebView where navigator.clipboard is unavailable -> execCommand('copy') fallback succeeds
  const pageFallback = mountConfigPage(syncHandler, pebbleHarness, {
    clipboardMode: 'none',
    execCommandCopy: true
  });
  await pageFallback.flushMicrotasks();
  pageFallback.elements.get('tab-backup').click();
  await pageFallback.flushMicrotasks();

  pageFallback.elements.get('btn-download-csv').click();
  await pageFallback.flushMicrotasks();
  assert.equal(pageFallback.downloads.length, 1);
  assert.match(pageFallback.downloads[0].filename, /^padel-stats-matches-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.ok(pageFallback.downloads[0].content.includes('"Alex, Sr."'));
  assert.ok(pageFallback.downloads[0].content.includes('"Marco ""Ace"" & Luis"'));
  assert.ok(pageFallback.downloads[0].content.includes('"Line 1\nLine 2, strong net"'));

  pageFallback.elements.get('btn-copy-csv').click();
  await pageFallback.flushMicrotasks();
  assert.equal(pageFallback.execCopyCalls.length, 1);
  assert.equal(pageFallback.execCopyCalls[0], pageFallback.downloads[0].content);

  // 2) Strict WebView where BOTH navigator.clipboard rejects AND execCommand fails -> manual copy textarea revealed
  const pageStrict = mountConfigPage(syncHandler, pebbleHarness, {
    clipboardMode: 'reject',
    execCommandCopy: false
  });
  await pageStrict.flushMicrotasks();
  pageStrict.elements.get('tab-backup').click();
  await pageStrict.flushMicrotasks();

  pageStrict.elements.get('btn-copy-json').click();
  await pageStrict.flushMicrotasks();
  const manualBox = pageStrict.elements.get('backup-manual-copy-box');
  const manualTa = pageStrict.elements.get('backup-manual-copy');
  assert.equal(manualBox.hidden, false);
  assert.equal(JSON.parse(manualTa.value).matches[0].match_id, 801);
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
  const settingsTabBtn = page.elements.get('tab-settings');
  assert.ok(settingsTabBtn, '#tab-settings button must exist');
  settingsTabBtn.click();
  await page.flushMicrotasks();

  const viewSettings = page.elements.get('view-settings');
  const viewHistory = page.elements.get('view-history');
  const viewStats = page.elements.get('view-stats');
  assert.equal(viewSettings.hidden, false);
  assert.equal(viewHistory.hidden, true);
  assert.equal(viewStats.hidden, true);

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

test('config.html checks Pebble.readyTargets() on init without double-initializing', async () => {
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
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 901, startTs: 1700500000, endTs: 1700500600,
    format: scoring.MatchFormat.SUPER_TIEBREAK, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE, history: [O.ME_WINNER]
  }));

  // Case 1: pkjs is already in readyTargets() and addEventListener('ready') does NOT retroactively emit
  const pageAlreadyReady = mountConfigPage(syncHandler, pebbleHarness, { readyMode: 'already-ready-no-emit' });
  await pageAlreadyReady.flushMicrotasks();

  const getMatchesCalls1 = pageAlreadyReady.sentConfigMessages.filter((m) => m.payload.type === 'get_matches');
  assert.equal(getMatchesCalls1.length, 1, 'should load Match History once via readyTargets()');
  assert.match(pageAlreadyReady.elements.get('history-list').innerHTML, /data-match-id="901"/);

  // If a late ready event also fires later, it must NOT double-fetch
  pageAlreadyReady.emitReady('pkjs');
  await pageAlreadyReady.flushMicrotasks();
  assert.equal(
    pageAlreadyReady.sentConfigMessages.filter((m) => m.payload.type === 'get_matches').length,
    1,
    'late ready event after readyTargets() init must not double-fetch'
  );

  // Case 2: both addEventListener('ready') emits AND readyTargets() contains 'pkjs' -> still only 1 fetch
  const pageEmitAndReady = mountConfigPage(syncHandler, pebbleHarness, { readyMode: 'emit-on-listen' });
  await pageEmitAndReady.flushMicrotasks();
  assert.equal(
    pageEmitAndReady.sentConfigMessages.filter((m) => m.payload.type === 'get_matches').length,
    1,
    'emit-on-listen + readyTargets() must not double-fetch'
  );
});

test('config.html defers URL.revokeObjectURL by 1000ms after file download click', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const page = mountConfigPage(syncHandler, pebbleHarness, { captureTimers: true });
  await page.flushMicrotasks();

  page.elements.get('tab-backup').click();
  await page.flushMicrotasks();
  page.elements.get('btn-download-json').click();
  await page.flushMicrotasks();

  assert.equal(page.downloads.length, 1);
  const blobUrl = page.downloads[0].href;
  assert.ok(blobUrl.startsWith('blob:'));
  assert.equal(page.revokedUrls.length, 0, 'blob URL must NOT be revoked synchronously after click');
  assert.equal(page.blobStore.has(blobUrl), true, 'blob URL must remain alive immediately after click');

  const revokeTimer = page.scheduledTimers.find((t) => t.delay === 1000);
  assert.ok(revokeTimer, 'URL.revokeObjectURL must be deferred with setTimeout(..., 1000)');
  revokeTimer.fn();
  assert.deepEqual(page.revokedUrls, [blobUrl]);
  assert.equal(page.blobStore.has(blobUrl), false);
});

test('config.html uses canonical Glossary labels, renders TB chip in History, and updates status text on Watch Settings tab', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const settingsStore = settingsStoreMod.createSettingsStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store, settingsStore });

  const O = scoring.PointOutcome;
  // Build a 6-6 set won 7-6 in a Tiebreak using all 6 Point Outcomes
  const history = [
    O.ME_WINNER, O.PARTNER_WINNER, O.OPP_UE, O.ME_WINNER,     // 1-0
    O.ME_UE, O.PARTNER_UE, O.OPP_WINNER, O.OPP_WINNER         // 1-1
  ];
  for (let g = 0; g < 5; g += 1) {
    for (let p = 0; p < 4; p += 1) history.push(O.ME_WINNER);
    for (let p = 0; p < 4; p += 1) history.push(O.OPP_WINNER);
  }
  for (let p = 0; p < 7; p += 1) history.push(O.ME_WINNER);

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 950, startTs: 1700600000, endTs: 1700603600,
    format: scoring.MatchFormat.SUPER_TIEBREAK, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE, history
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  const historyHtml = page.elements.get('history-list').innerHTML;
  assert.match(historyHtml, /Best of 3 \(Super-Tiebreak\)/, 'canonical Super-Tiebreak format label required');
  assert.doesNotMatch(historyHtml, /Super-TB/, 'avoided Super-TB abbreviation must not appear');
  assert.match(historyHtml, /7-6<small>TB<\/small>/, 'Match History must render TB chip for 7-6 tiebreak set');

  await page.window.PadelCompanion.openMatchDetail(950);
  await page.flushMicrotasks();
  const detailHtml = page.elements.get('detail-content').innerHTML;
  assert.match(detailHtml, /Me Winner/);
  assert.match(detailHtml, /Partner Winner/);
  assert.match(detailHtml, /Opponents Unforced Error/);
  assert.match(detailHtml, /Me Unforced Error/);
  assert.match(detailHtml, /Partner Unforced Error/);
  assert.match(detailHtml, /Opponents Winner/);
  assert.doesNotMatch(detailHtml, />Opp UE</);
  assert.doesNotMatch(detailHtml, />Opp W</);
  assert.doesNotMatch(detailHtml, />Me UE</);
  assert.doesNotMatch(detailHtml, />Partner UE</);

  // Dynamically populated Button Mapping select options
  const map0Html = page.elements.get('cfg-map-0').innerHTML;
  assert.match(map0Html, /Me Winner \(\+ Won\)/);
  assert.match(map0Html, /Opponents Unforced Error \(\+ Won\)/);
  assert.match(map0Html, /Opponents Winner \(- Lost\)/);

  // Switching to Watch Settings tab updates #status-text
  page.elements.get('tab-settings').click();
  await page.flushMicrotasks();
  assert.equal(page.elements.get('status-text').textContent, 'Watch Settings');
});

test('config.html supports automatic prefers-color-scheme light/dark themes and persists manual override', async () => {
  const html = fs.readFileSync(CONFIG_HTML_PATH, 'utf8');
  assert.match(html, /<meta\s+name="color-scheme"\s+content="light dark"/i);
  assert.match(html, /@media\s*\(prefers-color-scheme:\s*dark\)/i);

  const storage = createMockStorage();
  const pageStorage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const settingsStore = settingsStoreMod.createSettingsStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store, settingsStore });

  // Defaults to auto (no data-theme attribute)
  const page = mountConfigPage(syncHandler, pebbleHarness, { localStorage: pageStorage });
  await page.flushMicrotasks();
  assert.equal(page.window.PadelCompanion.getTheme(), 'auto');
  assert.equal(page.documentElement.getAttribute('data-theme'), null);
  assert.equal(page.elements.get('cfg-theme').value, 'auto');

  // Switch to light via the settings dropdown
  page.elements.get('cfg-theme').change('light');
  assert.equal(page.window.PadelCompanion.getTheme(), 'light');
  assert.equal(page.documentElement.getAttribute('data-theme'), 'light');

  // Switch to dark and verify it persists across remounts
  page.elements.get('cfg-theme').change('dark');
  assert.equal(page.window.PadelCompanion.getTheme(), 'dark');
  assert.equal(page.documentElement.getAttribute('data-theme'), 'dark');

  const remounted = mountConfigPage(syncHandler, pebbleHarness, { localStorage: pageStorage });
  await remounted.flushMicrotasks();
  assert.equal(remounted.window.PadelCompanion.getTheme(), 'dark');
  assert.equal(remounted.documentElement.getAttribute('data-theme'), 'dark');
  assert.equal(remounted.elements.get('cfg-theme').value, 'dark');

  // Returning to auto clears data-theme so system prefers-color-scheme takes over
  remounted.elements.get('cfg-theme').change('auto');
  assert.equal(remounted.window.PadelCompanion.getTheme(), 'auto');
  assert.equal(remounted.documentElement.getAttribute('data-theme'), null);
});

test('config.html renders signed Opponents Net Differential in Match Detail overall, Per-Set, and Aggregate Stats tables', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;
  // Match 1101:
  // Set 1: 6-0 Us, with 2 Opp Winners and 0 Opp UE -> Opponents Net Differential = +2 (net-pos)
  //   Game 1: 2 Opp W then 4 Me W -> 1-0
  //   Games 2-6: 20 Me W -> 6-0
  // Set 2: 1-0 Us, with 1 Opp Winner and 4 Opp UE -> Opponents Net Differential = -3 (net-neg)
  //   Game 1: 1 Opp W + 4 Opp UE -> 1-0
  // Overall: 3 Opp W, 4 Opp UE -> Opponents Net Differential = -1 (net-neg)
  const history1 = [
    O.OPP_WINNER, O.OPP_WINNER,
    O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.ME_WINNER
  ];
  for (let i = 0; i < 20; i += 1) history1.push(O.ME_WINNER);
  history1.push(O.OPP_WINNER, O.OPP_UE, O.OPP_UE, O.OPP_UE, O.OPP_UE);

  // Match 1102: 1 Opp W, 1 Opp UE -> Opponents Net Differential = 0 (net-zero)
  const history2 = [O.OPP_WINNER, O.OPP_UE];

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1101,
    startTs: 1700700000,
    endTs: 1700702400,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history: history1
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1102,
    startTs: 1700710000,
    endTs: 1700710600,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history: history2
  }));
  store.updateMatchMetadata(1101, { partner: 'Alex' });
  store.updateMatchMetadata(1102, { partner: 'Sam' });

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  // Match Detail for 1101: Overall (-1), Set 1 (+2), Set 2 (-3)
  await page.window.PadelCompanion.openMatchDetail(1101);
  await page.flushMicrotasks();
  const detailHtml1 = page.elements.get('detail-content').innerHTML;
  const oppRows1 = [...detailHtml1.matchAll(/<tr><td>Opponents<\/td>[\s\S]*?<\/tr>/g)].map((m) => m[0]);
  assert.equal(oppRows1.length, 3, 'should have Opponents row in Overall + Set 1 + Set 2 tables');
  assert.match(oppRows1[0], /<td class="net-neg">-1<\/td>/, 'Overall Opponents Net Differential must be -1 with net-neg');
  assert.match(oppRows1[1], /<td class="net-pos">\+2<\/td>/, 'Set 1 Opponents Net Differential must be +2 with net-pos');
  assert.match(oppRows1[2], /<td class="net-neg">-3<\/td>/, 'Set 2 Opponents Net Differential must be -3 with net-neg');
  for (const row of oppRows1) {
    assert.doesNotMatch(row, />--</, 'Opponents Net Differential must not render -- placeholder');
  }

  // Match Detail for 1102: Neutral 0 (net-zero)
  await page.window.PadelCompanion.openMatchDetail(1102);
  await page.flushMicrotasks();
  const detailHtml2 = page.elements.get('detail-content').innerHTML;
  const oppRows2 = [...detailHtml2.matchAll(/<tr><td>Opponents<\/td>[\s\S]*?<\/tr>/g)].map((m) => m[0]);
  assert.equal(oppRows2.length, 2, 'should have Opponents row in Overall + Set 1 tables');
  assert.match(oppRows2[0], /<td class="net-zero">0<\/td>/, 'Neutral Opponents Net Differential must be 0 with net-zero');
  assert.match(oppRows2[1], /<td class="net-zero">0<\/td>/);

  // Aggregate Stats: All Partners avg Opponents Net Differential = (-1 + 0) / 2 = -0.5 (net-neg)
  page.elements.get('tab-stats').click();
  await page.flushMicrotasks();
  const statsAllHtml = page.elements.get('stats-content').innerHTML;
  const statsOppRowAll = statsAllHtml.match(/<tr><td>Opponents<\/td>[\s\S]*?<\/tr>/);
  assert.ok(statsOppRowAll, 'Aggregate Stats must include Opponents row');
  assert.match(statsOppRowAll[0], /<td class="net-neg">-0\.5<\/td>/);
  assert.doesNotMatch(statsOppRowAll[0], />--</);

  // Aggregate Stats filtered by Sam: avg Opponents Net Differential = 0.0 (net-zero)
  page.elements.get('stats-partner-filter').change('Sam');
  await page.flushMicrotasks();
  const statsSamHtml = page.elements.get('stats-content').innerHTML;
  const statsOppRowSam = statsSamHtml.match(/<tr><td>Opponents<\/td>[\s\S]*?<\/tr>/);
  assert.ok(statsOppRowSam);
  assert.match(statsOppRowSam[0], /<td class="net-zero">0\.0<\/td>/);
});

test('config.html displays formatted Match Duration in Match Detail header when valid and omits it when absent or zero-length', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;
  const cases = [
    { matchId: 1201, startTs: 1700800000, endTs: 1700804500, expected: /Duration:\s*1h 15m/ },
    { matchId: 1202, startTs: 1700810000, endTs: 1700813600, expected: /Duration:\s*1h(?!\s*\d)/ },
    { matchId: 1203, startTs: 1700820000, endTs: 1700821200, expected: /Duration:\s*20m/ },
    { matchId: 1204, startTs: 1700830000, endTs: 1700830045, expected: /Duration:\s*45s/ },
    { matchId: 1205, startTs: 0, endTs: 1700840000, expected: null },
    { matchId: 1206, startTs: 1700850000, endTs: 1700850000, expected: null },
    { matchId: 1207, startTs: 1700860500, endTs: 1700860000, expected: null }
  ];

  for (const c of cases) {
    syncHandler.handleAppMessage(makeSyncPayload({
      matchId: c.matchId,
      startTs: c.startTs,
      endTs: c.endTs,
      format: scoring.MatchFormat.BEST_OF_3,
      deuceRule: scoring.DeuceRule.GOLDEN_POINT,
      status: scoring.MatchStatus.INCOMPLETE,
      history: [O.ME_WINNER, O.PARTNER_WINNER]
    }));
  }

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  for (const c of cases) {
    await page.window.PadelCompanion.openMatchDetail(c.matchId);
    await page.flushMicrotasks();
    const detailHtml = page.elements.get('detail-content').innerHTML;
    if (c.expected) {
      assert.match(detailHtml, c.expected, `match ${c.matchId} should render formatted Match Duration`);
    } else {
      assert.doesNotMatch(detailHtml, /Duration:/, `match ${c.matchId} should omit Match Duration cleanly`);
    }
  }
});

test('config.html wraps Score Progression in a collapsed-by-default <details> disclosure and exports expanded CSV columns', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;
  // 2-set match: Set 1 6-0 Us (24 pts), Set 2 Game 1 with Opp Winner + Opp UE (2 pts)
  const history = [];
  for (let i = 0; i < 24; i += 1) history.push(O.ME_WINNER);
  history.push(O.OPP_WINNER, O.OPP_UE, O.OPP_UE);

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1301,
    startTs: 1700900000,
    endTs: 1700901800,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1302,
    startTs: 0,
    endTs: 1700910000,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history: [O.OPP_WINNER, O.OPP_WINNER]
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  await page.window.PadelCompanion.openMatchDetail(1301);
  await page.flushMicrotasks();

  const detailHtml = page.elements.get('detail-content').innerHTML;
  const detailsMatch = detailHtml.match(/<details\b([^>]*)>([\s\S]*?)<\/details>/i);
  assert.ok(detailsMatch, 'Score Progression must be wrapped inside a <details> disclosure');

  const detailsAttrs = detailsMatch[1];
  const detailsBody = detailsMatch[2];
  assert.doesNotMatch(detailsAttrs, /\bopen\b/i, '<details> disclosure must be collapsed by default (no open attribute)');
  assert.match(detailsBody, /<summary\b[^>]*>[\s\S]*Score Progression[\s\S]*<\/summary>/i, 'disclosure must have a <summary> labeled Score Progression');
  assert.match(detailsBody, /Set 1 Progression/, 'Set 1 progression must be inside <details>');
  assert.match(detailsBody, /Set 2 Progression/, 'Set 2 progression must be inside <details>');
  assert.match(detailsBody, /Game 1/, 'Game headers must be inside <details>');
  assert.match(detailsBody, /point-pill/, 'Point pills must be inside <details>');
  assert.match(detailsBody, /#1<\/span>/, 'first point pill must be inside <details>');
  assert.match(detailsBody, /#27<\/span>/, 'last point pill must be inside <details>');

  // End-to-end CSV export includes opponents_net_differential and duration_seconds
  await page.window.PadelCompanion.downloadCsvExport();
  await page.flushMicrotasks();
  assert.equal(page.downloads.length, 1);
  const csvContent = page.downloads[0].content;
  const lines = csvContent.trim().split('\r\n');
  assert.match(lines[0], /,notes,opponents_net_differential,duration_seconds$/);
  // Match 1302 is newer (endTs 1700910000): 2 Opp W, 0 Opp UE -> +2, missing start_timestamp -> blank duration
  assert.match(lines[1], /^1302,.*,2,$/);
  // Match 1301 is older (endTs 1700901800): 1 Opp W, 2 Opp UE -> -1, duration 1800s
  assert.match(lines[2], /^1301,.*,-1,1800$/);
});

test('config.html renders Efficiency Profile Quadrant inline SVG with tactical zones, status markers, theme variables, and Partner filter scoping', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;

  // Match 1401: Completed WIN with Alex (high Winner %, low Unforced Error % -> Aggressive)
  const histWin = [];
  for (let i = 0; i < 36; i += 1) histWin.push(O.ME_WINNER);
  for (let i = 0; i < 12; i += 1) histWin.push(O.OPP_UE);

  // Match 1402: Completed LOSS with Alex (low Winner %, high Unforced Error % -> Slump)
  const histLoss = [];
  for (let i = 0; i < 36; i += 1) histLoss.push(O.ME_UE);
  for (let i = 0; i < 12; i += 1) histLoss.push(O.OPP_WINNER);

  // Match 1403: Incomplete with Sam (balanced -> Control/High-Risk)
  const histInc = [O.ME_WINNER, O.PARTNER_WINNER, O.ME_UE, O.OPP_WINNER];

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1401, startTs: 1701000000, endTs: 1701001800,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED, history: histWin
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1402, startTs: 1701010000, endTs: 1701011800,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED, history: histLoss
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1403, startTs: 1701020000, endTs: 1701021800,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE, history: histInc
  }));
  store.updateMatchMetadata(1401, { partner: 'Alex' });
  store.updateMatchMetadata(1402, { partner: 'Alex' });
  store.updateMatchMetadata(1403, { partner: 'Sam' });

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  page.elements.get('tab-stats').click();
  await page.flushMicrotasks();

  const statsHtml = page.elements.get('stats-content').innerHTML;
  assert.match(statsHtml, /Efficiency Profile Quadrant/);

  const quadMatch = statsHtml.match(/<svg\b[^>]*data-chart="efficiency-quadrant"[^>]*>[\s\S]*?<\/svg>/);
  assert.ok(quadMatch, 'Efficiency Profile Quadrant inline <svg> must be rendered');
  const quadSvg = quadMatch[0];

  // Must not contain NaN coordinates or external xmlns URLs
  assert.doesNotMatch(quadSvg, /\bNaN\b/i, 'quadrant SVG must have no NaN coordinates');
  assert.doesNotMatch(quadSvg, /https?:\/\//i, 'quadrant SVG must omit xmlns URL');

  // Labeled tactical zones
  assert.match(quadSvg, /Aggressive/);
  assert.match(quadSvg, /Control/);
  assert.match(quadSvg, /High-Risk/);
  assert.match(quadSvg, /Slump/);

  // Theme-aware CSS custom properties & distinct markers for win, loss, and non-completed
  assert.match(quadSvg, /var\(--win\)/);
  assert.match(quadSvg, /var\(--loss\)/);
  assert.match(quadSvg, /var\(--warn\)/);

  const circlesAll = [...quadSvg.matchAll(/<circle\b[^>]*data-match-id="(\d+)"[^>]*>/g)];
  assert.equal(circlesAll.length, 3, 'all 3 matches must be plotted in All Partners view');

  // Lower Unforced Error % sits higher (smaller SVG y coordinate): win (0% UE) < loss (75% UE)
  const winCircle = circlesAll.find((m) => m[1] === '1401')[0];
  const lossCircle = circlesAll.find((m) => m[1] === '1402')[0];
  const winCy = Number(winCircle.match(/\bcy="([^"]+)"/)[1]);
  const lossCy = Number(lossCircle.match(/\bcy="([^"]+)"/)[1]);
  const winCx = Number(winCircle.match(/\bcx="([^"]+)"/)[1]);
  const lossCx = Number(lossCircle.match(/\bcx="([^"]+)"/)[1]);
  assert.ok(winCy < lossCy, 'lower Unforced Error % must sit higher (smaller SVG cy)');
  assert.ok(winCx > lossCx, 'higher Winner % must sit further right (larger SVG cx)');

  // Filter by Partner "Sam" -> single point rendered cleanly with no NaN
  page.elements.get('stats-partner-filter').change('Sam');
  await page.flushMicrotasks();
  const samHtml = page.elements.get('stats-content').innerHTML;
  const samQuadMatch = samHtml.match(/<svg\b[^>]*data-chart="efficiency-quadrant"[^>]*>[\s\S]*?<\/svg>/);
  assert.ok(samQuadMatch, 'single-match Partner filter must still render quadrant SVG');
  assert.doesNotMatch(samQuadMatch[0], /\bNaN\b/i, 'single-match quadrant SVG must have no NaN coordinates');
  const samCircles = [...samQuadMatch[0].matchAll(/<circle\b[^>]*data-match-id="(\d+)"[^>]*>/g)];
  assert.equal(samCircles.length, 1);
  assert.equal(samCircles[0][1], '1403');
});

test('config.html renders Form Trend Over Time inline SVG with series toggles, Partner filter, and edge cases (0 matches, 1 match, identical timestamps)', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  // Edge case 1: 0 matches -> empty state with no broken SVGs or NaN
  page.elements.get('tab-stats').click();
  await page.flushMicrotasks();
  const emptyHtml = page.elements.get('stats-content').innerHTML;
  assert.match(emptyHtml, /No Aggregate Stats Yet/);
  assert.doesNotMatch(emptyHtml, /<svg\b/i, '0-match empty state should not render empty charts');
  assert.doesNotMatch(emptyHtml, /\bNaN\b/i);

  const O = scoring.PointOutcome;
  // Sync 1 match first -> single dot without divide-by-zero
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1501, startTs: 1702000000, endTs: 1702001800,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history: [O.ME_WINNER, O.PARTNER_WINNER, O.ME_UE, O.OPP_UE] // Team Net +1, W 50%, UE 25%
  }));
  store.updateMatchMetadata(1501, { partner: 'Alex' });
  await page.window.PadelCompanion.refreshAggregateStats();
  await page.flushMicrotasks();

  const oneMatchHtml = page.elements.get('stats-content').innerHTML;
  assert.match(oneMatchHtml, /Form Trend Over Time/);
  const oneTrendMatch = oneMatchHtml.match(/<svg\b[^>]*data-chart="form-trend"[^>]*>[\s\S]*?<\/svg>/);
  assert.ok(oneTrendMatch, 'single-match Form Trend SVG must render');
  assert.doesNotMatch(oneTrendMatch[0], /\bNaN\b/i, 'single-match Form Trend SVG must have no NaN');
  assert.doesNotMatch(oneTrendMatch[0], /https?:\/\//i, 'Form Trend SVG must omit xmlns URL');
  assert.match(oneTrendMatch[0], /data-series="net_diff"/);
  assert.match(oneTrendMatch[0], /data-series="winner_pct"/);
  assert.match(oneTrendMatch[0], /data-series="unforced_error_pct"/);
  // Single match renders valid circles for all 3 series
  const oneNetGroup = oneTrendMatch[0].match(/<g\b[^>]*data-series="net_diff"[^>]*>[\s\S]*?<\/g>/);
  assert.ok(oneNetGroup && /<circle\b/.test(oneNetGroup[0]), 'single-match net_diff series must render a valid dot');

  // Add 2 more matches with IDENTICAL timestamps (1702001800) + a different Partner
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1502, startTs: 1702000000, endTs: 1702001800,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history: [O.ME_UE, O.PARTNER_UE, O.ME_UE, O.OPP_WINNER] // Team Net -3, W 0%, UE 75%
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1503, startTs: 1702000000, endTs: 1702001800,
    format: scoring.MatchFormat.OPEN_ENDED, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.OPEN_ENDED,
    history: [O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.PARTNER_WINNER] // Team Net +4, W 100%, UE 0%
  }));
  store.updateMatchMetadata(1502, { partner: 'Alex' });
  store.updateMatchMetadata(1503, { partner: 'Sam' });

  await page.window.PadelCompanion.refreshAggregateStats();
  await page.flushMicrotasks();

  const statsContentEl = page.elements.get('stats-content');
  const multiHtml = statsContentEl.innerHTML;
  const multiTrend = multiHtml.match(/<svg\b[^>]*data-chart="form-trend"[^>]*>[\s\S]*?<\/svg>/)[0];
  assert.doesNotMatch(multiTrend, /\bNaN\b/i, 'identical-timestamp Form Trend SVG must have no NaN');
  assert.match(multiTrend, /var\(--accent\)/);
  assert.match(multiTrend, /var\(--win\)/);
  assert.match(multiTrend, /var\(--loss\)/);

  // Oldest-to-newest order across identical timestamps (1501, 1502, 1503) has increasing x coordinates
  const netGroup = multiTrend.match(/<g\b[^>]*data-series="net_diff"[^>]*>[\s\S]*?<\/g>/)[0];
  assert.match(netGroup, /<polyline\b/, 'multi-match trend must render connecting polyline');
  const netCircles = [...netGroup.matchAll(/<circle\b[^>]*data-match-id="(\d+)"[^>]*cx="([^"]+)"[^>]*>/g)];
  assert.deepEqual(netCircles.map((m) => m[1]), ['1501', '1502', '1503']);
  const xs = netCircles.map((m) => Number(m[2]));
  assert.ok(xs[0] < xs[1] && xs[1] < xs[2], 'identical-timestamp matches must advance strictly left-to-right');

  // Helper to click a delegated series toggle button inside #stats-content
  function clickSeriesToggle(seriesKey) {
    const btn = createFakeElement('', 'BUTTON');
    btn.setAttribute('data-trend-series', seriesKey);
    btn.parentNode = statsContentEl;
    statsContentEl.dispatchEvent({ type: 'click', target: btn });
  }

  // Toggle off Winner % -> winner_pct series disappears while others remain
  clickSeriesToggle('winner_pct');
  const afterHideWin = statsContentEl.innerHTML;
  const svgHideWin = afterHideWin.match(/<svg\b[^>]*data-chart="form-trend"[^>]*>[\s\S]*?<\/svg>/)[0];
  assert.doesNotMatch(svgHideWin, /data-series="winner_pct"/);
  assert.match(svgHideWin, /data-series="net_diff"/);
  assert.match(svgHideWin, /data-series="unforced_error_pct"/);
  assert.match(afterHideWin, /data-trend-series="winner_pct"[^>]*aria-pressed="false"/);

  // Toggle off remaining two series -> valid SVG with no NaN and all series hidden message
  clickSeriesToggle('net_diff');
  clickSeriesToggle('unforced_error_pct');
  const svgAllHidden = statsContentEl.innerHTML.match(/<svg\b[^>]*data-chart="form-trend"[^>]*>[\s\S]*?<\/svg>/)[0];
  assert.doesNotMatch(svgAllHidden, /\bNaN\b/i);
  assert.doesNotMatch(svgAllHidden, /data-series="net_diff"/);
  assert.doesNotMatch(svgAllHidden, /data-series="unforced_error_pct"/);

  // Toggle Winner % back on -> winner_pct reappears
  clickSeriesToggle('winner_pct');
  const svgShowWin = statsContentEl.innerHTML.match(/<svg\b[^>]*data-chart="form-trend"[^>]*>[\s\S]*?<\/svg>/)[0];
  assert.match(svgShowWin, /data-series="winner_pct"/);
  assert.match(statsContentEl.innerHTML, /data-trend-series="winner_pct"[^>]*aria-pressed="true"/);

  // Partner filter ("Alex") re-renders both charts with only Alex's 2 matches (1501, 1502)
  page.elements.get('stats-partner-filter').change('Alex');
  await page.flushMicrotasks();
  const alexHtml = statsContentEl.innerHTML;
  const alexQuad = alexHtml.match(/<svg\b[^>]*data-chart="efficiency-quadrant"[^>]*>[\s\S]*?<\/svg>/)[0];
  const alexTrend = alexHtml.match(/<svg\b[^>]*data-chart="form-trend"[^>]*>[\s\S]*?<\/svg>/)[0];
  const alexQuadIds = [...alexQuad.matchAll(/<circle\b[^>]*data-match-id="(\d+)"[^>]*>/g)].map((m) => m[1]);
  const alexTrendIds = [...alexTrend.matchAll(/<circle\b[^>]*data-match-id="(\d+)"[^>]*>/g)].map((m) => m[1]);
  assert.deepEqual(alexQuadIds, ['1501', '1502']);
  assert.deepEqual(alexTrendIds, ['1501', '1502']);
});

function clickDelegated(containerEl, attrs) {
  const buttonEl = {
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    parentNode: containerEl
  };
  const childSpan = {
    getAttribute() { return null; },
    parentNode: buttonEl
  };
  containerEl.dispatchEvent({ type: 'click', target: childSpan, preventDefault() {} });
}

test('config.html renders Match Timeline directly below Overall Match Stats defaulting to Net Differential SVG with Set dividers and dashed Opponents line', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;
  // Set 1: 6-0 Us (12 Me Winners, 12 Partner Winners = 24 pts)
  // Set 2: 4 pts (Opp Winner, Me UE, Opp UE, Partner UE) -> total 28 pts
  const history = [];
  for (let i = 0; i < 24; i += 1) {
    history.push(i % 2 === 0 ? O.ME_WINNER : O.PARTNER_WINNER);
  }
  history.push(O.OPP_WINNER, O.ME_UE, O.OPP_UE, O.PARTNER_UE);

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1401,
    startTs: 1701000000,
    endTs: 1701002400,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  await page.window.PadelCompanion.openMatchDetail(1401);
  await page.flushMicrotasks();

  const detailHtml = page.elements.get('detail-content').innerHTML;

  // Placement: directly below Overall Match Stats and above Per-Set Breakdown
  const overallPos = detailHtml.indexOf('Overall Match Stats');
  const timelinePos = detailHtml.indexOf('Match Timeline');
  const perSetPos = detailHtml.indexOf('Per-Set Breakdown');
  assert.ok(overallPos >= 0, 'Overall Match Stats section must exist');
  assert.ok(timelinePos > overallPos, 'Match Timeline must appear after Overall Match Stats');
  assert.ok(perSetPos > timelinePos, 'Match Timeline must appear before Per-Set Breakdown');

  // Inline <svg> rendered without http:// xmlns and with zero NaN
  const svgMatch = detailHtml.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/i);
  assert.ok(svgMatch, 'Match Timeline must render an inline <svg>');
  const svg = svgMatch[0];
  assert.doesNotMatch(svg, /https?:\/\//i, 'SVG must not include http:// xmlns');
  assert.doesNotMatch(svg, /\bNaN\b|Infinity/, 'SVG must contain no NaN or Infinity coordinates');

  // Mode switcher defaults to Net Differential
  assert.match(detailHtml, /data-timeline-mode="net_diff"[^>]*aria-pressed="true"/);
  assert.match(detailHtml, /data-timeline-mode="momentum"[^>]*aria-pressed="false"/);

  // Zero baseline, vertical Set divider for Set 2, and all 4 series including dashed Opponents line
  assert.match(svg, /class="timeline-zero-line"/, 'Net Differential chart must include 0 baseline');
  assert.match(svg, /class="timeline-set-divider"/, 'multi-set match must include vertical Set divider');
  assert.match(svg, /Set 2/, 'Set divider must label Set 2');
  assert.match(svg, /data-series="me"/, 'Me curve must be plotted');
  assert.match(svg, /data-series="partner"/, 'Partner curve must be plotted');
  assert.match(svg, /data-series="team"/, 'Our Team curve must be plotted');
  assert.match(svg, /data-series="opponents"[^>]*stroke-dasharray=/, 'Opponents curve must be dashed');

  // Legend pills use canonical domain terms
  assert.match(detailHtml, /data-timeline-series="team"[^>]*aria-pressed="true"[^>]*>[\s\S]*Our Team/);
  assert.match(detailHtml, /data-timeline-series="me"[^>]*aria-pressed="true"[^>]*>[\s\S]*Me/);
  assert.match(detailHtml, /data-timeline-series="partner"[^>]*aria-pressed="true"[^>]*>[\s\S]*Partner/);
  assert.match(detailHtml, /data-timeline-series="opponents"[^>]*aria-pressed="true"[^>]*>[\s\S]*Opponents/);
});

test('config.html switches Match Timeline to Momentum mode (-100 to +100 EMA wave around 0 centerline contrasting Our Team and Opponents)', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;
  // Set 1: 6-0 Us (24 pts -> strong positive momentum)
  // Set 2: 8 straight Opponents Winners -> swings across 0 into negative momentum
  const history = [];
  for (let i = 0; i < 24; i += 1) history.push(O.ME_WINNER);
  for (let i = 0; i < 8; i += 1) history.push(O.OPP_WINNER);

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1402,
    startTs: 1701010000,
    endTs: 1701012400,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  await page.window.PadelCompanion.openMatchDetail(1402);
  await page.flushMicrotasks();

  const detailEl = page.elements.get('detail-content');
  clickDelegated(detailEl, { 'data-timeline-mode': 'momentum' });

  const momHtml = detailEl.innerHTML;
  assert.match(momHtml, /data-timeline-active-mode="momentum"/);
  assert.match(momHtml, /data-timeline-mode="momentum"[^>]*aria-pressed="true"/);
  assert.match(momHtml, /data-timeline-mode="net_diff"[^>]*aria-pressed="false"/);

  const svgMatch = momHtml.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/i);
  assert.ok(svgMatch, 'Momentum mode must render an inline <svg>');
  const svg = svgMatch[0];
  assert.doesNotMatch(svg, /https?:\/\//i);
  assert.doesNotMatch(svg, /\bNaN\b|Infinity/);
  assert.match(svg, /class="timeline-zero-line"/, 'Momentum chart must include 0 centerline');
  assert.match(svg, />\+100<\/text>/, 'Momentum chart must label +100 axis bound');
  assert.match(svg, />0<\/text>/, 'Momentum chart must label 0 centerline');
  assert.match(svg, />-100<\/text>/, 'Momentum chart must label -100 axis bound');
  assert.match(svg, /class="timeline-set-divider"/, 'Momentum chart must keep vertical Set divider');
  assert.match(svg, /data-momentum-side="our_team"[^>]*var\(--win\)/, 'positive momentum wave must contrast Our Team with --win');
  assert.match(svg, /data-momentum-side="opponents"[^>]*var\(--loss\)/, 'negative momentum wave must contrast Opponents with --loss');
  assert.match(momHtml, /Our Team/, 'Momentum legend must label Our Team');
  assert.match(momHtml, /Opponents/, 'Momentum legend must label Opponents');

  // Switch back to Net Differential
  clickDelegated(detailEl, { 'data-timeline-mode': 'net_diff' });
  const backHtml = detailEl.innerHTML;
  assert.match(backHtml, /data-timeline-active-mode="net_diff"/);
  assert.match(backHtml, /data-series="team"/);
  assert.match(backHtml, /data-series="opponents"/);
});

test('config.html toggles Me, Partner, Our Team, and Opponents legend pills on Net Differential without breaking layout or axes', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;
  const history = [O.ME_WINNER, O.PARTNER_WINNER, O.OPP_WINNER, O.OPP_UE, O.ME_UE, O.PARTNER_UE];
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1403,
    startTs: 1701020000,
    endTs: 1701021200,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE,
    history
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  await page.window.PadelCompanion.openMatchDetail(1403);
  await page.flushMicrotasks();

  const detailEl = page.elements.get('detail-content');

  // Hide Opponents series
  clickDelegated(detailEl, { 'data-timeline-series': 'opponents' });
  let html = detailEl.innerHTML;
  assert.match(html, /data-timeline-series="opponents"[^>]*aria-pressed="false"/);
  assert.doesNotMatch(html, /data-series="opponents"/);
  assert.match(html, /data-series="me"/);
  assert.match(html, /data-series="partner"/);
  assert.match(html, /data-series="team"/);
  assert.match(html, /class="timeline-zero-line"/);

  // Hide remaining 3 series -> axes & baseline stay intact, no NaN
  clickDelegated(detailEl, { 'data-timeline-series': 'me' });
  clickDelegated(detailEl, { 'data-timeline-series': 'partner' });
  clickDelegated(detailEl, { 'data-timeline-series': 'team' });
  html = detailEl.innerHTML;
  assert.doesNotMatch(html, /<polyline\b/);
  assert.match(html, /<svg\b[^>]*class="timeline-svg"/);
  assert.match(html, /class="timeline-zero-line"/);
  assert.match(html, />0<\/text>/);
  assert.doesNotMatch(html, /\bNaN\b|Infinity/);

  // Re-enable Opponents and Me -> both reappear
  clickDelegated(detailEl, { 'data-timeline-series': 'opponents' });
  clickDelegated(detailEl, { 'data-timeline-series': 'me' });
  html = detailEl.innerHTML;
  assert.match(html, /data-timeline-series="opponents"[^>]*aria-pressed="true"/);
  assert.match(html, /data-timeline-series="me"[^>]*aria-pressed="true"/);
  assert.match(html, /data-series="opponents"[^>]*stroke-dasharray=/);
  assert.match(html, /data-series="me"/);
  assert.doesNotMatch(html, /data-series="partner"/);
  assert.doesNotMatch(html, /data-series="team"/);
});

test('config.html renders valid non-NaN SVG coordinates for 1-point, single-set, Tiebreak/Super-Tiebreak, and 512-point matches in both timeline modes', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;

  // 1) 1-point match
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1410, startTs: 1701100000, endTs: 1701100030,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE, history: [O.OPP_UE]
  }));

  // 2) Single-set match (6-0 Us = 24 pts)
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1411, startTs: 1701110000, endTs: 1701111200,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE, history: new Array(24).fill(O.ME_WINNER)
  }));

  // 3) Multi-set match with Tiebreak (7-6) + Set 2 (0-6) + Super-Tiebreak (10-8)
  const stbHistory = [];
  for (let g = 0; g < 6; g += 1) {
    for (let p = 0; p < 4; p += 1) stbHistory.push(O.ME_WINNER);
    for (let p = 0; p < 4; p += 1) stbHistory.push(O.OPP_WINNER);
  }
  for (let p = 0; p < 7; p += 1) stbHistory.push(O.PARTNER_WINNER);
  for (let p = 0; p < 24; p += 1) stbHistory.push(O.OPP_WINNER);
  for (let p = 0; p < 8; p += 1) {
    stbHistory.push(O.ME_WINNER);
    stbHistory.push(O.OPP_WINNER);
  }
  stbHistory.push(O.ME_WINNER, O.PARTNER_WINNER);
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1412, startTs: 1701120000, endTs: 1701125400,
    format: scoring.MatchFormat.SUPER_TIEBREAK, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED, history: stbHistory
  }));

  // 4) 512-point capacity match (Open-Ended Advantage alternating to keep match active through 512 pts)
  const capHistory = [];
  for (let i = 0; i < scoring.MAX_HISTORY; i += 1) {
    if (i % 4 === 0) capHistory.push(O.ME_WINNER);
    else if (i % 4 === 1) capHistory.push(O.OPP_WINNER);
    else if (i % 4 === 2) capHistory.push(O.PARTNER_UE);
    else capHistory.push(O.OPP_UE);
  }
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1413, startTs: 1701130000, endTs: 1701137200,
    format: scoring.MatchFormat.OPEN_ENDED, deuceRule: scoring.DeuceRule.ADVANTAGE,
    status: scoring.MatchStatus.OPEN_ENDED, history: capHistory
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  function assertValidSvg(html, label) {
    const svgMatch = html.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/i);
    assert.ok(svgMatch, `${label}: must render inline <svg>`);
    const svg = svgMatch[0];
    assert.doesNotMatch(svg, /https?:\/\//i, `${label}: must not contain http://`);
    assert.doesNotMatch(svg, /\bNaN\b|Infinity|undefined/, `${label}: must not contain NaN/Infinity/undefined`);
    // Every numeric attribute (x, y, x1, y1, x2, y2, cx, cy) must be a valid finite number
    for (const m of svg.matchAll(/\b(?:x|y|x1|y1|x2|y2|cx|cy)="([^"]+)"/g)) {
      assert.ok(Number.isFinite(Number(m[1])), `${label}: coordinate ${m[0]} must be finite`);
    }
    return svg;
  }

  const cases = [
    { id: 1410, name: '1-point', expectedDividers: 0, expectedPolyPts: 2 },
    { id: 1411, name: 'single-set', expectedDividers: 0, expectedPolyPts: 25 },
    { id: 1412, name: 'tiebreak+super-tiebreak', expectedDividers: 2, expectedPolyPts: 98 },
    { id: 1413, name: '512-point', expectedDividers: 0, expectedPolyPts: 513 }
  ];

  const detailEl = page.elements.get('detail-content');
  for (const c of cases) {
    await page.window.PadelCompanion.openMatchDetail(c.id);
    await page.flushMicrotasks();

    // Net Differential mode
    const ndSvg = assertValidSvg(detailEl.innerHTML, `${c.name} net_diff`);
    const ndDividers = [...ndSvg.matchAll(/class="timeline-set-divider"/g)];
    assert.equal(ndDividers.length, c.expectedDividers, `${c.name} net_diff set divider count`);
    const teamPoly = ndSvg.match(/<polyline data-series="team"[^>]*points="([^"]+)"/);
    assert.ok(teamPoly, `${c.name} must render team polyline`);
    const pairs = teamPoly[1].trim().split(/\s+/);
    assert.equal(pairs.length, c.expectedPolyPts, `${c.name} team polyline vertex count`);
    for (const pair of pairs) {
      const [px, py] = pair.split(',').map(Number);
      assert.ok(Number.isFinite(px) && Number.isFinite(py), `${c.name} vertex ${pair} must be finite`);
    }
    if (c.id === 1412) {
      assert.match(ndSvg, /Set 2/);
      assert.match(ndSvg, /Super-Tiebreak/);
    }

    // Momentum mode
    clickDelegated(detailEl, { 'data-timeline-mode': 'momentum' });
    const momSvg = assertValidSvg(detailEl.innerHTML, `${c.name} momentum`);
    const momDividers = [...momSvg.matchAll(/class="timeline-set-divider"/g)];
    assert.equal(momDividers.length, c.expectedDividers, `${c.name} momentum set divider count`);
    assert.match(momSvg, /data-momentum-side="(?:our_team|opponents)"/, `${c.name} momentum wave must render`);
  }
});

test('config.html switches Match Timeline to Win Probability mode with 0%-100% SVG, 50% midline, Set dividers, Clutch Impact, and Top Turning Points', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;
  // Best of 3 with Super-Tiebreak & Advantage:
  // Set 1: 6-0 Our Team (24 pts), Set 2: 0-6 Opponents (24 pts), Set 3: Super-Tiebreak 11-9 Our Team (20 pts)
  const history = [];
  for (let i = 0; i < 24; i += 1) history.push(i % 2 === 0 ? O.ME_WINNER : O.PARTNER_WINNER);
  for (let i = 0; i < 24; i += 1) history.push(i % 2 === 0 ? O.OPP_WINNER : O.ME_UE);
  for (let i = 0; i < 9; i += 1) {
    history.push(O.ME_WINNER);
    history.push(O.PARTNER_UE);
  }
  history.push(O.PARTNER_WINNER, O.ME_WINNER);

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1601,
    startTs: 1701600000,
    endTs: 1701603600,
    format: scoring.MatchFormat.SUPER_TIEBREAK,
    deuceRule: scoring.DeuceRule.ADVANTAGE,
    status: scoring.MatchStatus.COMPLETED,
    history
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  await page.window.PadelCompanion.openMatchDetail(1601);
  await page.flushMicrotasks();

  const detailEl = page.elements.get('detail-content');
  assert.match(detailEl.innerHTML, /data-timeline-mode="win_probability"[^>]*aria-pressed="false"/);

  clickDelegated(detailEl, { 'data-timeline-mode': 'win_probability' });
  const wpHtml = detailEl.innerHTML;

  assert.match(wpHtml, /data-timeline-active-mode="win_probability"/);
  assert.match(wpHtml, /data-timeline-mode="win_probability"[^>]*aria-pressed="true"/);
  assert.match(wpHtml, /data-timeline-mode="net_diff"[^>]*aria-pressed="false"/);
  assert.match(wpHtml, /data-timeline-mode="momentum"[^>]*aria-pressed="false"/);
  assert.doesNotMatch(wpHtml, /Set WP/, 'Completed Best of 3 / Super-Tiebreak match must not show Set WP badge');

  // Inline SVG: 0%-100%, 50% midline, Set dividers, valid coordinates, zero http://
  const svgMatch = wpHtml.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/i);
  assert.ok(svgMatch, 'Win Probability mode must render an inline <svg>');
  const svg = svgMatch[0];
  assert.doesNotMatch(svg, /https?:\/\//i);
  assert.doesNotMatch(svg, /\bNaN\b|Infinity|undefined/);
  assert.match(svg, /100%/);
  assert.match(svg, /50%/);
  assert.match(svg, /0%/);
  assert.match(svg, /data-wp-midline="50"/);
  assert.match(svg, /class="timeline-set-divider"/);
  assert.match(svg, /Set 2/);
  assert.match(svg, /Super-Tiebreak/);
  assert.match(svg, /data-wp-curve=/);

  // Paired Clutch Impact breakdown for Me, Partner, Our Team, and Opponents
  assert.match(wpHtml, /Clutch Impact/);
  assert.match(wpHtml, /data-clutch-impact="me"[\s\S]*?Me/);
  assert.match(wpHtml, /data-clutch-impact="partner"[\s\S]*?Partner/);
  assert.match(wpHtml, /data-clutch-impact="team"[\s\S]*?Our Team/);
  assert.match(wpHtml, /data-clutch-impact="opponents"[\s\S]*?Opponents/);

  // Top Turning Points callout showing score context, Point Outcome, and probability swing
  assert.match(wpHtml, /Top Turning Points/);
  assert.match(wpHtml, /data-turning-point=/);
  assert.match(wpHtml, /Super-Tiebreak/);
  assert.match(wpHtml, /\+25\.0%/);
  assert.match(wpHtml, /-25\.0%/);
  assert.match(wpHtml, /Partner Unforced Error/);
  assert.match(wpHtml, /(?:Me Winner|Partner Winner)/);

  // Glossary compliance: no banned abbreviations
  assert.doesNotMatch(wpHtml, /\bWPA\b|Super-TB|>Opp UE<|>Opp W<|>Me UE<|>Partner UE</);
});

test('config.html displays Set WP badge and per-Set Win Probability curves for Open-Ended matches', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;
  // Open-Ended: Set 1 6-0 Us (24 pts), Set 2 0-6 Opp (24 pts), Set 3 2 pts (Me Winner, Opp Winner)
  const history = [];
  for (let i = 0; i < 24; i += 1) history.push(O.ME_WINNER);
  for (let i = 0; i < 24; i += 1) history.push(O.OPP_WINNER);
  history.push(O.PARTNER_WINNER, O.ME_UE);

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1602,
    startTs: 1701610000,
    endTs: 1701612400,
    format: scoring.MatchFormat.OPEN_ENDED,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.OPEN_ENDED,
    history
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  await page.window.PadelCompanion.openMatchDetail(1602);
  await page.flushMicrotasks();

  const detailEl = page.elements.get('detail-content');
  clickDelegated(detailEl, { 'data-timeline-mode': 'win_probability' });
  const wpHtml = detailEl.innerHTML;

  assert.match(wpHtml, /data-wp-scope="set"[^>]*>Set WP</, 'Open-Ended Win Probability header must display Set WP badge');

  const svgMatch = wpHtml.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/i);
  assert.ok(svgMatch);
  const svg = svgMatch[0];
  assert.doesNotMatch(svg, /\bNaN\b|Infinity|undefined/);
  // Three independent per-Set curves resetting to 50% at each Set start
  assert.match(svg, /data-wp-curve="set-1"/);
  assert.match(svg, /data-wp-curve="set-2"/);
  assert.match(svg, /data-wp-curve="set-3"/);
  const dividers = [...svg.matchAll(/class="timeline-set-divider"/g)];
  assert.equal(dividers.length, 2, '3-set Open-Ended match must show 2 vertical Set dividers');

  assert.match(wpHtml, /Clutch Impact/);
  assert.match(wpHtml, /Top Turning Points/);
});

test('config.html renders valid Win Probability SVG, Clutch Impact, and Turning Points for 1-point, Completed loss, and 512-point matches', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;
  // 1-point incomplete match
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1610, startTs: 1701620000, endTs: 1701620060,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE, history: [O.OPP_UE]
  }));

  // Completed loss (0-6, 0-6)
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1611, startTs: 1701621000, endTs: 1701623400,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED, history: new Array(48).fill(O.OPP_WINNER)
  }));

  // 512-point capacity match
  const capHist = [];
  for (let i = 0; i < scoring.MAX_HISTORY; i += 1) {
    if (i % 4 === 0) capHist.push(O.ME_WINNER);
    else if (i % 4 === 1) capHist.push(O.OPP_WINNER);
    else if (i % 4 === 2) capHist.push(O.PARTNER_UE);
    else capHist.push(O.OPP_UE);
  }
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1612, startTs: 1701624000, endTs: 1701631200,
    format: scoring.MatchFormat.OPEN_ENDED, deuceRule: scoring.DeuceRule.ADVANTAGE,
    status: scoring.MatchStatus.OPEN_ENDED, history: capHist
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();
  const detailEl = page.elements.get('detail-content');

  for (const id of [1610, 1611, 1612]) {
    await page.window.PadelCompanion.openMatchDetail(id);
    await page.flushMicrotasks();
    clickDelegated(detailEl, { 'data-timeline-mode': 'win_probability' });
    const html = detailEl.innerHTML;
    const svgMatch = html.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/i);
    assert.ok(svgMatch, `match ${id}: must render WP <svg>`);
    const svg = svgMatch[0];
    assert.doesNotMatch(svg, /https?:\/\//i);
    assert.doesNotMatch(svg, /\bNaN\b|Infinity|undefined/);
    for (const m of svg.matchAll(/\b(?:x|y|x1|y1|x2|y2|cx|cy)="([^"]+)"/g)) {
      assert.ok(Number.isFinite(Number(m[1])), `match ${id}: coordinate ${m[0]} must be finite`);
    }
    assert.match(html, /Clutch Impact/);
    assert.match(html, /Top Turning Points/);
  }
});

test('config.html renders Match Profile & Flow and Clutch Performance cards between Match Timeline and Per-Set Breakdown with inline SVG split bar and coaching metrics', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;
  // 3-set Super-Tiebreak Golden Point match:
  // Set 1: 7-6 (includes a Golden Point won by ME_WINNER + a ME_UE -> ME_WINNER bounce-back + a 7-5 Tiebreak)
  const history = [];
  // Game 1 (1-0): 3x ME_WINNER, 2x OPP_WINNER, 1x ME_UE -> 40-40, then ME_WINNER (Golden Point won + bounce-back!)
  history.push(O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.OPP_WINNER, O.OPP_WINNER, O.ME_UE, O.ME_WINNER);
  // Game 2 (1-1): 4x OPP_WINNER
  history.push(O.OPP_WINNER, O.OPP_WINNER, O.OPP_WINNER, O.OPP_WINNER);
  // Games 3-12 (to 6-6): alternate 4x PARTNER_WINNER (Our Team) and 4x OPP_WINNER (Opponents) 5 times
  for (let g = 0; g < 5; g += 1) {
    history.push(O.PARTNER_WINNER, O.PARTNER_WINNER, O.PARTNER_WINNER, O.OPP_UE);
    history.push(O.OPP_WINNER, O.OPP_WINNER, O.PARTNER_UE, O.ME_UE);
  }
  // Set 1 Tiebreak (7-5): 5 alternating pairs + 2 ME_WINNER
  for (let p = 0; p < 5; p += 1) {
    history.push(O.ME_WINNER, O.OPP_WINNER);
  }
  history.push(O.ME_WINNER, O.ME_WINNER); // 7-6 Set 1 won
  // Set 2 (0-6 Opponents)
  for (let p = 0; p < 24; p += 1) history.push(O.OPP_WINNER);
  // Set 3 Super-Tiebreak (10-8 Our Team)
  for (let p = 0; p < 8; p += 1) {
    history.push(O.PARTNER_WINNER, O.OPP_WINNER);
  }
  history.push(O.ME_WINNER, O.PARTNER_WINNER); // 10-8 STB & Match won

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1501,
    startTs: 1701200000,
    endTs: 1701205400,
    format: scoring.MatchFormat.SUPER_TIEBREAK,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED,
    history
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  await page.window.PadelCompanion.openMatchDetail(1501);
  await page.flushMicrotasks();

  const detailHtml = page.elements.get('detail-content').innerHTML;

  // Card ordering: Match Timeline -> Match Profile & Flow -> Clutch Performance -> Per-Set Breakdown
  const timelinePos = detailHtml.indexOf('Match Timeline');
  const profilePos = detailHtml.indexOf('Match Profile &amp; Flow');
  const clutchPos = detailHtml.indexOf('Clutch Performance');
  const perSetPos = detailHtml.indexOf('Per-Set Breakdown');
  assert.ok(timelinePos >= 0, 'Match Timeline must exist');
  assert.ok(profilePos > timelinePos, 'Match Profile & Flow must appear after Match Timeline');
  assert.ok(clutchPos > profilePos, 'Clutch Performance must appear after Match Profile & Flow');
  assert.ok(perSetPos > clutchPos, 'Clutch Performance must appear before Per-Set Breakdown');

  // Inline <svg> Point-Ending Split stacked bar
  const splitSvgMatch = detailHtml.match(/<svg\b[^>]*class="split-bar-svg"[^>]*>[\s\S]*?<\/svg>/i);
  assert.ok(splitSvgMatch, 'Match Profile & Flow must render inline <svg> Point-Ending Split bar');
  const splitSvg = splitSvgMatch[0];
  assert.doesNotMatch(splitSvg, /https?:\/\//i, 'Split SVG must omit http:// xmlns');
  assert.doesNotMatch(splitSvg, /\bNaN\b|Infinity/, 'Split SVG must contain no NaN/Infinity');
  assert.match(splitSvg, /data-split-segment="our_winners"/);
  assert.match(splitSvg, /data-split-segment="opponents_unforced_errors"/);
  assert.match(splitSvg, /data-split-segment="our_unforced_errors"/);
  assert.match(splitSvg, /data-split-segment="opponents_winners"/);

  // Match Profile & Flow content
  assert.match(detailHtml, /Point-Ending Split/);
  assert.match(detailHtml, /Our Winners/);
  assert.match(detailHtml, /Opponents Unforced Errors/);
  assert.match(detailHtml, /Our Unforced Errors/);
  assert.match(detailHtml, /Opponents Winners/);
  assert.match(detailHtml, /Unforced Error Share/);
  assert.match(detailHtml, /Workload &amp; Set Fade/);
  assert.match(detailHtml, /Winner %/);
  assert.match(detailHtml, /Unforced Error %/);
  assert.match(detailHtml, /Set 1 → Set 3 \(Super-Tiebreak\)/);
  assert.match(detailHtml, /Mental Reset/);
  assert.match(detailHtml, /Bounce-Back Rate/);
  assert.match(detailHtml, /Back-to-Back Unforced Errors/);

  // Clutch Performance content
  assert.match(detailHtml, /Golden Point Record/);
  assert.match(detailHtml, /1-0/);
  assert.match(detailHtml, /100\.0%|100%/);
  assert.match(detailHtml, /Me Winner/);
  assert.match(detailHtml, /Game Points/);
  assert.match(detailHtml, /Set Points/);
  assert.match(detailHtml, /Match Points/);
  assert.match(detailHtml, /Tiebreak/);
  assert.match(detailHtml, /Super-Tiebreak/);
  assert.match(detailHtml, /Clutch Point Net Differential/);
  assert.match(detailHtml, /Neutral Net Differential/);

  // Canonical glossary guards
  assert.doesNotMatch(detailHtml, />Opp UE</);
  assert.doesNotMatch(detailHtml, />Opp W</);
  assert.doesNotMatch(detailHtml, />Me UE</);
  assert.doesNotMatch(detailHtml, />Partner UE</);
  assert.doesNotMatch(detailHtml, /Super-TB/);
});

test('config.html handles Advantage deuce and 1-point zero-clutch/zero-Unforced-Error coaching cards cleanly', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;

  // 1) Advantage deuce match
  const advHistory = [
    O.ME_WINNER, O.ME_WINNER, O.ME_WINNER,
    O.OPP_WINNER, O.OPP_WINNER, O.OPP_WINNER, // 40-40
    O.PARTNER_WINNER, // Ad-In (won)
    O.ME_WINNER       // Game won
  ];
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1502,
    startTs: 1701210000,
    endTs: 1701210600,
    format: scoring.MatchFormat.BEST_OF_3,
    deuceRule: scoring.DeuceRule.ADVANTAGE,
    status: scoring.MatchStatus.INCOMPLETE,
    history: advHistory
  }));

  // 2) 1-point match (only OPP_UE -> 0 Our Team decisive, 0 eligible bounce-back, 0 clutch points)
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1503,
    startTs: 1701220000,
    endTs: 1701220030,
    format: scoring.MatchFormat.OPEN_ENDED,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.OPEN_ENDED,
    history: [O.OPP_UE]
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  // Check Advantage match
  await page.window.PadelCompanion.openMatchDetail(1502);
  await page.flushMicrotasks();
  const advHtml = page.elements.get('detail-content').innerHTML;
  assert.match(advHtml, /Advantage Deuce Record/);
  assert.match(advHtml, /2-0/);
  assert.match(advHtml, /Partner Winner/);
  assert.doesNotMatch(advHtml, /Golden Point Record/);
  // Single-set match should not emit NaN fade delta
  assert.doesNotMatch(advHtml, /\bNaN\b|Infinity/);

  // Check 1-point edge case match
  await page.window.PadelCompanion.openMatchDetail(1503);
  await page.flushMicrotasks();
  const onePtHtml = page.elements.get('detail-content').innerHTML;
  assert.match(onePtHtml, /Match Profile &amp; Flow/);
  assert.match(onePtHtml, /Clutch Performance/);
  assert.match(onePtHtml, /data-mental-reset="team-bounce"[^>]*>--</);
  assert.match(onePtHtml, /data-mental-reset="me-bounce"[^>]*>--</);
  assert.match(onePtHtml, /data-workload-share="me"[^>]*>--</);
  assert.match(onePtHtml, /data-clutch-empty="true"/);
  assert.doesNotMatch(onePtHtml, /\bNaN\b|Infinity|undefined/);
  assert.doesNotMatch(onePtHtml, /https?:\/\//i);
});

test('config.html Aggregate Stats renders Career Clutch KPI row with Partner filter updates and -- empty states', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;
  function pushRep(arr, outcome, count) {
    for (let i = 0; i < count; i += 1) arr.push(outcome);
  }
  function pushGp(arr, finalOutcome) {
    arr.push(O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.OPP_WINNER, O.OPP_WINNER, O.OPP_WINNER, finalOutcome);
  }
  function pushSixSix(arr, finalGpOutcome) {
    for (let g = 0; g < 5; g += 1) {
      pushRep(arr, O.ME_WINNER, 4);
      pushRep(arr, O.OPP_WINNER, 4);
    }
    pushRep(arr, O.ME_WINNER, 4);
    if (finalGpOutcome !== undefined) pushGp(arr, finalGpOutcome);
    else pushRep(arr, O.OPP_WINNER, 4);
  }

  // Match 1701: Completed SUPER_TIEBREAK (Alex) -> GP 1/1, finished STB 1W-0L, Bounce-Back 1/2
  const hist1701 = [];
  pushGp(hist1701, O.ME_WINNER);
  pushRep(hist1701, O.ME_WINNER, 20);
  hist1701.push(O.ME_UE, O.ME_WINNER, O.PARTNER_UE, O.OPP_WINNER, O.OPP_WINNER);
  pushRep(hist1701, O.OPP_WINNER, 20);
  pushRep(hist1701, O.ME_WINNER, 10);

  // Match 1702: Incomplete BEST_OF_3 (Alex) -> GP 0/1, finished TB 0W-1L (+ 1 unfinished TB ignored), BB 0/0
  const hist1702 = [];
  pushSixSix(hist1702);
  pushRep(hist1702, O.OPP_WINNER, 7);
  pushSixSix(hist1702, O.OPP_WINNER);
  hist1702.push(O.ME_WINNER, O.ME_WINNER, O.OPP_WINNER);

  // Match 1703: Open-Ended (Sam) -> GP 1/1, finished TB 1W-0L, BB 3/3
  const hist1703 = [];
  for (let g = 0; g < 5; g += 1) {
    pushRep(hist1703, O.ME_WINNER, 4);
    pushRep(hist1703, O.OPP_WINNER, 4);
  }
  pushRep(hist1703, O.OPP_WINNER, 4);
  pushGp(hist1703, O.PARTNER_WINNER);
  pushRep(hist1703, O.ME_WINNER, 7);
  hist1703.push(O.ME_UE, O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.ME_WINNER);
  hist1703.push(O.ME_UE, O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.ME_WINNER);
  hist1703.push(O.ME_UE, O.ME_WINNER, O.ME_UE);

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1701, startTs: 1703000000, endTs: 1703001800,
    format: scoring.MatchFormat.SUPER_TIEBREAK, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED, history: hist1701
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1702, startTs: 1703010000, endTs: 1703011800,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE, history: hist1702
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1703, startTs: 1703020000, endTs: 1703021800,
    format: scoring.MatchFormat.OPEN_ENDED, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.OPEN_ENDED, history: hist1703
  }));
  store.updateMatchMetadata(1701, { partner: 'Alex' });
  store.updateMatchMetadata(1702, { partner: 'Alex' });
  store.updateMatchMetadata(1703, { partner: 'Sam' });

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  page.elements.get('tab-stats').click();
  await page.flushMicrotasks();

  const allHtml = page.elements.get('stats-content').innerHTML;
  assert.match(allHtml, /Career Clutch/);
  const clutchMatch = allHtml.match(/data-section="career-clutch"[\s\S]*?(?=<h2 class="section-title">|$)/);
  assert.ok(clutchMatch, 'Career Clutch section must be rendered');
  const clutchHtml = clutchMatch[0];
  assert.match(clutchHtml, /data-kpi="career-golden-point"[\s\S]*?66\.7%[\s\S]*?2\s*\/\s*3/);
  assert.match(clutchHtml, /data-kpi="career-tiebreaks"[\s\S]*?2W\s*-\s*1L/);
  assert.match(clutchHtml, /data-kpi="career-bounce-back"[\s\S]*?80\.0%[\s\S]*?4\s*\/\s*5/);
  assert.doesNotMatch(clutchHtml, /\bNaN\b|undefined/);

  // Filter to Partner "Alex" -> updates Career Clutch
  page.elements.get('stats-partner-filter').change('Alex');
  await page.flushMicrotasks();
  const alexClutch = page.elements.get('stats-content').innerHTML.match(
    /data-section="career-clutch"[\s\S]*?(?=<h2 class="section-title">|$)/
  )[0];
  assert.match(alexClutch, /data-kpi="career-golden-point"[\s\S]*?50\.0%[\s\S]*?1\s*\/\s*2/);
  assert.match(alexClutch, /data-kpi="career-tiebreaks"[\s\S]*?1W\s*-\s*1L/);
  assert.match(alexClutch, /data-kpi="career-bounce-back"[\s\S]*?50\.0%[\s\S]*?1\s*\/\s*2/);

  // Filter to Partner "Sam" -> updates Career Clutch
  page.elements.get('stats-partner-filter').change('Sam');
  await page.flushMicrotasks();
  const samClutch = page.elements.get('stats-content').innerHTML.match(
    /data-section="career-clutch"[\s\S]*?(?=<h2 class="section-title">|$)/
  )[0];
  assert.match(samClutch, /data-kpi="career-golden-point"[\s\S]*?100\.0%[\s\S]*?1\s*\/\s*1/);
  assert.match(samClutch, /data-kpi="career-tiebreaks"[\s\S]*?1W\s*-\s*0L/);
  assert.match(samClutch, /data-kpi="career-bounce-back"[\s\S]*?100\.0%[\s\S]*?3\s*\/\s*3/);

  // Zero-denominator Career Clutch -> clean -- empty states on all 3 KPIs
  const zeroStorage = createMockStorage();
  const zeroStore = matchStoreMod.createMatchStore(zeroStorage);
  const zeroHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store: zeroStore });
  zeroHandler.handleAppMessage(makeSyncPayload({
    matchId: 1710, startTs: 1703030000, endTs: 1703030300,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE, history: [O.ME_WINNER, O.PARTNER_WINNER]
  }));
  const zeroPage = mountConfigPage(zeroHandler, { onPushToConfig: null });
  await zeroPage.flushMicrotasks();
  zeroPage.elements.get('tab-stats').click();
  await zeroPage.flushMicrotasks();

  const zeroClutch = zeroPage.elements.get('stats-content').innerHTML.match(
    /data-section="career-clutch"[\s\S]*?(?=<h2 class="section-title">|$)/
  )[0];
  assert.match(zeroClutch, /data-kpi="career-golden-point"[\s\S]*?<div class="kpi-value[^"]*">--<\/div>/);
  assert.match(zeroClutch, /data-kpi="career-tiebreaks"[\s\S]*?<div class="kpi-value[^"]*">--<\/div>/);
  assert.match(zeroClutch, /data-kpi="career-bounce-back"[\s\S]*?<div class="kpi-value[^"]*">--<\/div>/);
  assert.doesNotMatch(zeroClutch, /\bNaN\b|undefined/);
});

test('config.html Aggregate Stats renders Partner Chemistry table on All Partners and omits it cleanly when filtered or when no named Partners exist', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });

  const O = scoring.PointOutcome;
  function pushRep(arr, outcome, count) {
    for (let i = 0; i < count; i += 1) arr.push(outcome);
  }
  function pushGp(arr, finalOutcome) {
    arr.push(O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.OPP_WINNER, O.OPP_WINNER, O.OPP_WINNER, finalOutcome);
  }

  // Sam: 2 matches (1 Completed WIN with 1 GP won, 1 Incomplete -> 1W-0L 100.0%)
  // Match 1801 (Completed WIN): 1 GP won by Partner + 44 Me W -> Me Net +47, Team Net +48, Me dec 47 / Partner dec 1
  const hist1801 = [];
  pushGp(hist1801, O.PARTNER_WINNER);
  pushRep(hist1801, O.ME_WINNER, 44);
  // Match 1802 (Incomplete): 3 Me W, 1 Partner UE -> Me Net +3, Team Net +2, Me dec 3 / Partner dec 1
  // Sam averages: Team Net (48+2)/2 = +25.0, Me Net (47+3)/2 = +25.0, GP 100.0%, Workload: 50/52=96.2% / 3.8%
  const hist1802 = [O.ME_WINNER, O.ME_WINNER, O.ME_WINNER, O.PARTNER_UE];

  // Alex: 1 match (Completed LOSS -> 0W-1L 0.0%, 1 GP lost, Me Net 0.0, Team Net -48.0, Workload 0.0% / 100.0%)
  const hist1803 = [];
  arrPushAlex(hist1803);
  function arrPushAlex(arr) {
    // 1 GP lost by Partner UE (using Partner W x3, Opp W x3, Partner UE -> wait: Me Net 0, Team Net +3-1-44 = -42)
    arr.push(O.PARTNER_WINNER, O.PARTNER_WINNER, O.PARTNER_WINNER, O.OPP_WINNER, O.OPP_WINNER, O.OPP_WINNER, O.PARTNER_UE);
    pushRep(arr, O.PARTNER_UE, 44);
  }

  // Maya: 1 match (Incomplete only -> W-L --, Win % --, GP --, Workload -- because only OPP outcomes)
  const hist1804 = [O.OPP_UE, O.OPP_WINNER];

  // Untagged: 1 match (Completed WIN -> excluded from Partner Chemistry rows)
  const hist1805 = [];
  pushRep(hist1805, O.ME_WINNER, 48);

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1801, startTs: 1704000000, endTs: 1704001800,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED, history: hist1801
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1802, startTs: 1704010000, endTs: 1704011800,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE, history: hist1802
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1803, startTs: 1704020000, endTs: 1704021800,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED, history: hist1803
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1804, startTs: 1704030000, endTs: 1704031800,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.INCOMPLETE, history: hist1804
  }));
  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 1805, startTs: 1704040000, endTs: 1704041800,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED, history: hist1805
  }));
  store.updateMatchMetadata(1801, { partner: 'Sam' });
  store.updateMatchMetadata(1802, { partner: 'Sam' });
  store.updateMatchMetadata(1803, { partner: 'Alex' });
  store.updateMatchMetadata(1804, { partner: 'Maya' });

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();

  page.elements.get('tab-stats').click();
  await page.flushMicrotasks();

  const allHtml = page.elements.get('stats-content').innerHTML;
  assert.match(allHtml, /Partner Chemistry/);
  const chemMatch = allHtml.match(/data-section="partner-chemistry"[\s\S]*$/);
  assert.ok(chemMatch, 'Partner Chemistry section must be rendered on All Partners');
  const chemHtml = chemMatch[0];

  // Row order: Sam (2 matches), Alex (1 match), Maya (1 match) — alphabetically Alex before Maya
  const rowPartners = [...chemHtml.matchAll(/data-partner-row="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(rowPartners, ['Sam', 'Alex', 'Maya']);

  const samRow = chemHtml.match(/<tr[^>]*data-partner-row="Sam"[^>]*>[\s\S]*?<\/tr>/)[0];
  assert.match(samRow, /<td>Sam<\/td>/);
  assert.match(samRow, /<td>2<\/td>/);
  assert.match(samRow, /1W\s*-\s*0L/);
  assert.match(samRow, /100\.0%/);
  assert.match(samRow, /\+25\.0/);
  assert.match(samRow, /96\.2%\s*\/\s*3\.8%/);

  const alexRow = chemHtml.match(/<tr[^>]*data-partner-row="Alex"[^>]*>[\s\S]*?<\/tr>/)[0];
  assert.match(alexRow, /0W\s*-\s*1L/);
  assert.match(alexRow, /0\.0%/);
  assert.match(alexRow, /-42\.0/);
  assert.match(alexRow, /0\.0%\s*\/\s*100\.0%/);

  const mayaRow = chemHtml.match(/<tr[^>]*data-partner-row="Maya"[^>]*>[\s\S]*?<\/tr>/)[0];
  assert.match(mayaRow, /<td>1<\/td>/);
  // 0 Completed, 0 GP, 0 Our Team decisive -> clean -- placeholders
  const mayaDashes = mayaRow.match(/>--</g) || [];
  assert.ok(mayaDashes.length >= 4, 'Maya row must show -- for W-L, Win %, Golden Point %, and workload share');
  assert.doesNotMatch(chemHtml, /\bNaN\b|undefined|https?:\/\//i);

  // Filter to single Partner ("Sam") -> Partner Chemistry omitted while Career Clutch updates to Sam
  page.elements.get('stats-partner-filter').change('Sam');
  await page.flushMicrotasks();
  const samFilteredHtml = page.elements.get('stats-content').innerHTML;
  assert.doesNotMatch(samFilteredHtml, /data-section="partner-chemistry"/);
  assert.doesNotMatch(samFilteredHtml, /Partner Chemistry/);
  assert.match(samFilteredHtml, /data-kpi="career-golden-point"[\s\S]*?100\.0%[\s\S]*?1\s*\/\s*1/);

  // Return to All Partners -> Partner Chemistry reappears
  page.elements.get('stats-partner-filter').change('');
  await page.flushMicrotasks();
  assert.match(page.elements.get('stats-content').innerHTML, /data-section="partner-chemistry"/);

  // Untagged-only archive -> Partner Chemistry omitted cleanly while Career Clutch still renders
  const untaggedStorage = createMockStorage();
  const untaggedStore = matchStoreMod.createMatchStore(untaggedStorage);
  const untaggedHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store: untaggedStore });
  untaggedHandler.handleAppMessage(makeSyncPayload({
    matchId: 1810, startTs: 1704050000, endTs: 1704051800,
    format: scoring.MatchFormat.BEST_OF_3, deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED, history: hist1805
  }));
  const untaggedPage = mountConfigPage(untaggedHandler, { onPushToConfig: null });
  await untaggedPage.flushMicrotasks();
  untaggedPage.elements.get('tab-stats').click();
  await untaggedPage.flushMicrotasks();

  const untaggedHtml = untaggedPage.elements.get('stats-content').innerHTML;
  assert.match(untaggedHtml, /data-section="career-clutch"/);
  assert.doesNotMatch(untaggedHtml, /data-section="partner-chemistry"/);
  assert.doesNotMatch(untaggedHtml, /Partner Chemistry/);
});

test('config.html defines theme-styled .badge-warn CSS class and uses canonical Within-Set bounce-back copy', async () => {
  const htmlSource = fs.readFileSync(path.join(__dirname, '..', 'config.html'), 'utf8');
  const styleMatch = htmlSource.match(/<style>([\s\S]*?)<\/style>/i);
  assert.ok(styleMatch, 'config.html must contain a <style> block');
  const css = styleMatch[1];

  const badgeWarnRule = css.match(/\.badge-warn\s*\{([^}]*)\}/);
  assert.ok(badgeWarnRule, 'config.html must define .badge-warn CSS class for Set WP badge');
  assert.match(badgeWarnRule[1], /var\(--warn-bg\)/);
  assert.match(badgeWarnRule[1], /var\(--warn\)/);
  assert.match(badgeWarnRule[1], /var\(--warn-border\)/);

  assert.doesNotMatch(htmlSource, /Within-Set recovery/i, 'Should use canonical bounce-back terminology');
  assert.match(htmlSource, /Within-Set bounce-back/);
});

test('config.html avoids signed-zero (+0.0 / -0.0) styling on tiny averages and Clutch Impact bars', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });
  const O = scoring.PointOutcome;

  // 25 matches with Partner "Sam":
  // Match 1: Me +1, Partner -1, Opponents +1 (Our Team 0 -> add extra Me Winner in match 2 so Our Team = +1 / 25 = +0.04)
  // Specifically across 25 matches:
  //   Me total net = +1 (+0.04/match)
  //   Partner total net = -1 (-0.04/match)
  //   Opponents total net = -1 (-0.04/match)
  //   Our Team total net = 0, wait let's make:
  //   Match 1: [ME_WINNER] -> Me +1, Partner 0, Team +1, Opp 0
  //   Match 2: [PARTNER_UE, OPP_UE] -> Me 0, Partner -1, Team -1, Opp -1
  //   Match 3: [ME_WINNER] -> Me +1, Partner 0, Team +1, Opp 0  (Wait: that gives Me +2 = +0.08)
  // Better: 25 matches:
  //   Match 1: [ME_WINNER, OPP_UE] -> Me +1, Partner 0, Team +1, Opp -1
  //   Matches 2..25: [ME_WINNER, ME_UE] -> Me 0, Partner 0, Team 0, Opp 0
  // That yields over 25 matches:
  //   Me avg = +1/25 = +0.04 -> rounds to 0.0 (must be neutral net-zero, NOT +0.0 net-pos)
  //   Team avg = +1/25 = +0.04 -> rounds to 0.0 (must be neutral net-zero, NOT +0.0 net-pos)
  //   Opponents avg = -1/25 = -0.04 -> rounds to 0.0 (must be neutral net-zero, NOT -0.0 net-neg)
  for (let m = 0; m < 25; m += 1) {
    const matchId = 2101 + m;
    const hist = m === 0 ? [O.ME_WINNER, O.OPP_UE] : [O.ME_WINNER, O.ME_UE];
    syncHandler.handleAppMessage(makeSyncPayload({
      matchId,
      startTs: 1705000000 + m * 3600,
      endTs: 1705001800 + m * 3600,
      format: scoring.MatchFormat.OPEN_ENDED,
      deuceRule: scoring.DeuceRule.GOLDEN_POINT,
      status: scoring.MatchStatus.OPEN_ENDED,
      history: hist
    }));
    store.updateMatchMetadata(matchId, { partner: 'Sam' });
  }

  // Wrap syncHandler to also test tiny non-zero Clutch Impact (0.04 / -0.04) where displayed label is 0.0%
  const wrappedHandler = {
    handleConfigMessage(msg, respond) {
      syncHandler.handleConfigMessage(msg, (reply) => {
        if (msg && msg.type === 'get_match_detail' && reply && reply.ok && reply.detail && reply.detail.analytics) {
          reply.detail.analytics.clutch_impact = {
            me: 0.04,
            partner: -0.04,
            team: 0,
            opponents: 0.8,
            expected_net: -0.8
          };
        }
        respond(reply);
      });
    }
  };

  const page = mountConfigPage(wrappedHandler, pebbleHarness);
  await page.flushMicrotasks();

  // 1) Aggregate Stats Per-Match Averages & Partner Chemistry
  page.elements.get('tab-stats').click();
  await page.flushMicrotasks();
  const statsHtml = page.elements.get('stats-content').innerHTML;

  assert.doesNotMatch(statsHtml, /\+0\.0\b/, 'Aggregate Stats must never render +0.0');
  assert.doesNotMatch(statsHtml, /-0\.0\b/, 'Aggregate Stats must never render -0.0');

  const avgCells = [...statsHtml.matchAll(/<td class="(net-pos|net-neg|net-zero)">(0\.0)<\/td>/g)];
  assert.ok(avgCells.length >= 4, 'Tiny rounded-to-zero averages must render 0.0');
  for (const m of avgCells) {
    assert.equal(m[1], 'net-zero', 'Rounded 0.0 average must use neutral net-zero class');
  }

  // 2) Clutch Impact tiny non-zero (0.04 / -0.04) -> 0.0% label, net-zero class, and NO colored bar
  await page.window.PadelCompanion.openMatchDetail(2101);
  await page.flushMicrotasks();
  const detailEl = page.elements.get('detail-content');
  clickDelegated(detailEl, { 'data-timeline-mode': 'win_probability' });
  const wpHtml = detailEl.innerHTML;

  const meImpactRow = wpHtml.match(/<div[^>]*data-clutch-impact="me"[^>]*>[\s\S]*?<\/div>/)[0];
  assert.match(meImpactRow, /class="clutch-impact-val net-zero">0\.0%</);
  assert.doesNotMatch(meImpactRow, /clutch-bar-fill/, '0.0% Clutch Impact row must not render a colored bar');

  const partnerImpactRow = wpHtml.match(/<div[^>]*data-clutch-impact="partner"[^>]*>[\s\S]*?<\/div>/)[0];
  assert.match(partnerImpactRow, /class="clutch-impact-val net-zero">0\.0%</);
  assert.doesNotMatch(partnerImpactRow, /clutch-bar-fill/, '0.0% negative Clutch Impact row must not render a colored bar');

  const oppImpactRow = wpHtml.match(/<div[^>]*data-clutch-impact="opponents"[^>]*>[\s\S]*?<\/div>/)[0];
  assert.match(oppImpactRow, /class="clutch-impact-val net-pos">\+0\.8%/);
  assert.match(oppImpactRow, /clutch-bar-fill is-pos/, 'Non-zero Clutch Impact row must render its bar');
});

test('config.html flips Super-Tiebreak Set divider label to text-anchor="end" before right SVG edge', async () => {
  const storage = createMockStorage();
  const store = matchStoreMod.createMatchStore(storage);
  const pebbleHarness = { onPushToConfig: null };
  const mockPebble = { sendAppMessage() {}, sendConfigMessage() {} };
  const syncHandler = syncHandlerMod.createSyncHandler({ pebble: mockPebble, store });
  const O = scoring.PointOutcome;

  // Construct a 3-set SUPER_TIEBREAK match where Set 1 = 40 pts (6-4), Set 2 = 40 pts (4-6),
  // and Super-Tiebreak = 16 pts (10-6). Total = 96 pts; STB divider is at point 80:
  // bx = 36 + (80 / 96) * 312 = 296 (which is within 64px of the 360px right edge and would clip "Super-Tiebreak" if left-anchored).
  const hist = [];
  function pushGame(winnerOutcome) {
    for (let i = 0; i < 4; i += 1) hist.push(winnerOutcome);
  }
  // Set 1: 6-4 (40 pts)
  for (let g = 0; g < 4; g += 1) { pushGame(O.ME_WINNER); pushGame(O.OPP_WINNER); }
  pushGame(O.ME_WINNER);
  pushGame(O.ME_WINNER);
  // Set 2: 4-6 (40 pts)
  for (let g = 0; g < 4; g += 1) { pushGame(O.ME_WINNER); pushGame(O.OPP_WINNER); }
  pushGame(O.OPP_WINNER);
  pushGame(O.OPP_WINNER);
  // Super-Tiebreak: 10-6 (16 pts)
  for (let p = 0; p < 6; p += 1) { hist.push(O.ME_WINNER); hist.push(O.OPP_WINNER); }
  for (let p = 0; p < 4; p += 1) { hist.push(O.ME_WINNER); }

  syncHandler.handleAppMessage(makeSyncPayload({
    matchId: 2201,
    startTs: 1705100000,
    endTs: 1705104200,
    format: scoring.MatchFormat.SUPER_TIEBREAK,
    deuceRule: scoring.DeuceRule.GOLDEN_POINT,
    status: scoring.MatchStatus.COMPLETED,
    history: hist
  }));

  const page = mountConfigPage(syncHandler, pebbleHarness);
  await page.flushMicrotasks();
  await page.window.PadelCompanion.openMatchDetail(2201);
  await page.flushMicrotasks();

  const detailHtml = page.elements.get('detail-content').innerHTML;
  const stbTextMatch = detailHtml.match(/<text class="timeline-set-label" x="([^"]+)" y="[^"]+" text-anchor="([^"]+)">Super-Tiebreak<\/text>/);
  assert.ok(stbTextMatch, 'Match Timeline must render Super-Tiebreak Set divider label');
  assert.equal(stbTextMatch[2], 'end', 'Super-Tiebreak divider near right SVG edge must flip to text-anchor="end" to avoid clipping');
  assert.ok(Number(stbTextMatch[1]) < 296, 'Right-aligned Super-Tiebreak label must be placed left of the divider line');
});
