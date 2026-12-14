import assert from 'node:assert/strict';
import { test } from 'node:test';
import { latestPublishedRelease, resetReleaseCheck } from '../src/release-check.ts';

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('reads the npm latest version and caches it', async () => {
  resetReleaseCheck();
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return response({ version: '5.2.0' });
  }) as typeof fetch;
  const first = await latestPublishedRelease({ fetchImpl });
  assert.equal(first.version, '5.2.0');
  assert.equal(first.unavailable, undefined);
  // A second check inside the window must not hit the registry again.
  const second = await latestPublishedRelease({
    fetchImpl: (async () => {
      throw new Error('must not be called');
    }) as typeof fetch,
  });
  assert.equal(second.version, '5.2.0');
  assert.equal(calls, 1);
  resetReleaseCheck();
});

test('a failed check is unavailable, not "up to date"', async () => {
  resetReleaseCheck();
  let calls = 0;
  const failing = (async () => {
    calls += 1;
    return response({ error: 'down' }, 503);
  }) as typeof fetch;
  const result = await latestPublishedRelease({ fetchImpl: failing });
  assert.equal(result.unavailable, true);
  assert.match(result.reason ?? '', /503/);
  // Failures are cached briefly too, so a dashboard reload does not hammer the registry.
  const again = await latestPublishedRelease({ fetchImpl: failing });
  assert.equal(again.unavailable, true);
  assert.equal(calls, 1);
  resetReleaseCheck();
});

test('a body without a version is not a release', async () => {
  resetReleaseCheck();
  const result = await latestPublishedRelease({
    fetchImpl: (async () => response({ name: '@hilbras/omnihilbras' })) as typeof fetch,
  });
  assert.equal(result.unavailable, true);
  assert.match(result.reason ?? '', /no version/);
  resetReleaseCheck();
});
