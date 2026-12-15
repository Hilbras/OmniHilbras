# Microsoft Store

The Windows Store build is an **MSIX/AppX** package, not the NSIS installer. Microsoft re-signs
Store MSIX packages, so no Authenticode certificate is needed for submission, and the Store owns
updates once the app is live.

## Product identity

From Partner Center → **OmniHilbras → Product identity** (case-sensitive):

| Manifest value | Value |
|---|---|
| `Package/Identity/Name` | `HassanEl-Deghidy.OmniHilbras` |
| `Package/Identity/Publisher` | `CN=D9797D33-23B8-42BF-9613-F96009D67122` |
| `Package/Properties/PublisherDisplayName` | `Hassan El-Deghidy` |

`ApplicationId` is chosen by the package, not assigned by Partner Center; this build uses
`OmniHilbras`. The values live in `apps/desktop/electron-builder.yml` under `appx`.

## Build

The AppX target uses the Windows SDK (`MakeAppx`, `MakePri`), so it only builds on Windows (or
macOS). The `windows-store` workflow does both architectures:

```text
GitHub → Actions → windows-store → Run workflow
```

It runs `electron-builder --win appx --x64` and `--arm64` and publishes `desktop-appx-x64` /
`desktop-appx-arm64` artifacts. Locally on Windows, the equivalent is:

```powershell
pnpm install
pnpm dashboard:build
pnpm build:cli
pnpm --filter @omnihilbras/desktop exec electron-builder --win appx --x64 --publish never
```

The package is `apps/desktop/release/OmniHilbras-<version>-x64.appx` (and the arm64 equivalent).
The manifest version is the four-part Windows form of the app version (`5.2.0` → `5.2.0.0`); the
fourth section must stay `0` for a Store submission.

## Submit

1. Partner Center → **OmniHilbras → Start submission**.
2. **Packages**: upload the `.appx` file(s). The Store accepts `.appx`, `.appxbundle`,
   `.appxupload`, `.msix`, `.msixbundle` and `.msixupload`; a single package per architecture is
   valid. Uploading both x64 and arm64 gives the widest device coverage.
3. **Properties / Age ratings / Store listing**: category (Developer tools), privacy policy
   (`https://omnihilbras.hilbras.com/privacy`), support contact, description, screenshots and the
   300×300 Store icon.
4. **Availability**: free, all markets, Windows 10 2004 (build 19041) or later.
5. Submit for certification. The Store runs WACK and re-signs the package.

The Store artwork lives in `apps/desktop/assets/appx/` (`StoreLogo`, `Square44x44Logo`,
`Square150x150Logo`, `Wide310x150Logo`, plus `LargeTile` and `SplashScreen`). Replace those files
if the icon changes; electron-builder falls back to generic sample tiles when they are absent.

## Updates and runtime

`process.windowsStore` is true in the packaged app. `detectStore` returns `microsoft`, so
`configureUpdateChecks` reports a Store-managed state and the GitHub/npm updater never runs. To
ship a new version, bump the app version, rebuild the AppX and submit again; the Store updates
installed copies.

MSIX virtualizes `%APPDATA%`, so the first install, an upgrade and an uninstall should be tested on
a clean Windows profile. The `omnihilbras://` protocol and “launch at login” are not registered by
the default AppX manifest; adding them requires manifest extensions and is not part of the first
submission.
