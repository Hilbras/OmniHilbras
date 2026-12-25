/**
 * Kiro conversation construction: the wire types, helper guards, tool-spec normalisation, turn
 * building and repair/validation. The implementation is split under `./conversation/`.
 */
export { normalizeKiroToolSpecs } from './conversation/tool-specs.ts';
export {
  KIRO_EMPTY_USER_PLACEHOLDER,
  KIRO_TOOL_DESCRIPTION_MAX_LENGTH,
  KIRO_TOOL_ID_MAX_LENGTH,
  KIRO_TOOL_NAME_MAX_LENGTH,
  KIRO_TOOL_RESULTS_PLACEHOLDER,
  type KiroAssistantMessage,
  type KiroRepairReport,
  type KiroToolResult,
  type KiroToolSpec,
  type KiroToolUse,
  type KiroTurn,
  type KiroUserMessage,
} from './conversation/types.ts';
export {
  buildKiroTurns,
  canonicalizeKiroConversation,
  emptyRepairs,
  type KiroConversation,
  validateKiroConversation,
} from './conversation/validate.ts';
