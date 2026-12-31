# Repebble App Store Listing

Canonical metadata and assets for publishing **Padel Stats** to the Repebble App
Store (`https://apps.repebble.com` / `https://appstore-api.repebble.com`).

## Metadata

| Field           | Value                                                  |
|:----------------|:-------------------------------------------------------|
| App Title       | `Padel Stats`                                          |
| App Type        | Watchapp (`watchface: false`)                          |
| UUID            | `6b8e2f4a-9c31-4d7e-a512-3f9c84e1b720`                 |
| Category        | `health` (Health & Fitness)                            |
| Target Platform | `emery` (Pebble Time 2, `200x228`)                     |
| Manifest        | Manifest v2 (`usesPermissions: []`, bundled `config.html`) |
| Source Code URL | `https://github.com/SamWolfs/padel-stats-tracker`      |
| Support / Bugs  | `https://github.com/SamWolfs/padel-stats-tracker/issues` |
| License         | MIT (`LICENSE`)                                        |
| Description     | [description.txt](./description.txt)                   |
| Release Notes   | [release_notes.txt](./release_notes.txt)               |

## Assets

- **Small Icon (`80x80`):** [icon-80x80.png](./icon-80x80.png) (`--icon-small`)
- **Large Icon (`144x144`):** [icon-144x144.png](./icon-144x144.png)
  (`--icon-large`)
- **Legacy Small Icon (`48x48`):** [icon-48x48.png](./icon-48x48.png) (for
  legacy Rebble web portal if needed)
- **Watch Launcher Icon (`25x25`):**
  [menu_icon.png](../resources/images/menu_icon.png) (bundled in `.pbw`)
- **Screenshots (`emery`, `200x228`, unframed):**
  - [emery_01_scoring.png](./screenshots/emery_01_scoring.png) — Live scoring
    scoreboard and 6-stat grid
  - [emery_02_summary.png](./screenshots/emery_02_summary.png) — Match Summary
    with Winners, Unforced Errors, and Net Differential
  - [emery_03_menu.png](./screenshots/emery_03_menu.png) — Match Menu
  - [emery_04_settings.png](./screenshots/emery_04_settings.png) — Watch
    Settings (Format, Deuce Rule, Haptics)

## CLI Publishing Commands

Authenticate once with your Repebble account:

```bash
pebble login
```

### Initial Publication (Creates the App Listing)

```bash
pebble clean && pebble build
pebble publish \
  --pbw build/*.pbw \
  --non-interactive \
  --is-published \
  --name "Padel Stats" \
  --category health \
  --source "https://github.com/SamWolfs/padel-stats-tracker" \
  --description "$(cat store/description.txt)" \
  --icon-small store/icon-80x80.png \
  --icon-large store/icon-144x144.png \
  --screenshots \
    store/screenshots/emery_01_scoring.png \
    store/screenshots/emery_02_summary.png \
    store/screenshots/emery_03_menu.png \
    store/screenshots/emery_04_settings.png \
  --release-notes "$(cat store/release_notes.txt)"
```

### Subsequent Release Updates

1. Bump `"version"` in `package.json` (never change `pebble.uuid`), update
   `CHANGELOG.md`, and update `store/release_notes.txt`.
2. Build and upload the new release:

```bash
pebble clean && pebble build
pebble publish \
  --pbw build/*.pbw \
  --non-interactive \
  --is-published \
  --release-notes "$(cat store/release_notes.txt)"
```

### Updating Listing Metadata Without a New Release

```bash
pebble app-update \
  --name "Padel Stats" \
  --category health \
  --source "https://github.com/SamWolfs/padel-stats-tracker" \
  --description "$(cat store/description.txt)" \
  --icon-small store/icon-80x80.png \
  --icon-large store/icon-144x144.png
```
