---
title: CLI reference
description: Commands, flags, data directory files and environment overrides for the omnihilbras background gateway launcher.
---

The `omnihilbras` CLI is a zero-dependency launcher. It spawns the bundled gateway in the
background, waits for its health check, and keeps a PID file so later commands can inspect or stop
it. It does not proxy requests itself.

## Install

```bash
npm install -g @hilbras/omnihilbras
```

For a checkout, build the bundled gateway and invoke the launcher directly:

```bash
pnpm build:cli
node apps/cli/bin/omnihilbras.mjs start
```

`pnpm build:cli` writes the gateway bundle to `apps/cli/server/gateway.mjs`; the launcher prefers
that bundled entry over the TypeScript source.

## Commands

| Command | What it does |
|---|---|
| `omnihilbras start [--port N]` | Starts the gateway detached, waits for `/health`, writes the PID file and prints the URL, build and token path |
| `omnihilbras stop` | Sends `SIGTERM` to the recorded PID, waits up to five seconds, then `SIGKILL`s and removes the PID file |
| `omnihilbras restart [--port N]` | `stop` followed by `start` |
| `omnihilbras status [--json]` | Reports running state, PID, port, health, build and token path; exits non-zero when not running |
| `omnihilbras logs [--lines N]` | Prints the tail of the gateway log (default 40 lines) |
| `omnihilbras token` | Prints the dashboard token from the data directory |
| `omnihilbras version` | Prints the CLI package version |
| `omnihilbras help` | Prints usage and the environment summary |

`start` is idempotent: if the recorded PID is alive it prints the existing process instead of
starting a second gateway. Logs are appended to `gateway.log` so the output survives restarts.

## Data directory

The default is `~/.config/omnihilbras` (respecting `XDG_CONFIG_HOME`). `OMNIHILBRAS_DATA_DIR`
moves everything.

| File | Purpose |
|---|---|
| `state.db` | SQLite database in WAL mode: connections, keys, usage, spend, settings, operator stores |
| `kek` | Local key-encryption key; credentials are sealed with it and it never leaves the machine |
| `dashboard-token` | Owner token for the dashboard and owner API calls |
| `bootstrap-key` | Initial owner API key minted on first start |
| `gateway.pid` | Process record written by `start` and removed by `stop` |
| `gateway.log` | stdout/stderr of the background gateway |

## Environment

| Variable | Default | Effect |
|---|---|---|
| `OMNIHILBRAS_PORT` | `20138` | Listener port for the CLI and gateway |
| `OMNIHILBRAS_DATA_DIR` | `~/.config/omnihilbras` | State, vault and token directory |
| `OMNIHILBRAS_GATEWAY_ENTRY` | bundled server | Override the gateway entry file the launcher spawns |

Provider and server variables are listed in [Configuration](/docs/configuration/). `start` passes
the whole environment through to the spawned gateway, so exporting provider variables before
`omnihilbras start` is enough.

## Desktop and CLI ports

The packaged desktop app runs its own gateway on `127.0.0.1:20198` and owns a separate data
location. The CLI and checkout gateway default to `20138`, and the Vite dev server uses `20337`.
See [Desktop app](/docs/desktop/) for the shell's behaviour.
