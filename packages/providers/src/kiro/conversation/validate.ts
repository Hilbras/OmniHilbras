import type { ChatMessage } from '@omnihilbras/contract';
import { clone, text } from './helpers.ts';
import {
  appendText,
  buildTurns,
  emptyUserContent,
  flattenResults,
  mergeIntoAssistant,
  mergeIntoUser,
  reconcilePair,
  toolCallText,
} from './turns.ts';
import {
  KIRO_EMPTY_USER_PLACEHOLDER,
  type KiroRepairReport,
  type KiroToolSpec,
  type KiroTurn,
  type KiroUserMessage,
} from './types.ts';

export interface KiroConversation {
  history: KiroTurn[];
  currentMessage: KiroUserMessage;
  valid: boolean;
  errors: string[];
  repairs: KiroRepairReport;
}

export function emptyRepairs(): KiroRepairReport {
  return { missingResults: 0, orphanResults: 0, invalidToolUses: 0, droppedTools: 0, mergedTurns: 0 };
}

/** Validate the final wire conversation without mutating it. */
export function validateKiroConversation(
  history: KiroTurn[],
  currentMessage: KiroUserMessage,
  toolSpecs: KiroToolSpec[],
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const turns: KiroTurn[] = [...history, currentMessage];
  const specNames = new Set(toolSpecs.map((spec) => spec.toolSpecification.name));
  const usedIds = new Set<string>();
  for (let index = 0; index < turns.length; index++) {
    const expectedUser = index % 2 === 0;
    const turn = turns[index];
    if (!turn) continue;
    const isUser = 'userInputMessage' in turn;
    if (isUser !== expectedUser) errors.push(`role:${index}`);
    if (!isUser) {
      const calls = turn.assistantResponseMessage.toolUses ?? [];
      const next = turns[index + 1];
      const results =
        next && 'userInputMessage' in next ? (next.userInputMessage.userInputMessageContext?.toolResults ?? []) : [];
      const resultIds = new Set(results.map((result) => result.toolUseId));
      if (calls.length !== results.length || calls.some((call) => !resultIds.has(call.toolUseId))) {
        errors.push(`pair:${index}`);
      }
      for (const call of calls) {
        if (!call.toolUseId || usedIds.has(call.toolUseId)) errors.push(`id:${index}`);
        usedIds.add(call.toolUseId);
        if (!specNames.has(call.name)) errors.push(`spec:${index}`);
      }
    } else if (index === 0) {
      if ((turn.userInputMessage.userInputMessageContext?.toolResults ?? []).length > 0) errors.push('orphan:0');
    }
  }
  if (!currentMessage.userInputMessage.content) errors.push('current');
  return { valid: errors.length === 0, errors };
}

function flattenAllTools(turns: KiroTurn[], repairs: KiroRepairReport): void {
  for (const turn of turns) {
    if ('assistantResponseMessage' in turn) {
      const calls = turn.assistantResponseMessage.toolUses ?? [];
      for (const call of calls) {
        appendText(turn, toolCallText({ name: call.name, input: call.input }));
        repairs.droppedTools++;
      }
      delete turn.assistantResponseMessage.toolUses;
    } else {
      const results = turn.userInputMessage.userInputMessageContext?.toolResults ?? [];
      if (results.length > 0) {
        flattenResults(turn, results);
        repairs.orphanResults += results.length;
        if (turn.userInputMessage.userInputMessageContext)
          delete turn.userInputMessage.userInputMessageContext.toolResults;
      }
    }
  }
}

