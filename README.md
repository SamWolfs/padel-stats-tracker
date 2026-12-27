# Technical Specification: Pebble Padel Match Stat Tracker (`padel-stats`)

See [GLOSSARY.md](./GLOSSARY.md) for canonical domain terminology and
[docs/adr/](./docs/adr/) for key architectural decisions:

* [ADR 0001: Event-Sourced Point Log](./docs/adr/0001-event-sourced-point-log.md)
* [ADR 0002: Bundled PebbleKit JS Companion and Watch Flash Sync Queue](./docs/adr/0002-bundled-pkjs-companion-and-flash-sync-queue.md)

## 1. Overview & Target Hardware

Build an offline-capable native C watchapp and bundled PebbleKit JS (`pkjs`)
phone companion for the **Pebble Time 2 (`emery`, 200×228 color display)**
paired with the **Core Pebble phone app**.

* **Target platform:** `emery` only (`"targetPlatforms": ["emery"]`),
  single-user personal tool (layout coordinates still computed dynamically from
  `layer_get_bounds()`).
* **On-court watchapp:** Tracks 6 high-leverage **Point Outcomes** via eyes-free
  physical button inputs (customizable from the phone companion), outcome-bound
  haptic feedback (with a global disable toggle), automatic padel scorekeeping,
  and deterministic multi-step Undo.
* **Phone companion:** Bundled Manifest v2 `configPage` inside the `.pbw` (100%
  offline, zero servers) for archiving historic **Match Records**, viewing
  per-set breakdowns and momentum, tagging **Partner**/**Opponents**/notes,
  reviewing aggregate stats, configuring watch defaults & **Button Mapping**,
  and exporting/importing JSON/CSV backups.

## 2. Project Structure & Tooling

* **Language:** C (Pebble SDK / `pebble-tool` 5.5+) + JavaScript/HTML/CSS
  (`pkjs` & bundled `configPage`)
* **Target Platform:** `emery` (Pebble Time 2, 200×228 color)
* **Manifest (`package.json`):**
  * `"targetPlatforms": ["emery"]`
  * `"capabilities": ["configurable"]`
  * `"manifestVersion": 2`
  * `"configPage": "config.html"`
  * `"enableMultiJS": true`
  * `"messageKeys": [...]` (match sync, ACK, and watch settings)
* **Key Files:**
  * `package.json` — Pebble Manifest v2 watchapp configuration
  * Build script (`CMakeLists.txt` / `wscript` matching the local Pebble SDK)
  * `src/c/scoring.h`, `src/c/scoring.c` — Pure, host-testable deterministic
    padel scoring & replay engine
  * `src/c/storage.h`, `src/c/storage.c` — Active match persistence, settings,
    and 10-match offline flash sync queue
  * `src/c/sync.h`, `src/c/sync.c` — `AppMessage` protocol for match flushing,
    ACK handling, and companion settings updates
  * `src/c/main.c` — Watchapp UI (200×228 scoring screen, **Match Summary**,
    **Match Menu**), input handling, and haptics
  * `src/pkjs/index.js` — `AppMessage` receiver, `match_id` deduplication,
    `localStorage` archive, settings push, and `configPage` message bridge
  * `src/pkjs/scoring.js` — Deterministic JS replay engine mirroring
    `src/c/scoring.c`
  * `config.html` — Bundled offline companion dashboard UI
  * `tests/golden_vectors.json` + C/JS test runners — Shared golden test vectors
    ensuring exact C ↔ JS score parity

## 3. Core Domain Model & Data Structures

### 3.1 Teams & Point Outcomes (6-Outcome Matrix)

Stats track **Our Team** (split into **Me** and **Partner**) against
**Opponents** (tracked as a single pair). Serve tracking is intentionally out of
scope: forced errors are merged into **Winners**, and double faults are recorded
as **Unforced Errors**.

