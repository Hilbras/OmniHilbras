# `oh/plan-exec` — deterministic plan/execute switch

The `opusplan`-style alternative to `oh/auto`: **no classifier, no per-turn router tokens.** The
client names the phase and the gateway uses the target configured for it.

```
client (plan mode)     → oh/plan-exec:plan     → strong planning target
client (execute mode)  → oh/plan-exec:execute  → fast implementation target
client (no suffix)     → oh/plan-exec          → default phase (execute unless configured)
```

## Configuration

`strategy: "phase"` on a virtual model:

```json
{
  "id": "oh/plan-exec",
  "name": "Plan / execute",
  "enabled": true,
  "strategy": "phase",
  "phases": {
    "plan":    [{ "connectionId": "conn_x", "upstreamModelId": "claude-opus", "priority": 0, "enabled": true }],
    "execute": [{ "connectionId": "conn_y", "upstreamModelId": "claude-sonnet", "priority": 0, "enabled": true }]
  },
  "defaultPhase": "execute"
}
```

`oh/plan-exec` is seeded disabled on first boot, like `oh/auto`. Edit it on **Models → Plan /
execute**, add at least one target to each phase, and enable it.

## How a client selects a phase

Either is enough:

- **Model suffix:** send `oh/plan-exec:plan` or `oh/plan-exec:execute`. The suffixes are listed in
  `/v1/models` and resolve as aliases of the base id.
- **Header:** send `x-omnihilbras-phase: plan` (or `execute`) with the base id.

No suffix and no header → `defaultPhase`.

## Rules

- **No router call.** This is a deterministic pick; the plan and execute targets are the only model
  calls.
- **Tool loops stay pinned.** If the conversation is continuing a tool loop, the phase it started in
  is reused even if the request carries a different suffix. Switching providers mid-loop breaks
  tool-call IDs, reasoning blocks, and prompt cache.
- **Capability filter applies.** A phase target that cannot carry the request (tools, images,
  context) is skipped. If the requested phase has no eligible target, the other phase is used and
  `routerFallback: "phase-unavailable"` is recorded.
- **Fallback order inside a phase** is the target list order, with the same retryable-error rules as
  the rest of the gateway.
- Usage records the chosen phase (`meta.phase`), the real provider/connection, and
  `meta.virtualModel`; non-stream chat returns `provider`, `connection`, `phase`, `virtual_model`,
  `upstream_model`.

## When to use it

Use `oh/plan-exec` when the client already knows whether it is planning or executing — Claude Code's
plan mode, an agent with an explicit plan step, or a workflow that separates design from
implementation. Use `oh/auto` when the client does not know and a brain should choose a specialist.

The two strategies are independent: a phase target may be the same model `oh/auto` uses, but a phase
model cannot nest another `oh/*` route.
