/*
 * Shared validation helpers for PebbleKit JS modules (ES2015 CommonJS).
 */

function isIntegerInRange(v, min, max) {
  return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= min && v <= max;
}

module.exports = {
  isIntegerInRange: isIntegerInRange
};