```c
typedef enum {
  OUTCOME_ME_WINNER = 0,      // Default UP: Single Click  (+1 Our Team)
  OUTCOME_PARTNER_WINNER,     // Default UP: Double Click  (+1 Our Team)
  OUTCOME_OPP_UE,             // Default UP: Long Press    (+1 Our Team)
  OUTCOME_ME_UE,              // Default DOWN: Single Click (+1 Opponents)
  OUTCOME_PARTNER_UE,         // Default DOWN: Double Click (+1 Opponents)
  OUTCOME_OPP_WINNER,         // Default DOWN: Long Press   (+1 Opponents)
  OUTCOME_COUNT
} PointOutcome;

typedef enum {
  FORMAT_BEST_OF_3 = 0,       // Default: first to 2 sets
  FORMAT_SUPER_TIEBREAK,      // Best of 3 with 10-pt Super-Tiebreak 3rd set
  FORMAT_OPEN_ENDED           // Continuous sets (capped cleanly at 5 sets)
} MatchFormat;

typedef enum {
  DEUCE_GOLDEN_POINT = 0,     // Default: 40-40 decided by next point
  DEUCE_ADVANTAGE             // Standard Ad-In / Ad-Out
} DeuceRule;

typedef enum {
  STATUS_COMPLETED = 0,       // Win condition satisfied (counts for W/L + averages)
  STATUS_INCOMPLETE,          // Ended early via Finish & Save (averages only)
  STATUS_OPEN_ENDED           // Saved from Open-Ended format (averages only)
} MatchStatus;
```

### 3.2 Event-Sourced Active Match & Persistence

Pebble persistent storage caps each key at `PERSIST_DATA_MAX_LENGTH`
(**256 bytes**). To support marathon matches up to **512 points** while staying
compact and crash-safe:

* Pack two 4-bit `PointOutcome` values per byte (`uint8_t packed_history[256]`,
  holding up to `MAX_HISTORY = 512` points in exactly one 256-byte persist key).
* Persist active match metadata (`match_id`, `start_timestamp`, `MatchFormat`,
  `DeuceRule`, `history_len`) in a separate small metadata key on every state
  mutation so accidental exits or battery loss never lose match progress.
* Derived state (`stats[OUTCOME_COUNT]`, current game points,
  `SetScore sets[MAX_SETS]`, `current_set`, `is_tiebreak`, `is_super_tiebreak`,
  `is_complete`) is computed deterministically by replaying
  `history[0 .. history_len - 1]` from `0-0`.

```c
#define MAX_HISTORY 512
#define MAX_SETS 5
#define MAX_SYNC_QUEUE 10

typedef struct {
  uint8_t my_games;
  uint8_t opp_games;
} SetScore;

typedef struct {
  uint32_t match_id;          // Unique ID (start_timestamp + monotonic counter)
  uint32_t start_timestamp;
  MatchFormat format;         // Locked once history_len > 0
  DeuceRule deuce_rule;       // Locked once history_len > 0
  uint16_t history_len;       // 0 .. MAX_HISTORY
  uint8_t packed_history[MAX_HISTORY / 2]; // 4 bits per PointOutcome
} ActiveMatchLog;

typedef struct {
  uint16_t stats[OUTCOME_COUNT];
  uint8_t my_points;          // 0=0, 1=15, 2=30, 3=40, 4=Ad (or integer in tiebreak)
  uint8_t opp_points;
  bool is_tiebreak;
  bool is_super_tiebreak;
  bool is_complete;
  bool our_team_won;
  SetScore sets[MAX_SETS];
  uint8_t current_set;        // 0-indexed
} DerivedMatchState;
```

### 3.3 Undo, Rule Locking & Capacity Guard

* **On Point Logged:** Append `PointOutcome` to `packed_history`, increment
  `history_len`, advance `DerivedMatchState`, and persist.
* **On Undo (`SELECT` single click):** If `history_len == 0`, perform a silent
  no-op. Otherwise decrement `history_len`, zero `DerivedMatchState`, replay
  `history[0 .. history_len - 1]`, and persist. Works identically across deuce,
  tiebreaks, set boundaries, and **Match Complete** (reopening a completed match
  if match point was misclicked).
* **Rule Locking:** Changing default **Match Format** or **Deuce Rule** (from
  watch Settings or phone companion) applies immediately when
  `history_len == 0`; once a match has started (`history_len > 0`), changes
  apply starting on the next match so replay never rewrites prior score history.
* **512-Point Cap:** If `history_len == MAX_HISTORY`, reject further point
  logging with a visual warning (and warning buzz if haptics are enabled) while
  keeping Undo and Finish & Save active.

## 4. Padel Scoring Rules Engine

1. **Standard Game:** `0 -> 15 -> 30 -> 40 -> Game`. At `40-40`:
   * **Golden Point** (default): next point wins the **Game**.
   * **Advantage**: side must win two consecutive points (`Ad-In` / `Ad-Out`) to
     win the **Game**.
