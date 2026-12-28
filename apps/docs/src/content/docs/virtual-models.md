---
title: Virtual models
description: Route by role with oh/auto or switch deterministically between plan and execute with oh/plan-exec, configured on the Models page.
---

Virtual models are router strategies stored in `v4.virtual-models` and listed in `/v1/models`
while enabled. Both built-ins are seeded disabled on first boot, need at least one target, and
cannot nest another `oh/*` route.

## `oh/auto` — routed specialist

A strong **brain** model receives a capped digest of the conversation and returns one JSON role
choice from the configured list. The chosen **role** then streams the answer and owns the tool
loop. You pay strong-model rates for a short routing decision, not for the output.

```json
{
  "id": "oh/auto",
  "strategy": "router",
  "brain": {
    "targets": [{ "connectionId": "conn_x", "upstreamModelId": "gpt-5.4", "priority": 0, "enabled": true }],
    "maxTokens": 256
  },
  "roles": [
    {
      "id": "main",
      "label": "Main",
      "enabled": true,
      "targets": [{ "connectionId": "conn_y", "upstreamModelId": "claude-sonnet", "priority": 0, "enabled": true }]
    }
  ],
  "defaultRole": "main",
  "digestMaxChars": 6000
}
```

- The digest is system prompt, first user message, last assistant snippet and last user message,
  capped by `digestMaxChars`; tool transcripts are excluded.
- Candidates that cannot serve the request (tools, image/file input, context length) are dropped
  before the brain chooses.
- A tool-loop continuation reuses the role pinned to the conversation (or request id) without a
  second brain call.
- An invalid/unknown decision or a brain failure falls back to `defaultRole` with `routerFallback`
  metadata.
- Both calls are recorded: the brain row carries `meta.slot = "brain"`, the specialist row carries
  `meta.virtualModel` and `meta.role`.

Configure the brain targets, roles, default role, token cap and digest cap on **Models → Auto
router**. The full algorithm is in the [oh/auto notes](/docs/auto-router/).

## `oh/plan-exec` — deterministic switch

No classifier and no extra tokens. The client names the phase; the gateway uses that phase's
target list:

- **Model suffix:** `oh/plan-exec:plan` or `oh/plan-exec:execute`.
- **Header:** `x-omnihilbras-phase: plan` (or `execute`) with the base id.
- No suffix and no header → `defaultPhase` (configured, `execute` by default).

Tool loops stay pinned to the phase they started in, and a phase whose targets cannot carry the
request (missing tools, images, context room) falls back to the other phase with
`routerFallback: "phase-unavailable"`.

```json
{
  "id": "oh/plan-exec",
  "strategy": "phase",
  "phases": {
    "plan": [{ "connectionId": "conn_x", "upstreamModelId": "claude-opus", "priority": 0, "enabled": true }],
    "execute": [{ "connectionId": "conn_y", "upstreamModelId": "claude-sonnet", "priority": 0, "enabled": true }]
  },
  "defaultPhase": "execute"
}
```

Use `oh/plan-exec` when the client already knows whether it is planning or executing. Use `oh/auto`
when the client does not know and a brain should pick. The [plan/execute notes](/docs/plan-execute/)
cover the selection rules and when to choose each.

## Choosing between them

| | `oh/auto` | `oh/plan-exec` |
|---|---|---|
| Extra model call | One capped brain call per conversation turn | None |
| Selection | Brain chooses a configured role | Client suffix/header or default phase |
| Best for | Unknown intent, mixed specialist roles | Explicit plan-mode / execute-mode workflows |
| Failure fallback | `defaultRole` | Other phase (`phase-unavailable`) |
