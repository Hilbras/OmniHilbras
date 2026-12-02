# Plan: outbound MCP servers

**Status:** complete — client, registry, inference loop (streaming and non-streaming), routes, dashboard page and
tests are in the tree; `pnpm verify` is the gate.

## The gap this closes

The gateway already had two MCP surfaces, and neither was a client:

- `POST /v1/mcp` — the gateway **as** an MCP server, with three introspection tools. Something else calls it.
- `/v1/mcp/plugins` — a supervised stdio bridge a **browser** drives over SSE.

Nothing ever connected to an MCP server to bring its tools into a provider request. So "all providers can't use the
MCPs" was accurate: no request path declared them, nothing executed a returned call, and no registry existed.

## Product shape

```text
mcp-servers.json (operator state)
  { id, transport: stdio | http, enabled, command/args/env/cwd  OR  url/headers,
    tools: { allow?, deny? }, timeoutMs }

enabled server ──► initialize + tools/list (cached 60 s)
                ──► declared to a tool-capable provider as mcp__<server>__<tool>
                ──► a returned call is executed by the gateway
                ──► the result is appended and the model is asked again (≤ 4 rounds)
```

- **Id**: `^[a-z][a-z0-9-]{0,19}$`; tool names are sanitised to `[A-Za-z0-9_-]` within 64 characters, with a hash
  suffix on collision.
- **Transports**: stdio (`shell: false`, absolute command, argv array) and Streamable HTTP (one POST per message,
  JSON or SSE answer, `Mcp-Session-Id` echoed after initialize).
- **Opt out**: `x-omnihilbras-mcp: off` for one request; `OMNIHILBRAS_MCP=off` for the process.
- **Bounds**: `OMNIHILBRAS_MCP_MAX_TOOLS` (200), `OMNIHILBRAS_MCP_RESULT_BYTES` (64 KiB).

## Files

| File | Role |
| --- | --- |
| `Kernel/API/src/core/mcp-client.ts` | Protocol: initialize, tools/list (paged), tools/call, bounded results |
| `Kernel/API/src/core/mcp-registry.ts` | Live surface: namespacing, allow/deny, failure cooldown, execution |
| `Kernel/API/src/core/mcp-servers.ts` | Persisted registry; header/env values never projected |
| `Kernel/API/src/routes/mcpServers.ts` | `GET`/`PUT`/`DELETE` + real `POST …/test` |
| `Kernel/API/src/core/service.ts` | `runGatewayToolRounds` (local + MCP) and `streamWithMcpToolRounds` |
| `src/pages/McpPage.tsx` | `/dashboard/mcp` management page |

## Security decisions

- A server is spawned **only** by an id the operator registered; no request can name a command, argv, URL or
  environment value. This is the same rule as the plugin bridge, for the same reason: a gateway key must not be an
  arbitrary-process API.
- A header value is a credential. `publicMcpServer()` reports `headerNames`/`envNames` and never a value; `PUT` with
  `headers` absent keeps the stored map, so an edit form never receives a secret back.
- MCP tools are declared only to a provider whose capability row serves function tools, and only when the definition
  survived the schema budget. A dropped definition is not executable.
- Tool results are bounded (64 KiB) and an image/resource block is named rather than inlined.
- A failed server is cooled down for 30 s instead of retried on every turn; the dashboard Test button forces a real
  measurement.

## Deliberate limitations

- **Resources, prompts and sampling are not implemented.** The client speaks `initialize`, `tools/list` and
  `tools/call`; a server that needs more is not a server whose tools this gateway can run.
- **A mixed round is lossy.** If one provider round returns both client-declared calls and MCP calls, the streamed
  path forwards the client's calls and drops the MCP ones with a warning, because executing a tool whose result
  cannot enter the same conversation is a side effect with no reader. Measured models rarely mix, and the
  non-streaming loop follows the local-tool precedent (`completeToolRounds` fills the unanswered client call).
- **No OAuth flow for remote MCP.** A remote server that needs a bearer token is configured with a stored header;
  there is no interactive grant, and the route cannot read the value back.
- **Streamed calls are forwarded at round end** when MCP is active. A piecemeal forward could leak an MCP call before
  its name was known, which is the one thing the client must never see.

## Verification

- `Kernel/API/test/mcp-client.test.js` — stdio and HTTP transports against real local fixtures, timeout, error result,
  SSE, result flattening and bounding.
- `Kernel/API/test/mcp-registry.test.js` — namespacing/collisions, allow/deny, disabled records, invalidation, real
  test measurements, failure cooldown.
- `Kernel/API/test/mcp-gateway-tools.test.js` — a provider receives the tools, a call is executed and fed back,
  usage is summed, opt-out, a web provider receives nothing, streaming suppresses MCP calls, client calls still
  pass through.
- `Kernel/API/test/mcp-servers-route.test.js` — CRUD, redaction, 400/404 shapes, a failed test is `ok: false`, auth.
- `Kernel/API/test/mcp-servers-store.test.js` — restart, header keep/clear semantics, tolerant load, strict import.
- `tests/gateway-routes.test.js` — the new paths have spec lines in `docs/SPEC-SDK.md`.