2. **Set Win Condition:** First side to `6` games with a `2-game` margin (`6-4`,
   `7-5`).
3. **Tiebreak (`6-6`):** Automatically enter `is_tiebreak = true`. Points
   increment numerically (`1, 2, 3...`). First side to `7` points with a
   `2-point` margin wins the **Tiebreak** and the **Set** (`7-6`).
4. **Match Formats:**
   * **Best of 3 (default):** First side to win `2` **Sets** wins the **Match**.
   * **Best of 3 + Super-Tiebreak:** If sets reach `1-1`, the 3rd set is played
     as a single **Super-Tiebreak** (`is_super_tiebreak = true`) to `10` points
     with a `2-point` margin (recorded as the deciding set score).
   * **Open-Ended:** Continuous **Sets** with no automatic match end, capped
     cleanly at `5` completed sets so the user can **Finish & Save** without
     overflowing `sets[MAX_SETS]`.
5. **Match Complete:** Once a side satisfies the format win condition, new point
   inputs lock and the watch automatically opens the **Match Summary** screen
   (`SELECT` still undoes match point to reopen; primary confirmation executes
   **Save & New Match**).

## 5. Watch Input Mapping, Ergonomics & Haptics

### 5.1 Button Subscriptions (`ClickConfigProvider`)

To avoid single/multi-click double-fire conflicts in Pebble's `ClickRecognizer`:

* Subscribe `BUTTON_ID_UP` and `BUTTON_ID_DOWN` with
  `window_multi_click_subscribe(btn, 1, 2, 280, true, multi_click_handler)` and
  `window_long_click_subscribe(btn, 500, long_click_handler, NULL)` (do **not**
  separately subscribe `window_single_click_subscribe` on `UP`/`DOWN`). Branch
  on `click_number_of_clicks_counted(recognizer)` (`1` vs `2`).
* **Multi-click timeout:** `280ms`.
* **Long-press delay:** `500ms` (`UP`/`DOWN`), `800ms` (`SELECT`).
* **Cooldown Debounce:** Ignore `UP`/`DOWN` inputs within `400ms` of a
  registered point to prevent grip-shift double-logs. Cooldown **never** blocks
  `SELECT` (Undo).

| Physical Button  | Gesture            | Default Binding        | Notes                                                               |
|:-----------------|:-------------------|:-----------------------|:--------------------------------------------------------------------|
| `BUTTON_ID_UP`   | Single Click       | `OUTCOME_ME_WINNER`    | Remappable (1-to-1 permutation of the 6 `UP`/`DOWN` gestures)       |
| `BUTTON_ID_UP`   | Double Click       | `OUTCOME_PARTNER_WINNER` | Remappable                                                        |
| `BUTTON_ID_UP`   | Long Press (500ms) | `OUTCOME_OPP_UE`       | Remappable                                                          |
| `BUTTON_ID_DOWN` | Single Click       | `OUTCOME_ME_UE`        | Remappable                                                          |
| `BUTTON_ID_DOWN` | Double Click       | `OUTCOME_PARTNER_UE`   | Remappable                                                          |
| `BUTTON_ID_DOWN` | Long Press (500ms) | `OUTCOME_OPP_WINNER`   | Remappable                                                          |
| `BUTTON_ID_SELECT` | Single Click     | Undo Last Point        | Fixed system control; silent no-op at `0` points                    |
| `BUTTON_ID_SELECT` | Long Press (800ms) | Open **Match Menu**  | Fixed system control                                                |
| `BUTTON_ID_BACK` | Single Click       | Intercepted / No-op    | Shows brief `"2x BACK to exit"` footer hint                         |
| `BUTTON_ID_BACK` | Double Click       | Exit App               | Fixed system control; prevents wrist flexion exits mid-match        |

### 5.2 Configurable Button Mapping

* The phone companion lets the user remap the 6 `UP`/`DOWN` gestures as a strict
  **1-to-1 permutation** across the 6 **Point Outcomes** (no duplicates or
  unmapped outcomes).
* Updated **Button Mappings** pushed from the phone take effect immediately
  (even mid-match), since they only affect future button presses.

### 5.3 Haptic Feedback (`vibes_enqueue_custom_pattern`)

Haptic patterns remain bound to the **Point Outcome** (not the physical button),
so tactile feedback always confirms *what* was logged even when buttons are
remapped:

