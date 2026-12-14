# Desktop updates

The desktop shell uses `electron-updater` with `autoDownload` and `autoInstallOnAppQuit` off. A
background check runs shortly after launch and every six hours; the tray, Settings and the update
dialog all reach the same state machine through `desktop:update-*` IPC. Nothing installs without an
explicit confirmation, and an unsigned build says why it is unsigned in the same dialog.

## Where updates come from

By default the packaged app reads GitHub Releases for `Hilbras/OmniHilbras`. A release must contain
the platform artifact **and** its channel file:

| Platform | Artifact | Channel file |
|---|---|---|
| Linux | `.AppImage` (auto-update) and `.deb` (handed to the system installer) | `latest-linux.yml` |
| Windows | NSIS `.exe` | `latest.yml` |
| macOS | `.zip` (auto-update) and `.dmg` (installer) | `latest-mac.yml` |

`OMNIHILBRAS_UPDATE_FEED_URL` replaces GitHub with a generic feed: any static host serving the same
`latest*.yml` layout. The override is accepted as `https`; plain `http` is allowed only for
`localhost`, `127.0.0.1` and `[::1]`. It is the self-hosted update path and the way to test the
updater without publishing.

```bash
# Serve one release directory as a feed.
node tools/desktop/update-feed.mjs apps/desktop/release --port 20338

# Point an installed build at it (a packaged build only).
OMNIHILBRAS_UPDATE_FEED_URL=http://127.0.0.1:20338 \
OMNIHILBRAS_PORT=20260 \
./omnihilbras.AppImage
```

Settings → Updates shows the feed in use (`GitHub releases` or `custom`). The active channel can be
selected with `OMNIHILBRAS_UPDATE_CHANNEL=beta|latest|stable` when using GitHub; a custom feed always
uses its own `latest.yml`, because a local mirror publishes one channel.

## Store-managed builds

A Snap does not own its files: snapd does. The shell detects `SNAP_NAME` (and keeps state under
`SNAP_USER_COMMON`, which survives revisions) and reports `store: "snap"` in `desktop:update-state`.
The check then
reads the Store's `channel-map` at
`https://api.snapcraft.io/v2/snaps/info/<name>` (`Snap-Device-Series: 16`), selects `stable` on
`latest` for the machine architecture (x64 → `amd64`, arm64 → `arm64`, ia32 → `i386`, arm → `armhf`)
and compares that revision with the running version.

When it is newer, the same notice appears, but the action is **Open App Center**: `snap://<name>`
first, falling back to `snap-store --snap <name>`. There is no download and no self-install button,
because a self-replaced snap would disagree with snapd's records on the next refresh.

The browser dashboard has no installer at all. It asks the gateway (`/v1/system/update`, backed by
the npm registry) and shows the copyable command `npm i -g @hilbras/omnihilbras@latest &&
omnihilbras restart` rather than a button that would do nothing.

## Version and channel strategy

- Internal builds may use `-rc.N`. `electron-updater` marks a prerelease install as
  `allowPrerelease`, so it can find the next rc. It will not select a stable release from an rc
  install; treat the first stable build as a fresh install.
- The first public updater-enabled build should be **5.0.0 stable**. Stable clients follow
  `latest*.yml` and update normally afterwards.
- The tag, root `package.json` version and every workspace manifest must match. The release workflow
  refuses a tag that disagrees with the manifests.

## Release workflow

`.github/workflows/desktop-release.yml` runs on a `v*` tag:

1. **preflight** checks the tag against the root version.
2. **build** runs a matrix for Linux (AppImage + deb), Windows (NSIS) and macOS (dmg + zip). Each job
   installs with a frozen lockfile, builds the dashboard and bundled gateway, then runs
   `electron-builder --publish never`. Even with publishing disabled, the configured GitHub provider
   makes electron-builder write `app-update.yml` and `latest*.yml`.
3. **publish** downloads the artifacts and creates/updates the GitHub release from a job with
   `contents: write` behind the protected `release` environment.

Signing secrets are optional; empty values produce an unsigned build. See
[`apps/desktop/SIGNING.md`](../apps/desktop/SIGNING.md) for the variables and what each platform
needs. A Linux build is usable unsigned; Windows and macOS updates should not be trusted publicly
until Authenticode / Developer ID and notarization exist.

## Trust

The feed's SHA-512 is verified for every download, including the `.deb` path, which is downloaded by
the app itself and handed to the system installer. That protects against a truncated or corrupted
file, not against a feed that was replaced: metadata and checksum come from the same source until
release signing exists. Until then every install requires the explicit unsigned confirmation, and the
reason is shown in the prompt.
