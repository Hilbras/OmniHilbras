export const KIRO_TOOL_RESULTS_PLACEHOLDER = 'Tool results provided.';
export const KIRO_EMPTY_USER_PLACEHOLDER = 'continue';
export const KIRO_TOOL_NAME_MAX_LENGTH = 64;
export const KIRO_TOOL_DESCRIPTION_MAX_LENGTH = 10_237;
export const KIRO_TOOL_ID_MAX_LENGTH = 64;

export interface KiroToolUse {
  toolUseId: string;
  name: string;
  input: Record<string, unknown>;
}

export interface KiroToolResult {
  toolUseId: string;
  status: 'success' | 'error';
  content: Array<{ text: string }>;
}

export interface KiroUserMessage {
  userInputMessage: {
    content: string;
    modelId: string;
    origin?: 'AI_EDITOR';
    images?: Array<{ format: string; source: { bytes: string } }>;
    userInputMessageContext?: {
      tools?: KiroToolSpec[];
      toolResults?: KiroToolResult[];
    };
  };
}

export interface KiroAssistantMessage {
  assistantResponseMessage: {
    content: string;
    toolUses?: KiroToolUse[];
  };
}

export type KiroTurn = KiroUserMessage | KiroAssistantMessage;

export interface KiroToolSpec {
  toolSpecification: {
    name: string;
    description: string;
    inputSchema: { json: Record<string, unknown> };
  };
}

export interface KiroRepairReport {
  missingResults: number;
  orphanResults: number;
  invalidToolUses: number;
  droppedTools: number;
  mergedTurns: number;
}
