import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

/**
 * The redesigned usage surface, asserted at the seams that used to be wrong.
 *
 * Three things are checked here, and each was a real defect or a real way to make one:
 *
 * 1. **A filter the page sets must reach the route that applies it.** The page has always offered a key
 *    filter, and `getGatewayUsage` never declared `apiKeyId` — so the request went out unfiltered while the
 *    page said "one key". The model drill-down is new and had the same trap waiting.
 * 2. **A latency figure needs a reading.** `formatMs` must return a dash for an absent percentile, never a
 *    `0 ms`, and the cards must read `latency.measured` to say whether anything was measured.
 * 3. **The reading covers the window, not the table.** The percentiles must come from the server aggregate,
 *    because ten listed rows would describe ten samples while sounding like the window.
 */

const ROOT = new URL('..', import.meta.url);
const page = readFileSync(new URL('src/pages/UsagePage.tsx', ROOT), 'utf8');
const client = readFileSync(new URL('src/lib/gatewayClient.ts', ROOT), 'utf8');

test('the key and model filters reach the gateway query', () => {
  assert.match(client, /query\?\.apiKeyId\) params\.set\('apiKeyId', query\.apiKeyId\)/, 'the client drops the key filter the page sets');
  assert.match(client, /query\?\.model\) params\.set\('model', query\.model\)/, 'the client drops the model drill-down');
  assert.match(page, /apiKeyId: keyFilter/, 'the page no longer sends its key filter');
  assert.match(page, /model: modelFilter/, 'the page no longer sends its model filter');
});

test('a model row drills into that model instead of only relabelling the table', () => {
  assert.match(
    page,
    /const drillIntoModel = \(model: string\) => \{[\s\S]{0,220}setModelFilter\(model\)/,
    'the model drill-down does not narrow the queries',
  );
  assert.match(page, /setSection\('requests'\)/, 'the drill-down does not open the rows it is about');
  // The narrowed state must be visible and removable from every section, not only from the table it started in.
  assert.match(page, /Clear the model filter/, 'a drill-down cannot be seen or cleared outside its table');
});

test('the reliability cards read a measurement and show a dash when there is none', () => {
  assert.match(page, /latency\?\.p50/, 'the median card is not wired to the aggregate');
  assert.match(page, /formatMs\(latency\?\.p90\)/, 'the P90 card is not wired to the aggregate');
  assert.match(page, /formatMs\(latency\?\.p99\)/, 'the P99 card is not wired to the aggregate');
  assert.match(page, /formatMs\(latency\?\.max\)/, 'the slowest card is not wired to the aggregate');
  assert.match(page, /if \(value === undefined\) return '—'/, 'an absent percentile would render as a number');
  assert.match(page, /latency\.measured/, 'the page never says how many readings the percentile is over');
});

test('the reliability section says it covers the window rather than the listed rows', () => {
  assert.match(
    page,
    /not the ten rows the\s+Requests section lists/,
    'the percentiles would read as statistics about the visible table',
  );
});

test('failures, retries and unfinished streams are surfaced rather than folded together', () => {
  assert.match(page, /reliability\.errors\.map/, 'the failure codes are not listed');
  assert.match(page, /reliability\.failoverRequests/, 'a failover is not shown');
  assert.match(page, /reliability\.incomplete/, 'an unfinished stream is not shown');
  assert.match(page, /uncodedFailures/, 'a failure with no provider code is not counted');
});

test('the sections are tabs, the surface carries its caveat, and refresh is a gated poll of the same route', () => {
  assert.match(page, /role="tablist"/, 'the section strip lost its tablist role');
  assert.match(page, /aria-selected=\{activeSection === option\.value\}/, 'the active section is not marked for assistive technology');
  assert.match(page, /tail, not a history/, 'the retained-window caveat is gone');
  // Since 4.13.0 the page may poll — but only while the tab is visible, and only by re-reading the same
  // `/v1/usage` answer. It is not a fabricated ticker (the original reason this guard existed) and it is not
  // a stream: a hidden tab stops, and there is no EventSource/WebSocket behind the numbers.
  assert.match(page, /setInterval/, 'the live refresh is gone');
  assert.match(page, /document\.visibilityState === 'visible'/, 'the poll is not gated on visibility');
  assert.doesNotMatch(page, /EventSource|new WebSocket/, 'the usage page became a stream');
});
