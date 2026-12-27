/* Padel Stats PebbleKit JS entry point (ES2015 for Webpack 1 / Acorn 3). */
var scoring = require('./scoring');

Pebble.addEventListener('ready', function () {
  console.log('Padel Stats PKJS ready (scoring v1, MAX_HISTORY=' + scoring.MAX_HISTORY + ')');
});
