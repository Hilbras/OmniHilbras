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

The product is under an **Individual** Partner Center account, so the public publisher is
**Hassan El-Deghidy**, not Hilbras. Account type cannot be changed from Individual to Company;
publishing as Hilbras would need a new Company account (DUNS or business verification), a new
product identity and a new submission.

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

The package artwork lives in `apps/desktop/assets/appx/` (`StoreLogo`, `Square44x44Logo`,
`Square150x150Logo`, `Wide310x150Logo`, plus `LargeTile` and `SplashScreen`). Replace those files
if the icon changes; electron-builder falls back to generic sample tiles when they are absent.

The Store **listing** assets live in `apps/desktop/assets/store/`:

| File | Partner Center field | Size |
|---|---|---|
| `screenshot-providers-1440x900.png` | Screenshots → Desktop | 1440×900 |
| `screenshot-models-1440x900.png` | Screenshots → Desktop | 1440×900 |
| `screenshot-token-saver-1440x900.png` | Screenshots → Desktop | 1440×900 |
| `poster-720x1080.png` | 9:16 Poster art | 720×1080 |
| `box-1080x1080.png` | 1:1 Box art | 1080×1080 |
| `tile-300x300.png` | 1:1 App tile icon | 300×300 |

They are applied through a **listing update** after the first certification, so the initial
submission is not cancelled. The screenshots were captured from the local dashboard at 1440×900;
the poster and box art are generated from `icon.png`, so regenerate them if the icon changes.

## After publication

Test the Store-installed build on a clean Windows 10/11 profile or VM:

- install from the Store and launch it; the dashboard opens and the bundled gateway binds
  `127.0.0.1:20198`;
- connect one provider and make a real model call;
- confirm the gateway data lands under the packaged `%APPDATA%` path;
- uninstall, reinstall and confirm the app still starts (no orphaned service or port);
- open Settings → Updates and confirm it reports Store-managed updates, with no GitHub/npm
  download prompt.

After that, add the Microsoft Store badge/link to the download page and README using
`https://apps.microsoft.com/detail/9P7QK6C25J9F`.

## Updates and runtime

`process.windowsStore` is true in the packaged app. `detectStore` returns `microsoft`, so
`configureUpdateChecks` reports a Store-managed state and the GitHub/npm updater never runs. To
ship a new version, bump the app version, rebuild the AppX and submit again; the Store updates
installed copies.

MSIX virtualizes `%APPDATA%`, so the first install, an upgrade and an uninstall should be tested on
a clean Windows profile. The `omnihilbras://` protocol and “launch at login” are not registered by
the default AppX manifest; adding them requires manifest extensions and is not part of the first
submission.
