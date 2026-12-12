import type { ChatCompletionChunk, ChatCompletionRequest } from '@omnihilbras/contract';
import { ProviderRequestError } from '../adapters/openai-compatible.ts';
import { providerFetch } from '../http.ts';
import type { ProviderOAuthCredential, ProviderTarget } from '../types.ts';
import { EventStreamDecoder } from './eventstream.ts';
import { buildKiroRequest } from './request.ts';
import { KiroStreamError, KiroStreamTranslator } from './response.ts';
import { kiroClientVersion, kiroIdentity } from './version.ts';

/**
 * Kiro's HTTP executor: surface order, headers and the one bounded repair retry.
 *
 * `q` is always first. The legacy `codewhisperer` surface authenticates a key and then rejects a
 * valid modern payload with a terminal 400; `runtime.kiro.dev` is deprecated and rejects IAM
 * Identity Center tokens. Amazon surfaces reject a foreign token with 401/403, which fall through,
 * so trying them before `runtime` is safe for every auth method.
 */
const REPAIR_INSTRUCTION = {
  ellipsis: 'Retry the previous response because it ended with only an ellipsis. Return the complete final answer.',
  short_final:
    'Retry the previous response because its final only announced a future action. Complete the check now and return the result.',
  invalid_tool:
    'Retry the previous response because its Kiro tool_call wrapper was malformed. If you use a tool named tool_call, its input must contain a non-empty name and an arguments field.',
} as const;

const RETRYABLE_SHAPES = new Set(['kiro_ellipsis', 'kiro_short_final', 'invalid_kiro_tool_call']);
const BUFFER_LIMIT = 8 * 1024 * 1024;

function contextWindowFor(model: string): number {
  const id = model.toLowerCase();
  if (id.includes('gpt-5.6')) return 272_000;
  if (id.includes('opus-5.5') || id.includes('sonnet-5.5') || id.includes('opus-5') || id.includes('sonnet-5'))
    return 1_000_000;
  return 200_000;
}

function endpointList(credential: ProviderOAuthCredential | undefined): string[] {
  const region = credential?.region || 'us-east-1';
  const qRegion = region === 'eu-central-1' ? region : 'us-east-1';
  const runtimeRegion = region === 'eu-central-1' ? region : 'us-east-1';
  return [
    `https://q.${qRegion}.amazonaws.com/generateAssistantResponse`,
    'https://codewhisperer.us-east-1.amazonaws.com/generateAssistantResponse',
    `https://runtime.${runtimeRegion}.kiro.dev/generateAssistantResponse`,
  ];
}

export function kiroRequestHeaders(
  credential: ProviderOAuthCredential | undefined,
  url: string,
  clientVersion: string,
): Record<string, string> {
  const accessToken = credential?.accessToken ?? '';
  const identity = kiroIdentity(clientVersion);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/vnd.amazon.eventstream',
    'user-agent': identity.userAgent,
    'x-amz-user-agent': identity.amzUserAgent,
    'amz-sdk-request': 'attempt=1; max=3',
    'amz-sdk-invocation-id': crypto.randomUUID(),
    'x-amzn-kiro-agent-mode': 'spec',
    'x-amzn-codewhisperer-machine-id': 'kiro-desktop',
    authorization: `Bearer ${accessToken}`,
    'x-amz-sso-bearer': accessToken,
  };
  if (url.includes('://codewhisperer.')) {
    headers['X-Amz-Target'] = 'AmazonCodeWhispererStreamingService.GenerateAssistantResponse';
  }
  if (credential?.profileArn) headers['x-amzn-codewhisperer-profile-arn'] = credential.profileArn;
  if (credential?.authMethod === 'api_key') headers.TokenType = 'API_KEY';
  if (credential?.authMethod === 'external_idp') headers.TokenType = 'EXTERNAL_IDP';
  return headers;
}

function repairRequest(request: ChatCompletionRequest, shape: keyof typeof REPAIR_INSTRUCTION): ChatCompletionRequest {
  return {
    ...request,
    messages: [...request.messages, { role: 'system', content: REPAIR_INSTRUCTION[shape] }],
  };
}

function mapError(error: unknown): never {
  if (error instanceof KiroStreamError) {
    throw new ProviderRequestError('kiro', error.status, `${error.code}: ${error.message}`);
  }
  throw error;
}

async function readErrorBody(response: Response): Promise<string> {
  const text = await response.text().catch(() => '');
  return text.slice(0, 4_000);
}

export interface KiroStreamOptions {
  signal?: AbortSignal;
  /** Buffer the turn and validate its ending before releasing any of it. */
  integrityGate?: boolean;
  /** Override the AWS surfaces (tests, or an operator pointing at a compatible endpoint). */
  endpoints?: string[];
}

