# Changelog

All notable changes to this plugin are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0] - 2026-12-02

### Added

- Folder-based sync relay: every device writes its own Token Monitor device record
  to `devices/<deviceId>-<hash>.json` and imports the records written by other
  devices, so Verysync (or any folder-sync tool) can carry data between machines.
- A local Token Monitor Hub on `127.0.0.1` (default port `17390`) that aggregates
  the relayed records, so the native dashboard, tray and Devices view show the
  combined data.
- Automatic switch of Token Monitor to **Connect to a hub** mode, with a `0600`
  backup of the previous sync settings and a **Disable and restore** action.
- Settings for the sync folder, local Hub port, minimum write interval and scan
  interval, editable from the plugin panel.
- Conflict handling: `*.sync-conflict-*.json` copies and multiple snapshots for one
  Device ID resolve to the newest `updatedAt`; the local device file is never
  re-imported.
- Status panel with per-device state, last export/import time, import errors and a
  warning when the app is not pointing at the local Hub.
- English, Simplified Chinese and Traditional Chinese UI.
- Unit tests for the relay, plus a CI workflow that syntax-checks every source file,
  runs the tests and verifies `manifest.json` is current.

[Unreleased]: https://github.com/zhouxiaobei123/token-monitor-folder-sync/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/zhouxiaobei123/token-monitor-folder-sync/releases/tag/v1.0.0
