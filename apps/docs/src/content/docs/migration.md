---
title: Migrate from v4 or 9router
description: Import existing v4 credentials and 9router accounts into a fresh v5 data directory with dry-run checks and a documented cutover.
---

Both importers write into a **new** v5 data directory and never modify the source. Run with
`--dry-run` first, inspect the summary, then run without it.

## From OmniHilbras v4

```bash
node tools/migrate/v4.mjs \
  --source ~/.config/omnihilbras \
  --target ~/.config/omnihilbras-v5 \
  --dry-run
```

The importer decrypts v4 credentials (scrypt + AES-256-GCM, AAD `omnihilbras-credentials-v1`),
re-seals them with the v5 vault key-encryption key, and imports connections, API keys, settings
and history. Plaintext credentials are never written to disk. Re-running is safe: existing rows
merge by identity rather than duplicating.

## From 9router

```bash
node tools/migrate/9router.mjs \
  --db ~/.9router/db/data.sqlite \
  --target ~/.config/omnihilbras-v5 \
  --dry-run
```

9router credentials are sealed on import. The importer maps its provider accounts onto v5
connection records; providers whose protocol is not implemented in v5 are reported rather than
silently dropped. See the [provider matrix](/docs/providers/) for current coverage and
[data-safety notes](https://github.com/Hilbras/OmniHilbras/blob/main/docs/cutover-runbook.md) for
the rehearsal checklist.

## Cutover checklist

1. **Dry run** both import paths and compare the expected row counts.
2. **Start the v5 gateway on a different port** and point it at the target data directory:

   ```bash
   OMNIHILBRAS_DATA_DIR=~/.config/omnihilbras-v5 \
   OMNIHILBRAS_PORT=20238 \
   node apps/cli/bin/omnihilbras.mjs start
   ```

3. **Check health and routes:** `GET /health`, `GET /v1/models`, and a one-line completion for each
   provider you rely on. Provider actions such as **Test account** probe the saved credential.
4. **Dual-run** clients against v4 and v5 if you need a side-by-side window; the oracle tools
   (`pnpm oracle:dual`) compare public contract responses.
5. **Switch clients** to the v5 port, then stop the v4 process. Keep the original data directory
   until you have a verified [portable backup](/docs/backup/) of the v5 workspace.

## Moving a workspace later

Once on v5, use encrypted backup export/import instead of migrating: it merges a whole workspace
between the web dashboard, desktop app, `.deb` and snap without copying the master key. Details are
in [Portable backup and merge](/docs/backup/).

## What is not migrated automatically

- OAuth/web-session cards whose executors are not implemented in v5 answer a named `NOT_SUPPORTED`
  from `/v1/oauth/*`; they must be connected again where supported (see the provider matrix).
- Desktop-only preferences (`config.json`: close-to-tray, auto-start, update checks) are local to
  the desktop app and start at their defaults on a new machine.
- Dashboard tokens are per-installation; use `omnihilbras token` on the target.
