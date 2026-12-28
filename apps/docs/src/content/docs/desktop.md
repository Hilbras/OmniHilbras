---
title: Desktop app
description: How the Electron desktop shell runs the bundled gateway, where it stores data, and how tray, updates and ports behave.
---

The desktop app is an Electron 45 shell around the same dashboard and gateway. It bundles the
gateway server, starts it on a fixed local port, serves the built dashboard from a privileged
custom scheme, and lives in the system tray.

## What the shell owns

- **The gateway process.** Packaged builds start the bundled gateway automatically (controlled by
  `autoStartGateway`), keep a 300-line in-memory log ring, and report its state to the dashboard.
- **Its own port.** Packaged desktop listens on `127.0.0.1:20198`. A stale OmniHilbras gateway on
  that port is reclaimed at launch; a foreign listener is reported and never killed.
- **Its own data location.** Portable builds use the per-user config directory; Windows Store
  builds use the store-owned data location and update channel. The app does not share state with a
  CLI gateway unless you point one at the same `OMNIHILBRAS_DATA_DIR`.
- **The window and tray.** Closing the last window hides it instead of quitting when
  `closeToTray` is on. The tray menu reopens the window, offers **Check for updates…** and **Quit**.
- **Updates.** Portable builds check GitHub releases on launch (controlled by
  `checkUpdatesOnLaunch`), with the updater state machine in the main process; the Linux AppImage
  updates itself from Settings. See [desktop-updater.md](https://github.com/Hilbras/OmniHilbras/blob/main/docs/desktop-updater.md)
  for feed format and signature notes.
- **Native saves.** Exporting a backup or diagnostics opens a native save dialog through the
  preload bridge, so the dashboard's buttons never silently no-op.

## Desktop preferences

Preferences live in `config.json` beside the app's user data, not in the gateway store:

| Setting | Default | Meaning |
|---|---|---|
| `closeToTray` | `true` | Closing the last window keeps the gateway and tray icon running |
| `autoStartGateway` | `true` | Start the bundled gateway when the app launches |
| `checkUpdatesOnLaunch` | `true` | Check the release feed once the window is ready |

The Settings page writes these through the preload bridge; a read-only home directory still gets
the in-memory value for the session and the API reports the returned object instead of pretending a
save succeeded.

## Packaging and signing

```bash
pnpm --dir apps/desktop dist      # unpacked app under apps/desktop/release
pnpm --dir apps/desktop package   # installers for the current platform
```

Release artifacts are built by GitHub Actions for Linux (AppImage, `.deb`), Windows (NSIS
installer) and macOS (`.dmg` and `.zip` for Apple silicon and Intel). Windows and macOS builds are
not code-signed yet; the signing environment and hardened-runtime requirements are recorded in
[`apps/desktop/SIGNING.md`](https://github.com/Hilbras/OmniHilbras/blob/main/apps/desktop/SIGNING.md).
The Windows Store package is produced by the `windows-store` workflow and submitted through Partner
Center.

## Desktop versus CLI

| | Desktop | CLI / checkout |
|---|---|---|
| Default port | `20198` | `20138` |
| Starts gateway | Automatically | `omnihilbras start` |
| State location | App data directory | `~/.config/omnihilbras` |
| Tray / close-to-tray | Yes | No |
| Updates | Built-in feed | Package manager / rebuild |

Both serve the same dashboard at `/dashboard` and the same `/v1` API, so configuration,
credentials and backups are portable between them through
[Portable backup and merge](/docs/backup/).
