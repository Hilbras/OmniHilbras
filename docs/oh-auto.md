# `oh/auto` — routed specialist model

A built-in virtual model whose **brain** is a strong model used only to choose a specialist for the
current turn. The specialist (chosen per role) does the actual work. The point is cost: pay
strong-model rates for a small routing decision, not for the output.

```
client → oh/auto
           brain (strong, capped output) → {"role":"coder"}
           coder (configured account/model) → streams the answer, owns tools
```

## Config (stored in `v4.virtual-models`, `strategy: "router"`)

```json
{
  "id": "oh/auto",
  "name": "Auto",
  "enabled": true,
  "strategy": "router",
  "brain": {
    "targets": [{ "connectionId": "conn_x", "upstreamModelId": "gpt-5.4", "priority": 0, "enabled": true }],
    "maxTokens": 256
  },
  "roles": [
    {
      "id": "main",
      "label": "Main",
      "description": "General conversation and anything that does not clearly fit another role.",
      "enabled": true,
      "targets": [{ "connectionId": "conn_y", "upstreamModelId": "claude-sonnet", "priority": 0, "enabled": true }]
    }
  ],
  "defaultRole": "main",
  "digestMaxChars": 6000
}
```

- Every target is an ordered fallback list (account + upstream model).
- `main` is the role used when the brain is unavailable, the decision is invalid, or the request is
  a tool-loop continuation.
- `oh/auto` is seeded disabled; the engine registers it once a brain target exists and it is enabled.

## Routing algorithm

1. **Digest** — system prompt, first user message, last assistant snippet, last user message; capped
   by `digestMaxChars`. Never the full tool transcript.
2. **Candidates** — for each enabled role, resolve its targets through the map router and drop targets
   that cannot serve this request (tools, image/file input, context length).
3. **Pin** — if the conversation (header or derived session key) already chose a role and this is a
   tool-loop continuation, reuse it without calling the brain. A single HTTP request also pins by
   request id (MCP loop).
4. **Brain** — one non-stream call, `max_tokens` capped, closed role list, JSON-only answer. Invalid
   or unknown role → `defaultRole`.
5. **Dispatch** — call the chosen role's targets in order; retry retryable provider failures across
   targets; the role's own account rotation still applies inside the adapter.
6. **Attribute** — mutate the outer target with the specialist's provider/connection/model/role so the
   usual usage row records who answered; write a second usage row for the brain call.

Brain failure → `defaultRole` with `routerFallback` metadata. Specialist failure after all fallbacks
→ the provider error surfaces as usual.

## Token-saving rules

- The brain only ever sees the digest, never the growing history.
- The brain output is capped and contains one JSON object.
- The specialist streams and owns tools; the brain is not in the tool loop.
- No planner/reviewer pass in v1. The routing decision is the only extra call.
- Usage shows brain cost separately (`meta.slot = "brain"`) from the specialist (`meta.slot` absent,
  `meta.virtualModel = "oh/auto"`, `meta.role`).

## Surfaces

- `/v1/models` lists `oh/auto` while it is enabled.
- `/v1/chat/completions`, `/v1/messages`, `/v1/responses` all work: the engine is a `ProviderAdapter`
  registered in the map router.
- Non-stream chat responses add `provider`, `connection`, `role`, `virtual_model`, `upstream_model` so
  the Models page test can say who answered.
- Models page: `Auto router` strategy, brain target editor, specialist roles (id/label/description/
  enabled/targets), default role, brain token cap, digest cap. `oh/auto` is reserved: editable,
  seeded on boot.

## Non-goals (v1)

- No automatic plan-then-execute chain, no reviewer, no fusion.
- No free-form role invention by the brain; it may only choose from configured roles.
- No recursive `oh/*` targets.
- No mid-tool-loop model switching.

## Test plan

- Digest excludes tool transcripts and respects the cap.
- Decision parser accepts JSON and a bare role token; rejects unknown ids.
- Capability filter drops tool-less/vision-less/too-small-context targets.
- Brain failure falls back to `defaultRole`; invalid decision falls back with metadata.
- Specialist fallback walks targets and stops on a non-retryable error.
- Usage writes one brain row + one specialist row; target mutation sets provider/connection/role.
- Streaming: brain runs before the first specialist chunk; first-chunk failure fails over.
- Chat integration: `oh/auto` resolves, returns provider/connection/role, and records both rows.
- `pnpm verify` green.
