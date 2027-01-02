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

## Smart combo — `strategy: "smart"`

A smart combo is a user-created virtual model (any id) whose `targets` are the member models and
whose `brain` is a small classifier call. The classifier receives a capped digest of the
conversation and the member list, and answers `{"choice":"<model id>","confidence":<0..1>}`. The
chosen member answers; the classifier is never in the tool loop.

```json
{
  "id": "combo/daily",
  "strategy": "smart",
  "targets": [
    { "connectionId": "conn_fast", "upstreamModelId": "gpt-4o-mini", "priority": 0, "enabled": true },
    { "connectionId": "conn_strong", "upstreamModelId": "claude-sonnet", "priority": 1, "enabled": true }
  ],
  "brain": {
    "targets": [{ "connectionId": "conn_x", "upstreamModelId": "gpt-5.4", "priority": 0, "enabled": true }],
    "maxTokens": 256
  },
  "smartPolicy": "smart",
  "confidenceThreshold": 0.8,
  "digestMaxChars": 6000
}
```

`smartPolicy` decides when a later turn may switch members:

| Policy | Behaviour |
|---|---|
| `smart` (default) | Switch when the new choice reaches `confidenceThreshold` (default `0.8`). |
| `strict` | Choose once per session, then lock the member without calling the classifier again. |
| `per-turn` | Re-evaluate every turn and never store a sticky session. |
| `smart-switch-70` / `-80` / `-90` (any `1`–`99`) | Keep the sticky member unless the new choice reaches N% confidence. |

- **Sticky sessions** are keyed by the conversation id, or a hash of the conversation opening when
  the client sends none. They live 2 hours (5000 entries max). Below the threshold the sticky member
  is retained for prompt-cache warmth; the first turn with low confidence falls back to priority
  order. A tool-loop continuation reuses the sticky member without a new classifier call.
- **Fallbacks** keep the priority order instead of failing: `brain-unconfigured` (no brain targets),
  `brain-failed`, `invalid-decision` (unknown model id), `below-threshold` (first turn). A chosen
  member that fails is skipped and its sticky session is cleared.
- **Capability-aware ordering** floats members that satisfy the request's hard capabilities
  (vision, PDF, audio, video — read from the current user turn) and soft capability (search, from
  a search tool) ahead of the rest; it is a stable sort and never drops a member.
- **Tool-history flattening**: a member whose catalog explicitly states no tool support receives
  the request with `tools`/`tool_choice` removed and tool turns rewritten as prose
  (`[Called tools: …]`, `[Tool result: …]`).
- The classifier call is recorded like `oh/auto`'s brain row (`meta.slot = "brain"`); the member
  row carries `meta.virtualModel`.

## Choosing between them

| | `oh/auto` | `oh/plan-exec` | Smart combo |
|---|---|---|---|
| Extra model call | One capped brain call per conversation turn | None | One capped classifier call while sticky evaluates |
| Selection | Brain chooses a configured role | Client suffix/header or default phase | Classifier picks a combo member, sticky per session |
| Best for | Unknown intent, mixed specialist roles | Explicit plan-mode / execute-mode workflows | Priority list of members with cost/latency-aware switching |
| Failure fallback | `defaultRole` | Other phase (`phase-unavailable`) | Priority order / retained sticky member |
