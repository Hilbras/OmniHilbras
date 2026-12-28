---
title: Security model
description: Loopback-first networking, origin checks, the encrypted vault, secret redaction and the trust assumptions behind OmniHilbras.
---

OmniHilbras is designed as a local operator tool. Its defaults assume a single user on one
machine; changing the listener or the data directory changes the threat model and should be a
deliberate choice.

## Network exposure

- **Loopback bind.** The gateway listens on `127.0.0.1` by default (CLI port 20138, desktop port
  20198). Requests to another Host header are refused unless explicitly allowed.
- **Host allowlist.** `OMNIHILBRAS_HOST` changes the bind address. `OMNIHILBRAS_ALLOW_ANY_HOST`
  disables the Host-header restriction for deployments behind a reverse proxy; enable it only with
  authentication enforced.
- **Origin / CSRF.** Browser requests must carry an allowed `Origin` (the dashboard's own origin is
  included; additional origins via `OMNIHILBRAS_ALLOWED_ORIGINS`). JSON routes require
  `Content-Type: application/json`, so a cross-site form or `text/plain` fetch cannot trigger them.
- **Auth enforcement.** With `OMNIHILBRAS_REQUIRE_API_KEY` enabled every request needs a key. With
  enforcement off, loopback callers act as the local operator; do not expose such a gateway.

## Credentials and the vault

- Provider credentials (API keys, OAuth tokens, refresh tokens) are sealed with AES-256-GCM using
  a local key-encryption key. Sealed values are never returned to the browser; the dashboard sees
  redacted markers and capability flags.
- OAuth sign-in runs through the gateway. Device codes and tokens stay in the gateway process and
  the vault; the browser only sees session state.
- Backup exports derive a key from your passphrase with scrypt (or argon2id when the native module
  is available) and record the algorithm in the envelope. A SHA-256 checksum over the ciphertext is
  verified before key derivation on import. Read [Portable backup](/docs/backup/) for what is
  included and excluded.
- Passphrase-encrypted scheduled backups store the passphrase sealed in the vault under AAD
  `v5.backupSchedule` and exclude that record from exports.

## Secret redaction

- Provider error messages are normalized before they reach clients; `describeError` strips bearer
  and common API-key patterns so an upstream error body cannot echo a credential to a client.
- Operator stores (proxy pools, tunnels, MITM profiles) seal credentials and return `hasToken` or
  `***:***` placeholders. Editing without resending a secret keeps the stored one.
- Logs and usage rows record request metadata, tokens, latency, cost and redacted provider error
  info — never authorization headers.

## What leaves your machine

- Prompt and completion content goes only to the provider you route to (and to the token saver's
  optional Headroom service if you explicitly configure it).
- The gateway does not phone home. Model catalogs are fetched from providers using your
  credentials; update checks happen in the desktop app against GitHub releases.
- Local providers such as Ollama can keep everything on-device, provided both the gateway and the
  model run locally.

## Operator hygiene

- Treat `~/.config/omnihilbras` (and the desktop data directory) as sensitive: it holds the vault,
  the dashboard token and full usage history. Restrict file permissions and exclude it from
  backups you do not encrypt.
- Mint `operator` keys for agents instead of sharing the dashboard token. Keep `owner` keys for
  administrative automation only.
- Use per-key `allowedProviders`, `allowedModels`, `allowedRoutes`, RPM/TPM and budgets to limit a
  compromised client.
- Review the dashboard **Keys**, **Logs** and **Requests** views after connecting new providers or
  importing a backup from an untrusted source.
