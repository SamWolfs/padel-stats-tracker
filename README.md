# Padel Stats (`padel-stats`)

Offline-capable padel match stat tracker and scorekeeper for the **Pebble Time 2
(`emery`)**, paired with an offline phone companion bundled directly inside the
`.pbw` for the **Core Pebble** mobile app.

## Screenshots

| Scoring | Match Summary | Match Menu | Watch Settings |
|:-------:|:-------------:|:----------:|:--------------:|
| ![Scoring screen](./store/screenshots/emery_01_scoring.png) | ![Match Summary screen](./store/screenshots/emery_02_summary.png) | ![Match Menu screen](./store/screenshots/emery_03_menu.png) | ![Watch Settings screen](./store/screenshots/emery_04_settings.png) |

## Features

- **Eyes-free on-court tracking:** Log all six **Point Outcomes** (**Me**,
  **Partner**, and **Opponents** **Winners** and **Unforced Errors**) via
  physical button gestures with outcome-bound haptics and a `400ms` debounce.
- **Deterministic padel scoring & Undo:** Supports **Best of 3**, **Best of 3 +
  Super-Tiebreak**, and **Open-Ended** **Match Formats**, **Golden Point** or
  **Advantage** **Deuce Rules**, `6-6` **Tiebreaks**, and multi-step Undo across
  every scoring boundary.
- **Offline-first sync:** Persists the active **Match** on every **Point** and
  buffers up to 10 finished **Match Records** in watch flash until the phone
  reconnects over `AppMessage`.
- **Bundled offline companion:** Manifest v2 `configPage` (`config.html`) backed
  by PebbleKit JS (`pkjs`) `localStorage` with **Match** history, per-**Set**
  breakdowns, **Partner**/**Opponents**/notes metadata, **Partner**-filtered
  aggregate stats, remappable **Button Mapping**, watch settings, and JSON/CSV
  backup & restore.

## Prerequisites

- **Pebble SDK & `pebble-tool` 5.5+** with an `emery`-capable SDK (e.g. SDK
  4.44+):
  - Install `pebble-tool` (for example with `uv tool install pebble-tool`).
  - Install the Pebble SDK: `pebble sdk install latest`.
- **GCC (`gcc`)** with C99 support — for running the host C unit tests.
- **Node.js 18+** — for running the built-in `node --test` JavaScript test
  suite.

This project has zero third-party `npm` dependencies (`"dependencies": {}` in
`package.json`), so `npm install` is not required.

## Project Layout

```text
.
├── package.json       # Pebble Manifest v2 app config, messageKeys, and test scripts
├── wscript            # Pebble SDK / Waf build rules for emery + pkjs bundling
├── config.html        # Bundled offline Manifest v2 companion dashboard
├── LICENSE            # MIT License
├── CHANGELOG.md       # Release notes
├── .github/workflows/ # CI checks (C99 tests, JS tests, and pebble build)
├── resources/         # Watchapp image assets (25x25 launcher menu icon)
├── store/             # Repebble App Store icons, emery screenshots, and listing metadata
├── src/
│   ├── c/             # Native C watchapp (scoring, storage, sync, haptics, UI)
│   └── pkjs/          # PebbleKit JS bridge, scoring replay, archive, backup
├── tests/             # Host C99 tests, Node.js tests, and shared golden vectors
├── GLOSSARY.md        # Canonical domain terminology
└── docs/
    ├── adr/           # Architecture Decision Records
    └── feat/          # Feature & technical specifications
```

## Build

Compile the `emery` C binary, bundle `src/pkjs/`, and package `config.html` into
a `.pbw` archive under `build/`:

```bash
pebble build
```

Pebble names the output bundle after the working directory (for example
`build/stats.pbw`). To remove build outputs:

```bash
pebble clean
```

> **Note:** `src/pkjs/*.js` is bundled by the Pebble SDK's Webpack 1 / Acorn 3
> toolchain, so files under `src/pkjs/` must stay ES5/ES2015-compatible.

## Testing

Run the full C and JavaScript test suite (including C ↔ JS score parity against
`tests/golden_vectors.json`):

```bash
npm test
```

Run either suite individually:

```bash
npm run test:c    # Compiles & runs all 7 host C99 test binaries (-Wall -Wextra -Werror)
npm run test:js   # Runs all 6 Node.js test suites via node --test
```

## Running in the Emulator

Build, install, and launch on the `emery` emulator while streaming watch and
`pkjs` logs:

```bash
pebble build && pebble install --emulator emery --logs
```

Useful emulator commands:

```bash
pebble emu-button click up   # Simulate button presses (up, select, down, back)
pebble screenshot            # Capture the current emulator framebuffer
pebble logs --emulator emery
pebble kill                  # Stop the running emulator
```

