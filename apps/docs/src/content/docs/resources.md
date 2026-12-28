---
title: Prompts, guardrails and resources
description: Manage versioned prompts, skills, guardrail policy records, webhook destinations, batch records and TTL cache entries through the gateway API.
---

The gateway keeps operator content in SQLite and exposes it under owner-scoped routes. These
records travel in backups. Several are stores rather than active runtime hooks; the behaviour of
each is stated below so you know what is enforced by a request path and what is saved for the
operator surface.

## Prompts

Prompts are versioned and rendered by the gateway.

| Endpoint | Behaviour |
|---|---|
| `GET /v1/prompts` | List prompts with `version`, `active`, `updatedAt` |
| `POST /v1/prompts` | Create `{ name, body, activate? }`; activating one deactivates siblings of the same name |
| `POST /v1/prompts/:id/activate` | Make this version active |
| `POST /v1/prompts/:id/render` | Render the prompt body with variables |
| `DELETE /v1/prompts/:id` | Remove a prompt |

Prompt bodies are not automatically injected into inference requests; use the render endpoint or
copy the rendered text from the dashboard **Prompts** page.

## Skills

`GET /v1/skills` lists built-in gateway skills and operator skills; `GET /v1/skills/:id`,
`POST /v1/skills`, `PUT /v1/skills/:id` and `DELETE /v1/skills/:id` manage operator skills. The
built-in read-only skills are served through the inbound MCP tool `skills_list`/`skills_get` (see
[MCP servers and client](/docs/mcp/)) so an agent can read the gateway's operating knowledge without
mutating it.

## Guardrails

`/v1/guardrails` stores named policy records:

```json
{ "name": "block-secrets", "policy": { "rules": [] }, "enabled": true }
```

Create with `POST /v1/guardrails` (`name`, `policy`, `enabled?`), toggle with `PATCH` (`enabled`),
remove with `DELETE`. The `policy` object is preserved as written; this gateway version stores and
projects guardrail records but does not run a policy engine on the inference path.

## Webhooks

`/v1/webhooks` stores HTTPS destinations with subscribed events:

```json
{ "url": "https://hooks.example.com/gateway", "events": ["usage.recorded"], "secret": "at-least-16-chars", "enabled": true }
```

URLs must start with `https://`. A `secret` is sealed in the vault and never returned; viewers see
only the URL origin. `POST` creates, `PATCH` toggles `enabled`, `DELETE` removes. Webhook records
are configuration; the gateway version does not deliver HTTP callbacks from them.

## Batches

`/v1/batches` records batch jobs with `endpoint`, `input`, `status`
(`queued | running | completed | failed | cancelled`) and optional `output`. `POST` creates,
`PATCH` updates status/output, `GET /v1/batches/:id` reads one. The records are operator-visible
job metadata and travel in backups; there is no background batch worker in this version.

## Cache

A small operator key/value store with optional TTL:

| Endpoint | Behaviour |
|---|---|
| `GET /v1/cache` | List entries (key, expiresAt, createdAt) |
| `GET /v1/cache/:key` | Read value or 404 |
| `PUT /v1/cache/:key` | Store `{ value, ttlSeconds? }` (maximum TTL 2,592,000 seconds / 30 days) |
| `DELETE /v1/cache/:key` | Remove an entry |

Expired entries are treated as absent. The cache is separate from the token saver's reversible
content store and from the SQLite prompt-cache accounting shown on the Usage page.

## Related

- [Portable backup](/docs/backup/) — which of these records travel and under which section.
- [Token saver](/docs/token-saver/) — request-path prompt compression and reversible retrieval.
- [Operator surfaces](/docs/operators/) — proxy pools, tunnels and MITM profiles.
