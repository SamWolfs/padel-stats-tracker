# Bundled PebbleKit JS Companion and Watch Flash Sync Queue

The phone companion is built as a Manifest v2 bundled `configPage` inside the
`.pbw` backed by PebbleKit JS (`pkjs`) `localStorage` and JSON/CSV backup,
paired with a 10-match persistent sync queue on the watch that flushes over
`AppMessage` on reconnect with explicit `pkjs` acknowledgment and `match_id`
deduplication.

## Considered Options

- **Native PebbleKit Android/iOS companion using `DataLogging`**: `DataLogging`
  offers automatic watch-OS buffering (640 KB) without opening the watchapp, but
  cannot be consumed by `pkjs` and requires building and maintaining separate
  native mobile apps.
- **Hosted web app / cloud backend pushed via `pkjs` `XMLHttpRequest`**:
  Survives phone wipes and works from desktop browsers, but adds server hosting,
  authentication, and network dependency for a single-user offline-first
  watchapp.
- **Bundled Manifest v2 `configPage` + watch flash queue (chosen)**: Ships
  inside one `.pbw` for the Core Pebble phone app, runs 100% offline with zero
  servers, avoids `data:` URI length limits via live two-way `configPage`
  messaging, and handles disconnected court play cleanly via the watch's
  persistent storage.

## Consequences

- Requires the Core Pebble phone app (Manifest v2 `configPage` is ignored by
  legacy Rebble apps).
- Sync occurs when the watchapp is open and connected to the phone (not silently
  in the background while closed).
- `pkjs` `localStorage` survives watchapp reinstalls/updates but is cleared if
  the Pebble mobile app itself is uninstalled or the user switches phones, so
  the companion must provide JSON/CSV export and import (including clipboard
  copy/paste fallbacks for mobile WebViews).