To inspect the companion page locally during development, run
`pebble emu-app-config` to open `config.html` in a browser; full Manifest v2
`configmessage` two-way messaging with `pkjs` requires the **Core Pebble** phone
app.

## Deploying to a Watch

The bundled Manifest v2 `configPage` companion requires the **Core Pebble**
phone app (legacy Rebble mobile apps ignore Manifest v2 `configPage`).

### Option 1: CloudPebble Dev Connection (Recommended)

Routes installs and logs through the CloudPebble proxy using your Pebble
account, so your computer and phone do not need to be on the same network:

1. In the **Core Pebble** phone app, sign in under **Settings > General > Sign
   In**.
2. Open the **Devices** tab, tap the three-dot menu next to your watch, and
   toggle on **Dev Connection** (status will show **Connected to CloudPebble**).
3. Authenticate locally once, then build and install:

```bash
pebble login
pebble build && pebble install --cloudpebble --logs
```

You can export `PEBBLE_CLOUDPEBBLE=1` to omit `--cloudpebble` on subsequent
runs.

### Option 2: Direct LAN Connection

If your computer and phone are on the same Wi-Fi network and you prefer not to
route through CloudPebble, pass the phone's local IP address shown in the mobile
app's developer settings:

```bash
pebble build && pebble install --phone <PHONE_IP> --logs
```

You can also export `PEBBLE_PHONE=<PHONE_IP>` to omit `--phone` on subsequent
runs.

### Option 3: Sideload the `.pbw`

1. Run `pebble build`.
2. Transfer the generated `.pbw` file from `build/` (e.g. `build/stats.pbw`) to
   your phone.
3. Open the `.pbw` file with the **Core Pebble** phone app to install it onto
   your Pebble Time 2.

## Publishing to the Repebble App Store

All store assets and listing metadata live under [`store/`](./store/listing.md):

- Store icons: `store/icon-80x80.png` (`iconSmall`) and
  `store/icon-144x144.png` (`iconLarge`)
- `emery` (`200x228`) screenshots: `store/screenshots/emery_*.png`
- Store description: [`store/description.txt`](./store/description.txt)
- Release notes: [`store/release_notes.txt`](./store/release_notes.txt)

### Publish via `pebble publish` (Recommended)

1. Authenticate once with your Repebble account:

```bash
pebble login
```

2. Build a clean release `.pbw` (bump `"version"` in `package.json` and update
   `CHANGELOG.md` for new releases; keep `pebble.uuid` unchanged):

```bash
pebble clean && pebble build
```

3. For the **first release** (creates the listing on
   `appstore-api.repebble.com`):

```bash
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
  --screenshots store/screenshots/emery_*.png \
  --release-notes "$(cat store/release_notes.txt)"
```

For **subsequent releases** or metadata-only edits (`pebble app-update`), see
[store/listing.md](./store/listing.md).

### Publish via Web Dashboard

You can also upload the compiled `.pbw`, icons, screenshots, and description
from `store/` manually in the **Pebble Developer Dashboard**
(`https://developer.repebble.com/dashboard` /
`https://appstore-api.repebble.com/dashboard`).

## Default Watch Controls

The six `UP`/`DOWN` gestures can be remapped 1-to-1 from the phone companion
(**Button Mapping**). Haptic patterns stay bound to the **Point Outcome**.

| Button   | Gesture      | Default Action                     |
|:---------|:-------------|:-----------------------------------|
| `UP`     | Single Click | **Me** **Winner** (`+1 Our Team`)  |
| `UP`     | Double Click | **Partner** **Winner**             |
| `UP`     | Long Press   | **Opponents** **Unforced Error**   |
| `DOWN`   | Single Click | **Me** **Unforced Error**          |
| `DOWN`   | Double Click | **Partner** **Unforced Error**     |
| `DOWN`   | Long Press   | **Opponents** **Winner**           |
| `SELECT` | Single Click | Undo last **Point**                |
| `SELECT` | Long Press   | Open **Match Menu**                |
| `BACK`   | Double Click | Exit app (single click shows hint) |

## Documentation

- [Technical Specification](./docs/feat/padel-stats.md)
- [Domain Glossary](./GLOSSARY.md)
- [Repebble App Store Listing](./store/listing.md)
- [Changelog](./CHANGELOG.md)
- [ADR 0001: Event-Sourced Point Log](./docs/adr/0001-event-sourced-point-log.md)
- [ADR 0002: Bundled PebbleKit JS Companion and Watch Flash Sync Queue](./docs/adr/0002-bundled-pkjs-companion-and-flash-sync-queue.md)

## License

MIT — see [LICENSE](./LICENSE).
