# v5 cutover runbook

Preconditions: `pnpm verify` green, `pnpm oracle:dual` 11/11, and a backup of the v4 data
directory (`~/.config/omnihilbras`) and the 9router database (`~/.9router/db/data.sqlite`).

## 1. Dry-run both imports (read-only)

```bash
node tools/migrate/v4.mjs --source ~/.config/omnihilbras --target /tmp/v5-import --dry-run
node tools/migrate/9router.mjs --db ~/.9router/db/data.sqlite --target /tmp/v5-import --dry-run
```

Expected shape from the 2026-12-08 rehearsal: v4 48 connections / 47 credentials / 2 keys;
9router 1 connection / 1 credential / 1 key / 15 usage rows. A credential count of 0 means the
vault file was not found — v4 names it `secrets.enc.json` (state documents append `.json`).

## 2. Import into a throwaway copy and inspect

```bash
node tools/migrate/v4.mjs --source ~/.config/omnihilbras --target /tmp/v5-copy
node tools/migrate/9router.mjs --db ~/.9router/db/data.sqlite --target /tmp/v5-copy
sqlite3 /tmp/v5-copy/state.db 'select count(*) from connections; select count(*) from api_keys;'
```

## 3. Start v5 against the copy on a test port

```bash
OMNIHILBRAS_DATA_DIR=/tmp/v5-copy OMNIHILBRAS_PORT=20239 node apps/cli/server/gateway.mjs
```

Check `/health`, `/v1/models`, `/v1/providers`, `/v1/routing`, and one chat request with a provider
you know works. Credentials were sealed with the copy's `kek`; do not move `state.db` without it.

## 4. Dual-run before switching

```bash
pnpm oracle:dual
```

The harness compares health, index, 404 envelope, `/v1/models`, foreign-Host rejection and CORS
preflight. For provider traffic, send the same request to v4 (:20281) and v5 (:20282) and compare
status, body shape and usage rows. Record differences before cutover.

## 5. Cutover

1. Stop the v4 gateway and the v4 desktop app.
2. Import into the real v5 data directory (for example `~/.config/omnihilbras-v5`).
3. Start v5 on the production port (20138) and keep the compatibility listener on 20128 if 9router
   clients still point there.
4. Point clients at `http://127.0.0.1:20138/v1`; the dashboard uses the per-launch token.
5. Verify API keys (hashes are imported, secrets are not), budgets, usage rows and one provider.

## 6. Rollback

Stop v5, restart v4 from the untouched v4 data directory. The import is additive and never writes
to the v4 directory; delete the v5 copy if the rollback is permanent.

## Known import limits

- v4 usage history and 9router usage history are not imported yet (counts are reported).
- 9router combos are counted but not imported (no v5 combos table yet).
- 9router `settings` is stored under `9router.settings`; v4 settings under `v4.settings` plus the
  enforcement flag.
