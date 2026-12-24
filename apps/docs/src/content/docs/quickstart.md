---
title: Quick start
description: Install OmniHilbras, start the gateway, save a provider, mint a key and call the OpenAI-compatible endpoint.
---

## Install and start

```bash
npm install -g @hilbras/omnihilbras
omnihilbras start
omnihilbras status
```

The first start prints the dashboard token and creates the owner API key. The gateway listens on
`127.0.0.1:20138` by default; the dashboard is served from the same process.

## Add a provider

Open the dashboard (`/dashboard`), go to **Providers** and pick a provider. An API-key provider asks
for the key once; an OAuth provider hands you to the provider's own consent screen (or a device code)
and stores the resulting token. The catalog is fetched from the provider when the credential is
saved — OmniHilbras does not ship seeded model lists.

Every saved account participates in routing. A second account of the same provider becomes another
route for the same model ids, so a rate-limited account fails over to the next one.

## Call the gateway

```bash
curl http://127.0.0.1:20138/v1/models \
  -H "Authorization: Bearer $OMNIHILBRAS_KEY"

curl http://127.0.0.1:20138/v1/chat/completions \
  -H "Authorization: Bearer $OMNIHILBRAS_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"hello"}]}'
```

The same credential works for `POST /v1/messages` (Anthropic Messages) and `POST /v1/responses`;
the gateway translates both to the provider's own wire.

## Endpoints

| Endpoint | Purpose |
|---|---|
| `POST /v1/chat/completions` | OpenAI chat, JSON or SSE, with tools |
| `POST /v1/messages` | Anthropic Messages compatibility |
| `POST /v1/responses` | OpenAI Responses compatibility |
| `GET /v1/models` | Routed model ids and their capabilities |
| `GET /v1/usage` | One row per request: tokens, cache, latency, cost |
| `GET /v1/providers` | Provider manifests and catalogs |
| `GET /health` | Build, status and uptime |
| `GET /metrics` | Prometheus counters, including token-saver savings |

## Configuration

State lives in the data directory (`~/.config/omnihilbras` by default): a SQLite database, the
secrets vault and the installation keyfile. `OMNIHILBRAS_DATA_DIR` moves all of it; `OMNIHILBRAS_PORT`
moves the listener. Provider traffic is pooled and kept alive, and `/metrics` reports reuse.

Set a budget on an API key (dashboard **Keys**) to cap spend; requests are refused with
`BUDGET_EXCEEDED` (HTTP 402) once the key's settled, priced cost reaches the budget over its
period (`day`, `week`, `month` or `total`). Unpriced models are not charged. The other key limits —
expiry, requests per minute (`429 RATE_LIMITED`), tokens per minute (`429`), and the model / provider
/ route allowlists (`403 POLICY_DENIED`) — are enforced on the request path too.
