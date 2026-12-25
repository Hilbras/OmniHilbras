/**
 * Outbound MCP tools: the runtime, stdio/HTTP sessions and the completion loops that execute tool
 * calls between model rounds. The implementation is split under `./mcp/`.
 */
export { completeWithMcp, streamWithMcp } from './mcp/completion.ts';
export { McpRuntime } from './mcp/runtime.ts';
export type { McpToolDef } from './mcp/types.ts';
