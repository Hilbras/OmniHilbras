---
title: Portable backup and merge
description: Move a whole OmniHilbras workspace between the web dashboard, Windows app, .deb and snap without losing the destination's data.
---

**System → Backup** writes one passphrase-encrypted `.json` file. The same file is accepted by the
web dashboard, the Windows app, the Debian package and the snap, because all four serve the same
dashboard and call the same gateway routes under `/v1/backup/*`.

## What travels

- Connections and their credentials: API keys, OAuth sign-ins and keyless providers such as Ollama.
  Credentials are decrypted inside the envelope and sealed again with the destination's own master
  key; the master key itself never travels.
- API keys as hashes, including role, allowlist, limits and budget. They keep working after import
  but cannot be shown again.
- Gateway settings: token saver, skills, virtual models, budgets, guardrails, webhooks, the API-key
  requirement and the operator stores.
- Prompts, MCP server definitions, usage and spend history, batches and cache rows.
- Proxy pools, tunnels and MITM profiles, in clear inside the encrypted envelope so they re-seal on
  the destination.

Not included: the master key, the dashboard token and the token saver's in-memory cache.

## Import merges

Import never deletes or replaces destination data. For every section the file carries, rows are
added only when this workspace does not already have them:

| Section | Identity |
|---|---|
| Connection | provider + account, or provider + endpoint + credential digest, or provider + label + endpoint for keyless providers |
| API key | key hash |
| Setting | setting key |
| Operator record | record id |
| Prompt | name + version |
| MCP server | name |
| Usage | request id |
| Spend entry | timestamp + day + key + amount + kind + reference |
| Budget | scope + scope id + window |
| Guardrail | name |
| Webhook | url + events + secret + creation time |
| Batch | id |
| Cache entry | key |

A destination row that already exists is kept exactly as it is. A matching connection with a
missing or unreadable credential has the file's credential filled in; every other local field
survives. Importing the same file twice is a no-op the second time.

The response reports what happened per section: `added`, `skipped` and `updated` in `merged`, plus
`applied`, `skipped` and `updated` totals. Nothing is removed, so there is no undo to offer and no
confirmation of destructive replacement.

## Roles and trust

`POST /v1/backup/export`, `/v1/backup/verify` and `/v1/backup/import` are owner-only; a client
(`operator`) key cannot export the vault or import a file. The export contains plaintext credentials
inside the passphrase-encrypted envelope (it re-seals them for the destination), so the passphrase
is the only barrier — treat the file as a credential store.

A backup restores data, not trust: imported API keys arrive as `viewer` and imported MCP servers
arrive disabled unless the owner passes `trustKeys: true` / `trustMcp: true` with the import. The
dashboard's import dialog never sets those flags.

Credentials are bound to the endpoint they were saved for; an immediate `PUT /v1/connections/:providerId`
that changes the endpoint without a new key is refused, and a stored credential whose endpoint was
changed some other way is ignored rather than sent to the new host.

## Passphrase

The envelope is AES-256-GCM with a scrypt-derived key (N=32768). The passphrase must be at least 12
characters and is never stored. Keep it separately; losing it makes the file unreadable.