* **`OUTCOME_ME_WINNER`:** 1 crisp short pulse (`{50}`)
* **`OUTCOME_PARTNER_WINNER`:** 2 crisp short pulses (`{45, 50, 45}`)
* **`OUTCOME_OPP_UE`:** 1 medium + 1 short pulse (`{110, 50, 45}`)
* **`OUTCOME_ME_UE`:** 1 heavy long pulse (`{200}`)
* **`OUTCOME_PARTNER_UE`:** 2 heavy pulses (`{150, 60, 150}`)
* **`OUTCOME_OPP_WINNER`:** 1 long + 1 heavy pulse (`{220, 60, 120}`)
* **Undo:** 3 rapid micro-pulses (`{30, 35, 30, 35, 30}`)
* **Set / Match Won Milestone:** Subtle double-tap celebratory pulse appended
  after the point haptic.
* **Global Haptics Toggle:** `haptics_enabled` (default `true`), configurable
  from both the phone companion and the watch **Settings** menu. When `false`,
  **all** vibrations are silenced everywhere in the app (visual feedback only).

## 6. Watch UI & Screen Flows (`emery` 200×228 Color)

High-contrast palette (`GColorBlack` background, `GColorWhite` primary text,
`GColorMintGreen` for Won stats, `GColorSunsetOrange` / `GColorRed` for Lost
stats) using `FONT_KEY_BITHAM_30_BLACK`, `FONT_KEY_GOTHIC_24_BOLD`, and
`FONT_KEY_GOTHIC_18_BOLD`.

### 6.1 Main Scoring Screen (2-Row Scoreboard + 6-Stat Grid)

```text
+------------------------------------+
| 6-4  4-6  3-2          [GP]  (*)   |  <- Scoreboard Row 1: Sets, rule badge, unsynced dot
|              30 - 15               |  <- Scoreboard Row 2: Large game / TB / STB score
+------------------------------------+
| + WON (UP)       | - LOST (DN)     |  <- Semantically fixed Won/Lost headers*
|                  |                 |
| Me W:        12  | Me UE:      09  |  <- 2-Column Stat Grid
| Ptr W:       07  | Ptr UE:     06  |     Highlights most recently incremented row
| Opp UE:      11  | Opp W:      08  |     for 1.5s via AppTimer
+------------------------------------+
| Last: Me UE        Hold SEL: Menu  |  <- Footer Status Bar (or "2x BACK to exit")
+------------------------------------+
```

*\*When a custom **Button Mapping** crosses `UP`/`DOWN` polarity, column headers simplify to `+ WON` / `- LOST` while keeping the grid semantically fixed.*

### 6.2 Match Summary Screen

Accessible anytime from the **Match Menu** and opened automatically on
**Match Complete**:

* Displays set scores, total points played, **Me** / **Partner** / **Opponents**
  Winner & Unforced Error totals, and **Net Differential** (`W - UE`).
* When opened via **Match Complete**: `SELECT` undoes match point and returns to
  the active scoring screen; primary confirm archives the **Match Record** into
  the sync queue (triggering immediate BLE sync if connected) and starts a fresh
  `0-0` match with the latest default rules.

### 6.3 Match Menu (`Hold SELECT` 800ms)

Scrollable 5-item menu:

1. **Match Summary** — View live totals and **Net Differential**.
2. **Finish & Save Match** — Archives the current match (`STATUS_COMPLETED`,
   `STATUS_INCOMPLETE`, or `STATUS_OPEN_ENDED`) into the offline sync queue and
   starts a fresh match. Disabled when `history_len == 0`.
3. **Discard & Reset** — Clears the current match without saving (behind an
   explicit confirmation screen).
4. **Settings** — Configure default **Match Format**, default **Deuce Rule**,
   and **Haptics On/Off**.
5. **Sync Status** — Displays pending unsynced match count (`0..10`) and
   provides a manual **Sync Now** trigger.

## 7. Offline Sync & Phone Companion (`pkjs` + `configPage`)

### 7.1 Watch-Side Offline Sync Queue & `AppMessage` Protocol

Because `AppMessage` is real-time only and the phone is often in a bag on court:

* Finished/saved matches are written to a **persistent 10-match Sync Queue** on
  watch flash (each storing its `match_id`, `start_timestamp`, `end_timestamp`,
  `MatchFormat`, `DeuceRule`, `MatchStatus`, `history_len`, and nibble-packed
  point log).
