/* Padel Stats PebbleKit JS entry point (ES2015 for Webpack 1 / Acorn 3). */
var messageKeys = require('message_keys');
var matchStoreMod = require('./match_store');
var settingsStoreMod = require('./settings_store');
var syncHandlerMod = require('./sync_handler');

var store = matchStoreMod.createMatchStore(localStorage);
var settingsStore = settingsStoreMod.createSettingsStore(localStorage);
var syncHandler = syncHandlerMod.createSyncHandler({
  pebble: Pebble,
  store: store,
  settingsStore: settingsStore,
  messageKeys: messageKeys
});

Pebble.addEventListener('ready', function () {
  console.log('Padel Stats PKJS ready (stored matches=' + store.count() + ')');
  syncHandler.start();
});

Pebble.addEventListener('appmessage', function (event) {
  var payload = event && event.payload ? event.payload : null;
  var res = syncHandler.handleAppMessage(payload);
  if (res.accepted) {
    console.log('Padel Stats PKJS synced match_id=' + res.record.match_id +
      ' duplicate=' + res.duplicate + ' total=' + store.count());
  }
});

Pebble.addEventListener('configmessage', function (event) {
  var data = event ? event.data : null;
  syncHandler.handleConfigMessage(data, function (reply) {
    if (event && typeof event.respond === 'function') {
      event.respond(reply);
    }
  });
});
