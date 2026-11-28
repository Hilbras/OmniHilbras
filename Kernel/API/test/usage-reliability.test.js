import assert from 'node:assert/strict';
import test from 'node:test';
import { buildUsageBreakdown, summarizeReliability } from '../dist/src/core/usage-breakdown.js';

/**
 * The usage page's reliability reading.
 *
 * Three properties are asserted, and each is a way this could look like a measurement while being nothing
 * of the kind:
 *
 * 1. **A percentile needs a reading.** A record without `latencyMs` contributes no sample, and a window
 *    with no samples reports `measured: 0` with the percentiles *omitted* — never `0 ms`, which would claim
 *    every request was instant.
 * 2. **The window, not the page.** The aggregate is built from every matched record. The Requests table
 *    lists ten rows, and percentiles computed from ten samples would describe those ten while looking like
 *    the window's.
 * 3. **A cancellation is not a failure code.** Only `outcome: 'failure'` contributes to the error table;
 *    a client that stopped is counted as cancelled, which is the rule the health counters already hold.
 */

const now = new Date('2026-10-12T12:00:00.000Z');

function record(over = {}) {
  return {
    at: '2026-10-12T10:00:00.000Z',
    model: 'm',
    providerId: 'p',
    outcome: 'success',
    latencyMs: 100,
    attempts: 1,
    ...over,
  };
}

test('percentiles are nearest-rank over the readings actually taken', () => {
  // Ten readings, 100..1000. Nearest rank: p50 is the 5th (500), p90 the 9th (900), p99 the 10th (1000).
  const records = Array.from({ length: 10 }, (_, index) => record({ latencyMs: (index + 1) * 100 }));
  const reading = summarizeReliability(records).latency;
  assert.equal(reading.measured, 10);
  assert.equal(reading.p50, 500);
  assert.equal(reading.p90, 900);
  assert.equal(reading.p99, 1_000);
  assert.equal(reading.max, 1_000);
});

test('no latency reading is an absence, not a zero', () => {
  const reading = summarizeReliability([record({ latencyMs: undefined })]).latency;
  assert.equal(reading.measured, 0);
  assert.equal('p50' in reading, false, 'a percentile is reported for a window with no reading');
  assert.equal('max' in reading, false);
});

test('a failed request still contributes its duration to the percentiles', () => {
  // A refusal that took 30 s is a real measurement of how long the caller waited; dropping it would make
  // the window look faster than it was.
  const reliability = summarizeReliability([
    record({ latencyMs: 100 }),
    record({ latencyMs: 30_000, outcome: 'failure', errorCode: 'TIMEOUT' }),
  ]);
  assert.equal(reliability.latency.measured, 2);
  assert.equal(reliability.latency.max, 30_000);
});

test('failover is counted from the attempt ledger, and the largest attempt count is kept', () => {
  const reliability = summarizeReliability([
    record({ attempts: 1 }),
    record({ attempts: 2 }),
    record({ attempts: 4 }),
    // An older record without an attempt count is not evidence of a failover.
    record({ attempts: undefined }),
  ]);
  assert.equal(reliability.failoverRequests, 2);
  assert.equal(reliability.maxAttempts, 4);
});

test('failure codes are grouped, sorted, and never include a cancellation', () => {
  const reliability = summarizeReliability([
    record({ outcome: 'failure', errorCode: 'RATE_LIMITED' }),
    record({ outcome: 'failure', errorCode: 'RATE_LIMITED' }),
    record({ outcome: 'failure', errorCode: 'UPSTREAM_ERROR' }),
    record({ outcome: 'failure' }),
    // A client stopping is not a provider fault, so this code must not enter the failure table.
    record({ outcome: 'cancelled', errorCode: 'CLIENT_CLOSED' }),
  ]);
  assert.deepEqual(reliability.errors, [
    { code: 'RATE_LIMITED', count: 2 },
    { code: 'UPSTREAM_ERROR', count: 1 },
  ]);
  assert.equal(reliability.uncodedFailures, 1);
});

test('unfinished streams are counted, because a success that never closed is a different thing', () => {
  const reliability = summarizeReliability([
    record({ incomplete: true }),
    record({ incomplete: true }),
    record(),
  ]);
  assert.equal(reliability.incomplete, 2);
});

test('the breakdown carries the reliability of every matched record, not a page slice', () => {
  const records = Array.from({ length: 40 }, (_, index) => record({
    at: `2026-10-12T${String(10 + (index % 2)).padStart(2, '0')}:00:00.000Z`,
    latencyMs: 1_000 + index,
  }));
  const breakdown = buildUsageBreakdown(records, { period: '7d', now });
  assert.equal(breakdown.reliability.latency.measured, 40, 'the aggregate must describe the window');
  assert.equal(breakdown.reliability.latency.max, 1_039);
});
