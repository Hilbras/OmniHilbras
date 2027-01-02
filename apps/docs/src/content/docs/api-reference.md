---
title: API reference
description: Inference lanes, request headers, response metadata, provider error envelopes and streaming failure rules for the OmniHilbras gateway.
---

Base URL: `http://127.0.0.1:20138` (CLI/checkout) or `http://127.0.0.1:20198` (packaged desktop).
All request and response bodies are JSON unless noted; streaming responses are SSE.

## Authentication

Send an API key as `Authorization: Bearer <key>` on every call. The dashboard token is accepted
either as a bearer token or in `x-omnihilbras-dashboard-token`. Roles and limits are described in
[API keys, roles and limits](/docs/api-keys/).

## Inference lanes

| Endpoint | Shape | Notes |
|---|---|---|
| `POST /v1/chat/completions` | OpenAI Chat Completions | JSON or SSE, tools, tool loops, mixed content parts (`text`, `image_url`, `file`, `input_audio`, `video_url`) |
| `POST /v1/messages` | Anthropic Messages | JSON or SSE; tools and thinking blocks translated per wire |
| `POST /v1/responses` | OpenAI Responses | JSON or SSE; tools and tool loops |
| `POST /v1/messages/count_tokens` | Anthropic token counting | Same auth and limits as other lanes |

The gateway translates tools, tool results and `tool_choice` for every wire family. Providers
whose wire has no explicit tool choice (Kiro) express it as a prompt policy. Media a wire cannot
carry becomes a visible text placeholder instead of being dropped.

### Request metadata headers

| Header | Effect |
|---|---|
| `x-omnihilbras-provider` | Confine resolution to one provider id |
| `x-omnihilbras-connection` | Prefer (pin) one connection account; siblings still fail over |
| `x-omnihilbras-phase` | `plan` or `execute` for `oh/plan-exec` |
| `x-omnihilbras-conversation-id` | Stable conversation id for cache-safe token-saver sessions |
| `x-omnihilbras-token-saver` | Set `off` to bypass compression for this request |

## Responses

Non-streaming chat responses keep the OpenAI shape and add routing attribution on the message:
`provider`, `connection`, `role`, `phase`, `virtual_model` and `upstream_model` when applicable.
Usage rows record the serving account, attempt path, token counts, cache reads, latency and cost.

Streaming responses use SSE `data:` chunks ending with `[DONE]` (chat) or the protocol's native
event stream (Messages/Responses). Chat requests emit an immediate `: keep-alive` comment so proxies
do not time out while a slow provider thinks. If a provider fails **before** its first event inside
the 10-second grace budget, the gateway returns the provider's HTTP status with a normal JSON error
envelope instead of a 200 SSE stream; after the first event, failures are SSE error frames.

## Error envelope

```json
{
  "error": {
    "code": "PROVIDER_ERROR",
    "message": "The provider stream failed. (429 rate_limit): Too many requests.",
    "requestId": "req_...",
    "provider": "tokenrouter",
    "status": 429,
    "retryable": true,
    "providerCode": "rate_limit",
    "providerDetail": "rate_limit_exceeded",
    "providerMessage": "Too many requests. Please try again later.",
    "hint": "The provider is rate limiting this account; retry after a short wait or add another account.",
    "retryAfterMs": 1500
  }
}
```

`code` is the gateway error class; `providerCode` is the normalized provider failure kind (`auth`,
`permission`, `rate_limit`, `quota`, `model_not_found`, `not_found`, `context_length`,
`content_filter`, `bad_request`, `overloaded`, `timeout`, `network`, `server`, `unknown`).

| Gateway code | HTTP status | Typical cause |
|---|---|---|
| `INVALID_REQUEST` | 400 | Body failed schema validation |
| `UNAUTHORIZED` | 401 | Missing or unknown key, expired key |
| `FORBIDDEN` | 403 | Role lacks access to the route |
| `POLICY_DENIED` | 403 | Key allowlist, origin or operator policy refused |
| `NOT_FOUND` | 404 | Unknown route, model or record |
| `CONFLICT` | 409 | Duplicate name or incompatible state |
| `RATE_LIMITED` | 429 | Per-key RPM/TPM exceeded |
| `BUDGET_EXCEEDED` | 402 | Per-key dollar budget exhausted for its period |
| `PROVIDER_ERROR` | 502 | Upstream refused or failed (status field carries provider status) |
| `PROVIDER_UNAVAILABLE` | 503 | No account route is eligible |
| `UPSTREAM_TIMEOUT` | 504 | Provider timed out |
| `STREAM_ERROR` | 502 | Stream broke after it started |
| `NOT_SUPPORTED` | 400/501 | OAuth card or wire feature not implemented |
| `SERVICE_UNAVAILABLE` | 503 | Vault or runtime dependency missing |

Validation failures, provider refusals and missing routes all use this shape. A client should show
`error.message` verbatim and branch on `code`/`providerCode` and `retryable`.

## Discovery and observability

| Endpoint | Purpose |
|---|---|
| `GET /v1/models` | Saved model ids, capabilities (`tools`/`vision`/`reasoning` when declared), published aliases and custom models |
| `GET /v1/models/info`, `GET /v1/models/info/*` | Rich per-model descriptor: the `/v1/models` fields plus serving provider, connection and live availability |
| `GET /v1/models/availability` | Models currently cooling down (degraded or account cooldown) with reason and expiry |
| `GET /v1/providers`, `GET /v1/providers/:id` | Provider manifests and catalogs |
| `GET /v1/routing` | Current routing state: providers, accounts, strategies, latency |
| `GET /v1/usage`, `GET /v1/spend` | Request ledger and spend totals |
| `GET /v1/events`, `GET /v1/logs`, `GET /v1/logs/stream` | Recent events, logs and live SSE logs |
| `GET /v1/health/:providerId` | Probe provider health |
| `GET /health` | Build, status and uptime (public) |
| `GET /metrics` | Prometheus counters including token-saver savings (public) |
| `GET /v1/openapi` | OpenAPI document for the gateway surface |
| `GET /v1/translators`, `GET /v1/runtime/opencode`, `GET /v1/system/info` | Translator catalog, runtime status, build info |

Management routes (`/v1/keys`, `/v1/connections`, `/v1/settings`, `/v1/models/catalog`, `/v1/backup/*`, `/v1/mcp/servers`,
`/v1/prompts`, `/v1/skills`, `/v1/virtual-models`, `/v1/guardrails`, `/v1/webhooks`, `/v1/batches`,
`/v1/cache`, `/v1/oauth/*`, `/v1/system/shutdown`) require an owner key; see the role table in
[API keys, roles and limits](/docs/api-keys/).

## Pagination and dates

List envelopes use `{ "object": "list", "data": [ ... ] }`. Timestamps are ISO-8601 UTC strings.
Usage and spend routes accept period filters (`today`, `24h`, `7d`, `30d`, `60d`, `all`) as
documented by the dashboard calls.
