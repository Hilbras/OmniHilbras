import { MAX_RESULT_BYTES } from './types.ts';

export function flattenResult(result: unknown): { content: string; isError: boolean } {
  const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  const isError = record.isError === true;
  const parts: string[] = [];
  if (Array.isArray(record.content)) {
    for (const raw of record.content) {
      if (!raw || typeof raw !== 'object') continue;
      const block = raw as Record<string, unknown>;
      if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
      else if (block.type === 'image') {
        const mime = typeof block.mimeType === 'string' ? block.mimeType : 'image';
        parts.push(`[image: ${mime}, not inlined]`);
      } else if (block.type === 'audio') parts.push('[audio, not inlined]');
      else if (block.type === 'resource') {
        const resource =
          block.resource && typeof block.resource === 'object' ? (block.resource as Record<string, unknown>) : {};
        const uri = typeof resource.uri === 'string' ? resource.uri : 'resource';
        if (typeof resource.text === 'string') parts.push(`[resource: ${uri}]\n${resource.text}`);
        else parts.push(`[resource: ${uri}, binary payload not inlined]`);
      } else if (block.type === 'resource_link' && typeof block.uri === 'string')
        parts.push(`[resource link: ${block.uri}]`);
    }
  }
  if (parts.length === 0 && record.structuredContent !== undefined) {
    try {
      parts.push(JSON.stringify(record.structuredContent));
    } catch {
      parts.push(String(record.structuredContent));
    }
  }
  let text = parts.join('\n\n');
  if (Buffer.byteLength(text) > MAX_RESULT_BYTES) {
    text = `${Buffer.from(text)
      .subarray(0, MAX_RESULT_BYTES - 48)
      .toString('utf8')}\n… [truncated by the gateway]`;
  }
  return { content: text || '(the tool returned no content)', isError };
}
