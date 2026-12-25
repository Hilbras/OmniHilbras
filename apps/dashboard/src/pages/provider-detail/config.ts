import type { ModelFilterState } from '@omnihilbras/kernel-api/public';
import type { GatewayResilience } from '../../lib/gatewayClient';
import { webSessionProviderIds } from '../../lib/webSessionProviders';

export function isValidResilience(value: GatewayResilience) {
  const inRange = (input: number, min: number, max: number) => Number.isInteger(input) && input >= min && input <= max;
  return (
    inRange(value.hedgeAfterMs, 0, 30_000) &&
    inRange(value.maxRetries, 0, 5) &&
    inRange(value.timeoutMs, 0, 600_000) &&
    inRange(value.requestsPerMinute, 0, 100_000) &&
    inRange(value.maxConcurrentRequests ?? 0, 0, 1_000)
  );
}

/** Narrows the model list to a test result. */
export const resultFilterOptions: ReadonlyArray<{ value: ModelFilterState['result']; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'untested', label: 'Untested' },
  { value: 'passed', label: 'Passed' },
  { value: 'failed', label: 'Failed' },
];

export const modelSortOptions: ReadonlyArray<{ value: ModelFilterState['sort']; label: string }> = [
  { value: 'name', label: 'Name' },
  { value: 'cheapest', label: 'Cheapest first' },
  { value: 'fastest', label: 'Fastest first' },
  { value: 'slowest', label: 'Slowest first' },
  { value: 'widest', label: 'Widest context' },
];

/** The documented defaults, used when a record arrives without a resilience block. */
export const DEFAULT_RESILIENCE: GatewayResilience = {
  timeoutMs: 0,
  maxRetries: 1,
  requestsPerMinute: 0,
  maxConcurrentRequests: 0,
  hedgeAfterMs: 0,
};

/**
 * OAuth providers the gateway can actually complete a sign-in for today.
 *
 * Every id here is checked against a real start route by `tests/provider-cards.test.js`. The list used
 * to omit `clinepass` because its sign-in *was* Cline's and the gateway served no route for it; it is
 * a separate provider now and has `/v1/oauth/clinepass/start`, so it is listed on its own id. A card
 * may still name a `connectionProviderId` if it genuinely shares another card's account, and the
 * dialog is sent to that owner (see `signInProviderId`) — no card does today.
 */
export const oauthProvidersWithFlow = new Set([
  'cline',
  'clinepass',
  'opencode-console',
  'opencode',
  'opencode-go',
  'kiro',
  'claude-code',
  'codex',
  'kimi-code',
  'kimi-code-global',
  'kilocode',
  'minimax-code',
  'minimax-code-global',
  'qoder',
  'codebuddy-cn',
  'codebuddy-intl',
  'nous',
  'zcode',
]);

/** Providers whose flow is a pasted credential rather than a browser sign-in. */
export const webCookieProviders = new Set(webSessionProviderIds());
