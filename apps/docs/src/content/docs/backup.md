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

## Choose which sections travel

Every backup is made of the 13 sections the export panel lists: `connections`, `apiKeys`,
`settings`, `operatorRecords`, `prompts`, `mcpServers`, `usage`, `spend_entries`, `budgets`,
`guardrails`, `webhooks`, `batches` and `cache_entries`. The **Sections to carry** checklist has
three presets — **Everything**, **Without history** (drops `usage`, `spend_entries` and
`cache_entries`, which are the high-volume tables) and **Clear** — or tick sections one by one.

- `POST /v1/backup/export` takes an optional `sections: string[]`. An absent list exports
  everything as before. An unknown name is refused with 400 (`Unknown backup section "…"`) rather
  than silently dropped, and an empty list is refused (`Choose at least one section to carry.`).
- The payload records `includedSections` and its manifest counts, so "not selected" is distinct
  from "selected but empty". Only the chosen tables are read from SQLite: a connections-only
  export never queries the usage table.
- `POST /v1/backup/import` takes the same optional `sections` to apply only a subset of the
  sections the file carries. The Import panel shows the file's sections after **Check backup** or
  **Preview changes**; unchecked sections leave the workspace's rows for them exactly as they are.
  Before a check the picker is informational and **Import and merge** applies the whole file.

## Preview before importing (dry run)

`POST /v1/backup/preview` decrypts a file and runs the real merge inside a transaction that is
always rolled back, so the answer is exact and nothing is kept. It returns the same preview as
`POST /v1/backup/verify` plus a `diff`:

- `totals: { added, skipped, updated }` and `isNoop` (true when the file has nothing the workspace
  lacks);
- `sections: { <section>: { added, skipped, updated, label, items, truncated } }`, where `items`
  holds up to 25 sample records per section (`outcome`, `identity`, `name`) and at most 400
  samples per response; `truncated` says samples were cut, the counts are always complete.

The diff honours the import's `trustKeys` / `trustMcp` flags, so the preview of a trusted import is
the preview of what that import will really do. **Preview changes** on the Import panel runs it;
**Check backup** is the same route with `diff: true` added to `/v1/backup/verify`. Both accept
`sections` to preview a partial import.

## Integrity and warnings

- **Checksum.** New envelopes carry `checksum: { algorithm: "sha256", digest }` — a SHA-256 of the
  ciphertext (base64 `data`). It is checked before the scrypt key derivation, so a truncated or
  corrupted file is refused as `The backup file is damaged: its checksum does not match the
  encrypted data.` without spending two seconds on KDF. Older envelopes without a checksum still
  open; the preview reports `integrity.checksum: "missing"`.
- **Read-back at export.** Every export is decrypted again with the same derived key before it is
  returned: the manifest and `includedSections` must match, so an export that would not open or
  would disagree with itself fails at export time (`integrity.verified: true` on success). The
  envelope's payload `version` is now 3.
- **Manifest.** The payload carries `manifest: { format: 1, exportedAt, gatewayVersion,
  includedSections, counts, totalRecords }`. The preview compares it with the actual rows and adds
  a `manifest-mismatch` warning if they disagree.
- **Warnings** (`warnings[]` on preview and verify) report what a person should know before
  merging: connections with no credential in the file, API keys with an invalid SHA-256 hash or an
  unknown role, owner/operator roles that will be stored as viewer because "Restore API key roles"
  is off, revoked keys, enabled MCP servers that will arrive disabled, and sections that travel
  but carry no rows. The Import panel shows the checksum strip and warnings under the preview.
- A preview that cannot write (for example a malformed payload) answers 400 with the reason and
  leaves the workspace untouched, exactly like a failed import.

## Scheduled local backups

The gateway can write the same encrypted file to a folder on the machine it runs on, on a timer.
**Scheduled local backups** at the bottom of the Backup page is the control; the settings live in
one row of `settings` under `v5.backupSchedule`:

- `GET /v1/backup/schedule` returns `{ configured, enabled, intervalHours, folder, retention,
  lastRunAt, lastStatus, lastError, lastFile, lastBytes, nextRunAt }`. `configured` is true when a
  passphrase is stored.
