---
title: API keys, roles and limits
description: Owner, operator and viewer permissions, the route policy, per-key rate limits, budgets, allowlists and key expiry.
---

The dashboard token is always an owner. API keys created in **Keys** carry one of three roles and
optional limits enforced on the request path. Every route the gateway serves is classified in
`ROUTE_POLICY` (`apps/gateway/src/auth.ts`); an unclassified route is owner-only, and a test fails
when a new route is added without a policy entry.

## Roles

| Role | What it may do |
|---|---|
| `owner` | Everything: keys, connections, settings, backups, MCP servers, operator stores, OAuth sign-in, shutdown, and inference |
| `operator` | Inference only: `POST /v1/chat/completions`, `/v1/messages`, `/v1/responses`, `POST /v1/messages/count_tokens`, `GET /v1/models`, `GET /v1/providers*`, `GET /v1/translators`, `POST /v1/mcp` (read-only) |
| `viewer` | Read-only observation (`usage`, `spend`, `logs`, `system`, `token-saver/stats`, redacted MCP list) plus `count_tokens` |

`POST /v1/keys` with no `role` defaults to `operator` — the client key handed to coding agents.
`PATCH /v1/keys/:id` accepts `role`, `enabled`, `name` and every limit field; `null` clears a
limit, an absent field is left untouched. Key creation and patching are owner-only.

## Per-key limits

All limits live in the key's `limits` JSON except the budget, which has its own column so spend can
be summed efficiently.

| Limit | Field | Behaviour |
|---|---|---|
| Requests per minute | `rpm` | Sliding one-minute window; exceeding returns `RATE_LIMITED` (429) |
| Tokens per minute | `tpm` | Sliding one-minute window over request tokens; exceeding returns `RATE_LIMITED` (429) |
| Expiry | `expiresAt` | ISO date-time; after it the key is refused |
| Provider allowlist | `allowedProviders` | Only these provider ids may be routed |
| Model allowlist | `allowedModels` | Only these model ids/patterns may be requested |
| Route allowlist | `allowedRoutes` | Only these request routes may be used |
| Budget | `budget: { usd, period }` | Spends summed over `day`, `week`, `month` or `total`; exceeding returns `BUDGET_EXCEEDED` (402) |
| Enabled | `enabled` | Paused keys are refused without being revoked |

The same limits are shown by `GET /v1/keys` (v5 shape `{ object, data }` plus the v4 projection and
the effective `requireApiKey`). Revoking a key (`DELETE /v1/keys/:id`) marks it revoked
irreversibly.

## Enforcing auth

By default the gateway behaves as configured in the workspace, and `OMNIHILBRAS_REQUIRE_API_KEY`
forces key enforcement on or off. The same value is reported by `GET /v1/keys` as `requireApiKey`.
When enforcement is off, requests from loopback that present no key operate as the local operator —
convenient for a single-user machine, but anyone who can reach the port has owner access.

```bash
# create an operator key with a monthly $5 budget and 60 rpm
curl http://127.0.0.1:20138/v1/keys \
  -H "Authorization: Bearer $(omnihilbras token)" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "coding-agent",
    "role": "operator",
    "limits": { "rpm": 60, "budget": { "usd": 5, "period": "month" } }
  }'
```

The response contains the secret once; store it in the client, not in the browser. Add a
`allowedModels` or `allowedProviders` list to scope a key to one workflow.

## Budgets and spend

Two spend records exist: per-request usage rows (tokens, cache reads, latency and cost) and the
key budget ledger used for `evaluateBudget`. The dashboard **Usage** and **Keys** pages read the
same rows the API serves. `day`, `week`, `month` and `total` periods reset at UTC boundaries; a
`total` budget never resets.

## Dashboard token

The dashboard token is written to `dashboard-token` in the data directory (printed by
`omnihilbras token`). The dashboard server proxy attaches it to same-origin calls, so browser code
never sees the secret. Treat the file like a password; rotating it means replacing the file and
restarting the gateway.