* If all 10 queue slots are full, the watch displays `Queue full — sync phone`
  and prompts before dropping the oldest unsynced record rather than silently
  overwriting data.
* Whenever the watchapp launches or regains phone connectivity
  (`connection_service_subscribe`), it automatically flushes queued matches over
  `AppMessage` (~300 bytes per match, bounded outbox buffer ~1024 bytes).
* `pkjs` persists each received match to `localStorage`, deduplicating
  idempotently on `match_id`, and replies with an explicit ACK containing
  `match_id`. The watch removes a record from flash only upon receiving that
  ACK.
* No live mid-match BLE streaming (maximizes battery life and on-court
  reliability).

### 7.2 Bundled `configPage` Companion Dashboard

Packaged inside the `.pbw` (`"configPage": "config.html"`) using Manifest v2
two-way messaging (`Pebble.sendMessage("pkjs", ...)` ↔ `configmessage`) so it
runs 100% offline without URL-length limits:

1. **Match History:** Chronological list of **Match Records** showing date,
   final set scores, W/L or **Match Status** badge (`Completed` / `Incomplete` /
   `Open-Ended`), **Partner**, and **Opponents**.
2. **Match Detail:** Replays the synced point log in JS to show overall and
   per-set **Winner** / **Unforced Error** breakdowns, **Net Differential**, and
   point-by-point / game-by-game score progression.
3. **Post-Match Metadata Editing:** Edit **Partner** name, **Opponents**,
   court/location, and match notes on the phone, or delete unwanted records.
4. **Aggregate Stats:** Career win rate (**Completed** matches only), average
   **Winners**, **Unforced Errors**, and **Net Differential** across all saved
   matches, filterable by **Partner**.
5. **Watch Settings:** Configure default **Match Format**, default
   **Deuce Rule**, **Button Mapping** (1-to-1 permutation editor with
   reset-to-defaults), and **Haptics On/Off** — pushed to the watch over
   `AppMessage`.
6. **Backup & Restore:** Export history as JSON or CSV and import JSON backups,
   providing **both** file download buttons **and** one-tap
   **Copy JSON / Copy CSV** + **Paste JSON** fallbacks for embedded mobile
   WebViews.

## 8. Implementation & Verification Plan

1. **Scaffold & Golden Vectors:** Initialize Pebble Manifest v2 project
   (`package.json`, build config, `src/c/`, `src/pkjs/`, `config.html`) and
   create `tests/golden_vectors.json` covering standard games, Golden Point,
   Advantage, 6-6 Tiebreaks, 1-1 Super-Tiebreaks, Open-Ended 5-set cap, and
   multi-boundary Undo.
2. **Pure Scoring Engines (C + JS):** Implement `src/c/scoring.c` and
   `src/pkjs/scoring.js`, verifying 100% identical results against all golden
   test vectors.
3. **Watch Storage, Sync & Controls:** Implement nibble-packed active match
   persistence, 10-match flash sync queue with `match_id` ACK/dedup,
   `ClickConfigProvider` (`multi_click(1, 2)` + `long_click`), remappable
   **Button Mapping**, global haptics toggle, and 2x `BACK` exit guard.
4. **Watch UI (`emery` 200×228):** Build the 2-row scoreboard, semantically
   fixed 6-stat grid with 1.5s highlight flash, **Match Summary**, and 5-item
   **Match Menu**.
5. **Companion (`pkjs` + `config.html`):** Implement `AppMessage`
   sync/ACK/settings push, `localStorage` archive,
   History/Detail/Metadata/Aggregate views, **Button Mapping** editor, and
   JSON/CSV download + copy/paste backup.
6. **Build & Emulator Verification:**
   * Compile with `pebble build` (zero warnings/errors on `emery`).
   * Verify on `pebble install --emulator emery` using `pebble emu-button` and
     `pebble screenshot`:
     * Single, double, and long presses on `UP`/`DOWN` log exact outcomes
       (default and remapped) and obey `400ms` debounce without blocking
       `SELECT` Undo.
     * `SELECT` cleanly undoes points across game, tiebreak, set, and
       **Match Complete** boundaries.
     * Relaunching restores active match state and pending sync queue from
       flash.
     * Disconnected match finishes queue cleanly and flush idempotently to
       `pkjs` on reconnect.
     * `configPage` displays synced matches, edits metadata, pushes
       settings/mappings/haptics toggle to watch, and exports/imports JSON
       backups.