- `PUT /v1/backup/schedule` accepts any of `enabled`, `intervalHours` (whole hours, 1–720),
  `folder` (must be an absolute path; created on save), `retention` (1–100), `passphrase` (12+
  characters; stored sealed with the credential vault, never returned) and `forgetPassphrase: true`
  (clears it and switches the schedule off). Enabling requires a folder and a stored passphrase.
- `POST /v1/backup/schedule/run` writes one backup now and returns `{ result: { path, fileName,
  bytes, createdAt, kept, removed }, schedule }`. It works whenever a passphrase is stored, even
  if the schedule is off.
- `BackupScheduler` (started in `apps/gateway/src/index.ts`) checks the row once a minute, runs
  when `nextRunAt` has passed, and serialises runs so a slow scrypt derivation does not overlap.
  Each file is `omnihilbras-backup-<ISO timestamp>.json`, written owner-only (`0o600`), carrying
  every section. The newest `retention` scheduled files are kept; older ones with the same prefix
  in that folder are removed. `lastRunAt`, `lastStatus` (`ok` / `error`), `lastError`, `lastFile`
  and `lastBytes` are recorded on every run, and `nextRunAt` moves to `now + intervalHours`.
- The schedule's passphrase is sealed to this installation (`vault.seal('v5.backupSchedule', …)`),
  so a backup of the settings never carries it and another workspace cannot use it. The setting key
  is excluded from exports alongside the operator-store keys; **Forget passphrase** on the card
  removes it.

## Roles and trust

Backup routes are owner-only: `POST /v1/backup/export`, `/v1/backup/verify`, `/v1/backup/preview`
and `/v1/backup/import`, plus `GET/PUT /v1/backup/schedule` and `POST /v1/backup/schedule/run`. A
client (`operator`) key cannot export the vault, preview or import a file, or change the schedule.
The export contains plaintext credentials inside the passphrase-encrypted envelope (it re-seals
them for the destination), so the passphrase is the only barrier — treat the file as a credential
store.

A backup restores data, not trust: with the import options left off, imported API keys arrive as
`viewer` and imported MCP servers arrive disabled. The Backup page offers both as explicit opt-in
checkboxes; API scripts pass `trustKeys: true` / `trustMcp: true` to `POST /v1/backup/import` for
the same effect.

Credentials are bound to the endpoint they were saved for; an immediate `PUT /v1/connections/:providerId`
that changes the endpoint without a new key is refused, and a stored credential whose endpoint was
changed some other way is ignored rather than sent to the new host.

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

## Checking before importing

The Backup page accepts a chosen or dropped `.json` file. **Check backup** decrypts it and shows the
file's date, source workspace, checksum state and section counts (connections, credentials, API
keys, history, …) without writing anything. **Preview changes** additionally runs the dry-run diff
described above. A wrong passphrase answers "The backup could not be opened with that passphrase."
— check Caps Lock, the keyboard layout and stray spaces; the passphrase is not stored and cannot be
recovered. A file that is not an OmniHilbras envelope, uses another KDF, was written by a newer
format version, or fails its checksum gets its own explanation instead.

## Import options

Two opt-in checkboxes on the import panel map to the import route's flags:

- **Restore API key roles from the backup** (`trustKeys: true`) — off by default, imported API keys
  are stored read-only as `viewer`; on, the backup's `owner` / `operator` / `viewer` roles are kept.
  A role the gateway does not recognise is stored as `viewer` even when this is on.
- **Enable imported MCP servers** (`trustMcp: true`) — off by default, imported MCP servers arrive
  disabled because they can run local commands; on, their exported enabled flag is kept.

After an import the page keeps the merge report on screen — records added per section, rows already
present, and any API keys saved as viewers — with links to the providers page and to import another
file. An imported viewer key can be promoted later on the **Keys** page: each key row has a role
selector backed by `PATCH /v1/keys/:id` with `role: "owner" | "operator" | "viewer"` (owner-only;
an invalid role is refused with 400).

## Passphrase

The envelope is AES-256-GCM with a scrypt-derived key (N=131072, r=8, p=1; the previous N=32768
default is still accepted). Export requires a passphrase of at least 12 characters; import accepts
any non-empty passphrase, so files made with older defaults still open. The passphrase is never
stored. Keep it separately; losing it makes the file unreadable. Format version 3 is the newest
payload this build writes or reads; a file whose payload version is higher answers "This backup was
written by a newer version of OmniHilbras (format N). Update OmniHilbras and import it again."