export function canonicalizeKiroConversation(input: {
  history: KiroTurn[];
  currentMessage: KiroUserMessage;
  modelId: string;
  toolSpecs?: KiroToolSpec[];
  nameMap?: Map<string, string>;
  repairs?: KiroRepairReport;
}): KiroConversation {
  const repairs = input.repairs ?? emptyRepairs();
  const toolSpecs = input.toolSpecs ?? [];
  const nameMap = input.nameMap ?? new Map<string, string>();
  const turns = [...input.history.map(clone), clone(input.currentMessage)];

  // Strictly alternating, user first and last.
  const alternating: KiroTurn[] = [];
  for (const turn of turns) {
    const previous = alternating[alternating.length - 1];
    if (previous && 'userInputMessage' in previous && 'userInputMessage' in turn) {
      mergeIntoUser(previous, turn);
      repairs.mergedTurns++;
    } else if (previous && 'assistantResponseMessage' in previous && 'assistantResponseMessage' in turn) {
      mergeIntoAssistant(previous, turn);
      repairs.mergedTurns++;
    } else {
      alternating.push(turn);
    }
  }
  if (alternating.length === 0) {
    alternating.push({ userInputMessage: { content: '', modelId: input.modelId } });
  }
  const first = alternating[0];
  if (first && 'assistantResponseMessage' in first) {
    alternating.unshift({ userInputMessage: { content: KIRO_EMPTY_USER_PLACEHOLDER, modelId: input.modelId } });
  }
  const lastAlternating = alternating[alternating.length - 1];
  if (lastAlternating && 'assistantResponseMessage' in lastAlternating) {
    alternating.push({ userInputMessage: { content: KIRO_EMPTY_USER_PLACEHOLDER, modelId: input.modelId } });
  }

  for (const turn of alternating) {
    if ('userInputMessage' in turn) {
      const message = turn.userInputMessage;
      message.content =
        text(message.content).trim() ||
        emptyUserContent((message.userInputMessageContext?.toolResults ?? []).length > 0);
      message.modelId ||= input.modelId;
      delete message.userInputMessageContext?.tools;
    } else {
      turn.assistantResponseMessage.content = text(turn.assistantResponseMessage.content).trim() || '...';
    }
  }

  const specNames = new Set(toolSpecs.map((spec) => spec.toolSpecification.name));
  const usedIds = new Set<string>();
  for (let index = 0; index < alternating.length; index += 2) {
    const user = alternating[index];
    if (!user || !('userInputMessage' in user)) continue;
    if (index === 0) {
      const leading = user.userInputMessage.userInputMessageContext?.toolResults ?? [];
      if (leading.length > 0) {
        flattenResults(user, leading);
        repairs.orphanResults += leading.length;
        if (user.userInputMessage.userInputMessageContext)
          delete user.userInputMessage.userInputMessageContext.toolResults;
      }
    }
    const assistant = alternating[index + 1];
    const nextUser = alternating[index + 2];
    if (assistant && 'assistantResponseMessage' in assistant && nextUser && 'userInputMessage' in nextUser) {
      reconcilePair(assistant, nextUser, index + 1, nameMap, specNames, usedIds, repairs);
    }
  }

  const currentMessage = alternating[alternating.length - 1] as KiroUserMessage;
  currentMessage.userInputMessage.userInputMessageContext ??= {};
  if (toolSpecs.length > 0) currentMessage.userInputMessage.userInputMessageContext.tools = clone(toolSpecs);
  if (!currentMessage.userInputMessage.userInputMessageContext.tools?.length) {
    delete currentMessage.userInputMessage.userInputMessageContext.tools;
  }
  if (!currentMessage.userInputMessage.userInputMessageContext.toolResults?.length) {
    delete currentMessage.userInputMessage.userInputMessageContext.toolResults;
  }
  if (Object.keys(currentMessage.userInputMessage.userInputMessageContext).length === 0) {
    delete currentMessage.userInputMessage.userInputMessageContext;
  }

  let history = alternating.slice(0, -1);
  let validation = validateKiroConversation(history, currentMessage, toolSpecs);
  if (!validation.valid) {
    flattenAllTools(alternating, repairs);
    history = alternating.slice(0, -1);
    validation = validateKiroConversation(history, currentMessage, toolSpecs);
  }
  return {
    history,
    currentMessage,
    valid: validation.valid,
    errors: validation.errors,
    repairs,
  };
}

export function buildKiroTurns(
  messages: ChatMessage[],
  model: string,
): { turns: KiroTurn[]; repairs: KiroRepairReport } {
  const repairs = emptyRepairs();
  return { turns: buildTurns(messages, model, repairs), repairs };
}
