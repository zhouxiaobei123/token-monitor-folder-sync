# Token Monitor — Folder sync plugin

[![CI](https://github.com/zhouxiaobei123/token-monitor-folder-sync/actions/workflows/ci.yml/badge.svg)](https://github.com/zhouxiaobei123/token-monitor-folder-sync/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Token Monitor](https://img.shields.io/badge/Token%20Monitor-%E2%89%A50.102.0-8b5cf6.svg)](https://javis-ai.com/token-monitor/)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-339933.svg)](https://nodejs.org/)

**English** · [简体中文](README.zh-CN.md)

Sync Token Monitor across devices through **微力同步 (Verysync)** or any folder-based
file-sync tool. It is an alternative to the built-in Hub / iCloud Drive options for
people whose devices cannot reach a common Hub.

The plugin runs the official Token Monitor Hub locally on `127.0.0.1` and switches
Token Monitor to **Connect to a hub** mode against it. Each device writes one
snapshot file into the shared folder; every device reads the other snapshots and
feeds them into its own local Hub. Because the local Hub already aggregates all
devices, Token Monitor’s **native dashboard, tray, Home modules and Devices view**
show the combined data — no separate dashboard is needed.

```
Device A                                   Device B
┌──────────────────────────┐               ┌──────────────────────────┐
│ Token Monitor (client)   │               │ Token Monitor (client)   │
│        │ HTTP            │               │        │ HTTP            │
│        ▼                 │               │        ▼                 │
│ Plugin: local Hub        │               │ Plugin: local Hub        │
│        │ export/import   │               │        │ export/import   │
└────────┼─────────────────┘               └────────┼─────────────────┘
         │                                          │
         └──────────► shared folder ◄───────────────┘
                    (微力同步 / Verysync)
                    devices/A-xxxx.json
                    devices/B-yyyy.json
```

## Contents

- [Requirements](#requirements)
- [Install](#install)
- [Setup with 微力同步](#setup-with-微力同步)
- [What is synced](#what-is-synced)
- [Data and privacy](#data-and-privacy)
- [Disable / uninstall](#disable--uninstall)
- [Troubleshooting](#troubleshooting)
- [Development and tests](#development-and-tests)
- [License](#license)

## Requirements

- Token Monitor **0.102.0 or newer** with plugins enabled.
- The plugin backend must be allowed to run in the background. Token Monitor asks
  for this when the plugin is first enabled; accept it, otherwise sync stops when
  the plugin page is closed.
- Token Monitor must be running on each device.
- A folder replicated by Verysync (or Syncthing, etc.) between the devices.

## Install

Use either form:

- **Folder import**: Token Monitor → Settings → Plugins → Import folder, select this
  directory, review the code and locations, then **Trust, install and enable**.
- **Package import**: build `folder-sync.tmplugin` with
  `node scripts/build-plugin-package.js` (the script is inside the Token Monitor
  repository) and import the file.

The plugin’s settings page opens automatically. Set the **Sync folder** to the local
path of the shared folder, then click **Enable folder sync**.

## Setup with 微力同步

1. Create a folder on one device, for example `D:\Sync\TokenMonitor`.
2. Add it to Verysync and share it with the other devices.
3. On every device, wait until Verysync creates the local copy of the folder.
4. Install this plugin on every device, set the **local path** of that folder, and
   click **Enable folder sync**.
5. Check that `devices/` contains one JSON file per device. Token Monitor’s Devices
   view should list them after the first upload.

The plugin writes:

```
<sync folder>/
  devices/
    my-laptop-1a2b3c4d5e.json   # one file per device
```

The file name includes a hash of the Device ID. Each device writes only its own
file; remote files are never rewritten. This keeps Verysync conflict copies rare.

## What is synced

- Token, cost, limits and per-device summaries that Token Monitor normally sends to
  a Hub.
- History used by the dashboard/trends (as carried in the device record).

Not synced in this version:

- Session conversation text (never uploaded by Token Monitor).
- Session titles (Token Monitor keeps them local by default).
- The shared subscription list (“what you pay”), model aliases/custom pricing and
  some per-device project/fixed-range pages. These are Hub-side data rather than
  device-record fields; a later version can relay them separately.
- Remote project pages and fixed-range history pages may be partial; the main
  usage totals and history preview still work.

## Data and privacy

- The local Hub binds to `127.0.0.1` only and uses no secret. Other local processes
  on the same computer can read it, exactly as they can read Token Monitor’s own
  local data.
- Snapshot files contain the same device summary Token Monitor would send to a Hub.
  They live in your own Verysync folder and are not sent to any third-party server
  by this plugin.
- Enabling the plugin saves the previous Token Monitor sync settings (including a
  previous Hub secret, if any) to the plugin data directory with mode `0600`, so
  **Disable and restore** can put them back.

## Disable / uninstall

Click **Disable and restore** before disabling or uninstalling the plugin. It
restores the Token Monitor sync mode that was active before you enabled folder
sync, then stops the local Hub. If you uninstall without restoring, Token Monitor
may remain in **Connect to a hub** mode pointing at a stopped local port; switch it
back to **Local** in Settings → Multi-device Sync.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Token Monitor says the Hub is offline | The plugin backend is not running. Open the plugin page, or allow background execution in the plugin’s first-use prompt. |
| `port-in-use` | Another process uses the port. Change **Local Hub port** (default 17390; avoid Token Monitor Host mode’s 17321). |
| No remote devices appear | All devices must point at the same Verysync folder and have distinct Device IDs. Check `devices/*.json`. |
| A device never appears | Its Token Monitor must be running and the plugin enabled; check the plugin status for `lastExportAt`. |
| App stuck offline after uninstall | Switch Token Monitor back to **Local** under Settings → Multi-device Sync, or reinstall the plugin and use **Disable and restore**. |

## Development and tests

The plugin follows Token Monitor’s experimental `tmApi: 1` contract. The Node backend
uses no npm dependencies; the Hub code is vendored from Token Monitor 0.102.1 (MIT,
see `NOTICE` and `vendor/LICENSE-token-monitor`).

```sh
# Unit tests for the folder relay (Node 22+)
node --test test/*.test.cjs

# Rebuild the manifest file list after adding files
node scripts/refresh-manifest.mjs

# Syntax-check every source file
for f in backend.cjs lib/*.cjs ui.mjs i18n.mjs scripts/*.mjs test/*.cjs; do node --check "$f"; done
```

### Project layout

| Path | Purpose |
| --- | --- |
| `backend.cjs` | Plugin backend: starts the local Hub and relay, switches the app’s sync mode, exposes `status` / `enable` / `disable` / `syncNow`. |
| `lib/relay.cjs` | Folder relay: hashed export of the local record, import of remote snapshots, conflict and dedup handling. |
| `lib/appSync.cjs` | Reads and writes Token Monitor’s sync settings, keeps the `0600` backup used by **Disable and restore**. |
| `ui.mjs`, `i18n.mjs`, `panel.css` | Plugin panel, translations and styles. |
| `vendor/` | Upstream Hub code, copied unchanged. |
| `test/` | Relay unit tests (not shipped in the package). |
| `scripts/refresh-manifest.mjs` | Regenerates the `files` list in `manifest.json`. |

### Building a package

Packaging uses the script from the Token Monitor repository; it is not part of this
repository because it needs the app’s own manifest parser.

```sh
node /path/to/token-monitor/scripts/build-plugin-package.js . folder-sync.tmplugin
```

To test without packaging, import this folder directly in Token Monitor. Use a
disposable Token Monitor profile when testing plugin code.

## Contributing

Issues and pull requests are welcome. Please keep the plugin dependency-free, run
`node --test test/*.test.cjs` and `node scripts/refresh-manifest.mjs` before
committing, and describe user-visible changes in `CHANGELOG.md`.

## License

MIT. See `LICENSE` and `NOTICE`. This plugin is not an official Token Monitor release
and is not endorsed by the upstream project.
