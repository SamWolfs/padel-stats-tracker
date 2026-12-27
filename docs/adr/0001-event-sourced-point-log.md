# Event-Sourced Point Log for Scoring, Undo, and Sync

The watch records every **Point** as an append-only sequence of
**Point Outcomes** (up to 512 points per **Match**) and deterministically
replays that log from `0-0` to compute scores on Undo and in the phone
companion. Because replay depends on the match's **Match Format** and
**Deuce Rule**, both rules are locked once the first **Point** is logged.

## Considered Options

- **Mutable score state + reverse-scoring Undo + aggregated stat sync**: Avoids
  replaying points, but reverse-scoring across deuce, advantage, tiebreak, and
  set boundaries is error-prone, and syncing only totals loses per-set
  breakdowns and point-by-point momentum.
- **Event-sourced point log (chosen)**: Guarantees exact Undo across all scoring
  boundaries, fits 512 points in ~256 bytes (within Pebble's
  `PERSIST_DATA_MAX_LENGTH` per-key limit), and lets the phone companion
  reconstruct per-set stats and game progression from a single ~300-byte
  payload.

## Consequences

- **Match Format** and **Deuce Rule** cannot be changed mid-match without
  resetting; default changes apply immediately only while a match is at `0-0`.
- Both the watch (C) and phone companion (JS) implement the same scoring state
  machine and must stay in parity via shared golden test vectors.
- Matches are capped at 512 points; reaching the cap freezes new point logging
  with a warning while keeping Undo and Save available.
