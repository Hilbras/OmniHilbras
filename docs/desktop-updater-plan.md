# Desktop updater — execution plan

**Goal:** an installed OmniHilbras desktop build can discover, download, verify, consent to and
install the next release, and the project has a reproducible path to publish the artifacts and
update metadata that make that possible.

**Done means:**

1. `OMNIHILBRAS_UPDATE_FEED_URL` can point the packaged app at a local or self-hosted feed; GitHub
   Releases remains the default. Only `https` is accepted, except loopback `http` for tests.
2. A packaged AppImage reaches the new version through a real feed: check → download → SHA-512
   verified → unsigned consent → installer → relaunch, with the new version reported afterwards.
3. A packaged `.deb` build downloads and checksum-verifies the feed's `.deb`, then hands it to the
   system installer.
4. Every package contains `resources/app-update.yml`, and the release directory contains the
   `latest*.yml` file that names the artifact and its hash.
5. A tag-driven GitHub Actions workflow builds Linux, Windows and macOS artifacts and publishes them
   plus `latest*.yml` from a protected job.
6. Version/channel and signing behaviour are written down, including what remains unsigned.

**Not in this pass:** certificate acquisition, notarization, GitHub repository/tag creation, and
publishing to npm. Those need the operator's accounts and certificates.

## Phases

### P1 — feed override

- `apps/desktop/src/update-feed.mjs`: pure `updateFeed(raw)` validator.
  - empty → `undefined`;
  - `https` anywhere;
  - `http` only for `localhost`, `127.0.0.1`, `[::1]`;
  - no credentials/fragments; trailing slash removed;
  - invalid URL → a message naming the variable.
- `main.mjs` calls `autoUpdater.setFeedURL({ provider: 'generic', url })` when set, before any
  check. The channel env is ignored for a custom feed (the test feed serves `latest*.yml`).
- Unit test in `apps/desktop/test/update-feed.test.mjs`.

### P2 — local feed server

`tools/desktop/update-feed.mjs <directory> [--port 20338]`:

- serves `latest*.yml` and release artifacts;
- GET and HEAD, correct content types, no directory traversal;
- request log so the update check/download is observable;
- works as a stand-in for GitHub or a self-hosted bucket.

### P3 — rc.2 package

Bump every manifest, `VERSION`, contract fixture and lockfile reference to `5.0.0-rc.2`.
Build dashboard and CLI gateway, package AppImage + deb, and check:

- `resources/app-update.yml` exists;
- `latest-linux.yml` names `5.0.0-rc.2` and the AppImage's SHA-512/size;
- the `.deb` is listed as an alternate file;
- the AppImage digest in the YAML equals `sha512sum` of the file.

### P4 — packaged smoke

Run `release/linux-unpacked/omnihilbras` under Xvfb with `OMNIHILBRAS_SMOKE=1`, isolated
`XDG_CONFIG_HOME`, and a test-only gateway port. Require `DESKTOP_SMOKE_OK` and a clean exit.

### P5–P6 — real update

Bump to `5.0.0-rc.3` and package again. Then:

1. copy the rc.2 AppImage to a temporary install directory;
2. serve the rc.3 release directory with `tools/desktop/update-feed.mjs`;
3. launch rc.2 with `OMNIHILBRAS_UPDATE_FEED_URL=http://127.0.0.1:20338` and a remote-debugging
   port under Xvfb;
4. through the renderer bridge call `updates.check()`, `updates.download()`,
   `updates.install({ allowUnsigned: true })`;
5. confirm the AppImage file was replaced by the rc.3 digest and the relaunched app reports rc.3.

If electron-updater does not relaunch, launching the replaced AppImage once and reading its version
is the acceptance check; the file replacement is the update.

### P7 — deb path

Serve the rc.3 directory and drive the same check/download against the `.deb` package type (or the
Linux non-AppImage path). Verify the downloaded bytes match `sha512` in `latest-linux.yml`, and that
the install step invokes the stored file through `shell.openPath`. Completing the system install is
outside the app and is recorded as a manual step.

### P8 — release workflow

`.github/workflows/desktop-release.yml`, triggered by `v*` tags:

- preflight: tag equals `v` + root `package.json` version;
- build matrix: Linux AppImage/deb, Windows NSIS, macOS dmg/zip;
- build with `--publish never`; signing secrets are optional and documented;
- upload artifacts;
- publish job with `contents: write` under the protected `release` environment: download artifacts,
  create/upload the GitHub release and every `latest*.yml`.

### P9 — documentation

`docs/desktop-updater.md` and `apps/desktop/SIGNING.md` gain:

- feed override and local test procedure;
- version/channel strategy (internal rc builds; first public updater build at `5.0.0` stable);
- what each platform can self-update;
- signing gaps and the unsigned-consent rule.

`CHANGELOG.md` records the feed override, local proof and release workflow.

### P10 — gate

`pnpm format:write`, `pnpm verify`, dashboard smoke, packaged smoke, then restart the dev gateway
and dashboard on their final builds.

## Limits that remain

- Updates are checksum-verified but not signature-verified. Until certificates and a pinned public
  key exist, every install requires explicit consent and the reason is shown.
- An `rc` install does not auto-select a stable tag; the first public updater build should be
  `5.0.0` and treated as a fresh install.
- The workspace is not a git repository, so the workflow cannot run until the operator creates the
  repository and tags a release.
