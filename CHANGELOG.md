# Changelog

All notable changes to **Padel Stats** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-31

### Added

- Eyes-free on-court watchapp for Pebble Time 2 (`emery`) tracking all six
  padel **Point Outcomes** (**Me**, **Partner**, and **Opponents** **Winners**
  and **Unforced Errors**) with outcome-bound haptics, `400ms` debounce, and
  double-`BACK` exit protection.
- Deterministic padel scoring engine supporting **Best of 3**, **Best of 3 +
  Super-Tiebreak**, and **Open-Ended** formats, **Golden Point** and
  **Advantage** deuce rules, `6-6` tiebreaks, 512-point match logs, and
  multi-step Undo across every scoring boundary.
- Crash-safe active match persistence and a 10-match offline flash sync queue
  with idempotent `AppMessage` ACK flushing.
- Bundled offline Manifest v2 `configPage` companion dashboard (`config.html`)
  for the Core Pebble app with light/dark theme support, match history, per-set
  breakdowns, partner/opponents/notes tagging, partner-filtered aggregate stats,
  remappable 1-to-1 button mappings, watch settings, and JSON/CSV backup and
  restore.
- Launcher menu icon (`25x25`) and Repebble App Store listing assets.
