import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

/**
 * A thinking model's reasoning must reach the client through every lane that parses OpenAI chunks.
 *
 * The shared adapter dropped it for every provider that used it — measured against TokenRouter: 25
 * `reasoning_content` deltas direct, none through the gateway, while the usage record counted the reasoning
 * tokens the model had produced. Four dedicated adapters parse chunks themselves, so they have the same trap;
 * this guard makes the helper, not a copied pair of conditions, the thing they must use.
 */
const ROOT = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');

const DEDICATED = [
  'Kernel/SDK/kilocode/adapter/index.ts',
  'Kernel/SDK/codebuddy/adapter/index.ts',
  'Kernel/SDK/kimi-code/adapter/index.ts',
  'Kernel/SDK/opencode-zen/adapter/index.ts',
];

test('the shared adapter reads both spellings of reasoning and carries them on every chunk', () => {
  const shared = read('Kernel/SDK/_shared/src/openai-compatible.ts');
  assert.match(shared, /export function reasoningFrom\(/, 'the shared reasoning extractor is gone');
  assert.match(shared, /typeof source\?\.reasoning_content === 'string'/, 'the DeepSeek/GLM spelling is not read');
  assert.match(shared, /typeof source\?\.reasoning === 'string'/, 'the OpenRouter spelling is not read');
  assert.match(shared, /const reasoning = reasoningFrom\(delta\)/, 'the stream no longer carries reasoning');
  assert.match(shared, /const reasoning = reasoningFrom\(choice\.message\)/, 'the non-streaming answer no longer carries reasoning');
});

test('every adapter that parses OpenAI chunks itself uses the shared extractor', () => {
  for (const path of DEDICATED) {
    const source = read(path);
    assert.match(source, /reasoningFrom/, `${path} does not import the shared reasoning extractor`);
    assert.match(source, /reasoningFrom\(/, `${path} imports the extractor but never applies it`);
    assert.match(source, /\{ reasoning \}/, `${path} does not put the reasoning on a chunk delta`);
  }
});
