import type { GatewayConnection, GatewayRoutingState } from '../../lib/gatewayClient';
import { resolveProviderOption } from '../../lib/providerOptions';
import { badgeTone } from '../../ui/primitives';

export type RoutingTone = 'ok' | 'warn' | 'bad' | 'unknown';
export type TargetStatus = { label: string; tone: RoutingTone };

/**
 * A target named by its **provider**, not by whatever the connection happens to be called.
 *
 * An account's own name is often a note to self — "main", "5k0eqgspm6" — while the provider is the thing a
 * person recognises. So the provider's catalog name is what a target is called here.
 *
 * **A provider with more than one account keeps its account in the label.** Two rows both reading
 * "OpenRouter" would be two selections a person cannot tell apart, and the store needs a *connection*: the
 * disambiguation is not decoration, it is the only thing that makes an otherwise identical pair pickable. A
 * provider whose id has no catalog card falls back to the id itself, which is at least the provider.
 */
export function providerLabel(connection: GatewayConnection, connections: GatewayConnection[]): string {
  const option = resolveProviderOption(connection.providerId);
  const name = option.name && option.id === connection.providerId ? option.name : connection.providerId;
  const accounts = connections.filter((entry) => entry.providerId === connection.providerId);
  if (accounts.length <= 1) return name;
  return `${name} — ${connection.name}${connection.email ? ` · ${connection.email}` : ''}`;
}

/**
 * How one target looks right now, from the gateway's own routing state.
 *
 * Every branch names a real condition the router acts on (`routing.ts`): a disabled account, a missing
 * credential, a rate-limit wait, an ejection after consecutive failures. "never measured" is its own answer,
 * because the ledger records latency only after a success — absent and zero are different facts.
 */
export function statusFor(connectionId: string, routing?: GatewayRoutingState): TargetStatus {
  const entry = routing?.connections.find((candidate) => candidate.connectionId === connectionId);
  if (!entry) return { label: 'no reading', tone: 'unknown' };
  if (!entry.enabled) return { label: 'disabled', tone: 'bad' };
  if (!entry.hasCredential) return { label: 'no credential', tone: 'bad' };
  if (entry.rateLimitWaitMs !== undefined && entry.rateLimitWaitMs > 0)
    return { label: `rate-limited ${Math.ceil(entry.rateLimitWaitMs / 1000)}s`, tone: 'warn' };
  if (entry.ejected) return { label: 'ejected', tone: 'bad' };
  if (entry.failures && entry.failures > 0)
    return { label: `${entry.failures} failure${entry.failures === 1 ? '' : 's'}`, tone: 'warn' };
  if (entry.latency) return { label: `${Math.round(entry.latency.latencyMs)} ms`, tone: 'ok' };
  return { label: 'never measured', tone: 'unknown' };
}

export function toneClass(tone: RoutingTone) {
  return tone === 'ok'
    ? 'border-success/25 bg-success/10 text-success'
    : tone === 'warn'
      ? badgeTone.warn
      : tone === 'bad'
        ? 'border-danger/30 bg-danger/10 text-danger'
        : 'border-line bg-bg text-muted';
}
