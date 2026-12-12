# Signing and notarization

The packaging pipeline is wired; the certificates are not in this repository. This file records what
the release environment must provide — no secret belongs here.

## macOS

electron-builder reads these from the environment:

| Variable | Purpose |
|---|---|
| `CSC_LINK` | Developer ID Application certificate (`.p12`, base64 or path) |
| `CSC_KEY_PASSWORD` | Password for that `.p12` |
| `APPLE_ID` | Apple account used for notarization |
| `APPLE_APP_SPECIFIC_PASSWORD` | App-specific password for that account |
| `APPLE_TEAM_ID` | Team identifier |

`apps/desktop/electron-builder.yml` sets `hardenedRuntime: true` and points at
`assets/entitlements.mac.plist`; the JIT and library-validation entries there are required by V8 and
native modules. `gatekeeperAssess` is off because the hardened runtime is what is assessed.

Enable notarization by adding `notarize: true` to the `mac` section once the three Apple variables
exist in the release environment. electron-builder fails loudly if it is enabled without them, which
is the intended behavior: a silently unnotarized artifact is worse than a failed build.

## Windows

| Variable | Purpose |
|---|---|
| `CSC_LINK` | Authenticode certificate (`.pfx`, base64 or path) |
| `CSC_KEY_PASSWORD` | Password for that `.pfx` |

`signAndEditExecutable: true` is set so the launcher and uninstaller are signed. `publisherName` is
deliberately unset until the certificate subject is known; set it before enabling update signature
verification, otherwise a self-signed build cannot update itself.

## Linux

No signing certificate is involved in the `.deb`/AppImage targets. Checksums are published with the
GitHub release; an apt repository with signed `Release` files is a separate, future step.

## Verifying a build

```bash
# macOS
codesign --verify --deep --strict --verbose=2 "release/mac-arm64/OmniHilbras.app"
spctl --assess --type execute --verbose "release/mac-arm64/OmniHilbras.app"

# Windows (PowerShell)
Get-AuthenticodeSignature .\release\OmniHilbras-Setup.exe

# Linux
dpkg-deb --info release/omnihilbras_*.deb
```

The packaged smoke test (Xvfb + the app's own health check) runs before any signing step and is the
gate that proves the bundle actually starts.

## Update trust

Release signing and update verification are separate controls:

- The updater verifies each download's SHA-512 from the channel file. That catches truncation and
  corruption, not a feed that has been replaced — the checksum and the file come from the same
  source.
- No release signature is checked yet. Every install therefore requires the explicit "install an
  unverified update" confirmation, and the dialog names the reason.
- `OMNIHILBRAS_UPDATE_PUBLIC_KEY` is reserved for a pinned Ed25519 key and is not implemented. Until
  a signing step exists, setting it only changes the wording; it does not make a build trusted.

`.github/workflows/desktop-release.yml` publishes the channel files next to the artifacts. A release
missing `latest*.yml` makes every installed client fail its check with "Cannot find latest yml".