export async function* streamKiro(
  request: ChatCompletionRequest,
  target: ProviderTarget,
  upstreamModel: string,
  options: KiroStreamOptions = {},
): AsyncIterable<ChatCompletionChunk> {
  let credential = target.credential;
  let refreshed = false;
  /**
   * Refresh ahead of expiry instead of waiting for a 401: an access token lives about an hour and a
   * dashboard that sat idle would otherwise spend the first request failing. Persisting the rotated
   * pair is the refresh callback's job.
   */
  if (credential?.expiresAt && target.refresh) {
    const expiresAt = Date.parse(credential.expiresAt);
    if (Number.isFinite(expiresAt) && expiresAt - Date.now() < 5 * 60_000) {
      const next = await target.refresh(credential).catch(() => undefined);
      if (next) {
        refreshed = true;
        credential = next;
      }
    }
  }
  let built = buildKiroRequest(request, upstreamModel, credential, target.connectionId);
  if (!built) {
    throw new ProviderRequestError('kiro', 400, 'The conversation could not be shaped into a valid Kiro request.');
  }

  const gate = options.integrityGate ?? Boolean(request.tools?.length);
  const envEndpoints = process.env.OMNIHILBRAS_KIRO_ENDPOINTS?.split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const urls = options.endpoints ?? (envEndpoints?.length ? envEndpoints : endpointList(credential));
  const clientVersion = await kiroClientVersion();
  let repaired = false;
  let currentRequest = request;
  let lastStatus = 0;
  let lastBody = '';

  while (true) {
    let response: Response | null = null;
    for (const [index, url] of urls.entries()) {
      let attempt: Response;
      try {
        attempt = await providerFetch(url, {
          method: 'POST',
          headers: kiroRequestHeaders(credential, url, clientVersion),
          body: JSON.stringify(built.payload),
          ...(options.signal ? { signal: options.signal } : {}),
          dispatcher: target.dispatcher,
        });
      } catch (error) {
        if (options.signal?.aborted) throw error;
        lastStatus = 0;
        lastBody = error instanceof Error ? error.message : 'network error';
        if (index + 1 < urls.length) continue;
        throw new ProviderRequestError('kiro', 502, lastBody);
      }

      if (attempt.status === 401 && target.refresh && credential && !refreshed) {
        const next = await target.refresh(credential);
        if (next) {
          refreshed = true;
          credential = next;
          built = buildKiroRequest(currentRequest, upstreamModel, credential, target.connectionId);
          if (!built)
            throw new ProviderRequestError('kiro', 400, 'The conversation could not be rebuilt after refresh.');
          const retry = await providerFetch(url, {
            method: 'POST',
            headers: kiroRequestHeaders(credential, url, clientVersion),
            body: JSON.stringify(built.payload),
            ...(options.signal ? { signal: options.signal } : {}),
          });
          if (retry.ok) {
            response = retry;
            break;
          }
          lastStatus = retry.status;
          lastBody = await readErrorBody(retry);
          if ([401, 403, 404].includes(retry.status) && index + 1 < urls.length) continue;
          throw new ProviderRequestError('kiro', retry.status, lastBody);
        }
      }

      if (attempt.ok) {
        response = attempt;
        break;
      }
      lastStatus = attempt.status;
      lastBody = await readErrorBody(attempt);
      // 400 is terminal: the same malformed body cannot be repaired by another surface.
      if ([401, 403, 404].includes(attempt.status) && index + 1 < urls.length) continue;
      throw new ProviderRequestError('kiro', attempt.status, lastBody);
    }

    if (!response?.body)
      throw new ProviderRequestError('kiro', lastStatus || 502, lastBody || 'Kiro returned no body.');

    const decoder = new EventStreamDecoder();
    const translator = new KiroStreamTranslator({
      model: request.model,
      toolNameMap: built.toolNameMap,
      contextWindow: contextWindowFor(upstreamModel),
    });
    const buffered: ChatCompletionChunk[] = [];
    let bufferedBytes = 0;
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const frame of decoder.push(value)) {
          for (const chunk of translator.push(frame)) {
            if (gate) {
              buffered.push(chunk);
              bufferedBytes += JSON.stringify(chunk).length;
              if (bufferedBytes > BUFFER_LIMIT) {
                throw new KiroStreamError('kiro_integrity_buffer_exceeded', 'Kiro integrity buffer exceeded.');
              }
            } else {
              yield chunk;
            }
          }
        }
      }
      decoder.finish();
      for (const chunk of translator.finish()) {
        if (gate) {
          buffered.push(chunk);
          bufferedBytes += JSON.stringify(chunk).length;
        } else {
          yield chunk;
        }
      }
      if (gate) for (const chunk of buffered) yield chunk;
      return;
    } catch (error) {
      if (error instanceof KiroStreamError && RETRYABLE_SHAPES.has(error.code) && !repaired) {
        repaired = true;
        const shape =
          error.code === 'kiro_ellipsis'
            ? 'ellipsis'
            : error.code === 'kiro_short_final'
              ? 'short_final'
              : 'invalid_tool';
        currentRequest = repairRequest(currentRequest, shape);
        built = buildKiroRequest(currentRequest, upstreamModel, credential, target.connectionId);
        if (!built) mapError(error);
        continue;
      }
      mapError(error);
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
}
