import type { Activity } from 'lucide-react';
import type { ProviderStatus } from '../../components/ProviderCard';
import type { GatewayConnection } from '../../lib/gatewayClient';
import { badgeTone } from '../../ui/primitives';

export function statusMeta(status: ProviderStatus) {
  if (status === 'connected')
    return { label: 'Connected', className: 'border-success/25 bg-success/10 text-success', dot: 'bg-success' };
  if (status === 'attention') return { label: 'Needs attention', className: badgeTone.warn, dot: 'bg-gold' };
  return { label: 'Not connected', className: 'border-line-strong bg-surface-2 text-muted', dot: 'bg-muted' };
}

/**
 * What the badge says before the connection list has been read.
 *
 * "Not connected" is a claim about the credential, and before the read it is a claim about
 * nothing. "Checking…" is the only honest label, and "Couldn't read the gateway" is honest
 * when the read failed — the provider may well be connected.
 */
export function unknownStatusMeta(state: 'loading' | 'failed') {
  if (state === 'failed') {
    return { label: "Couldn't read the gateway", className: badgeTone.warn, dot: 'bg-gold' };
  }
  return { label: 'Checking…', className: 'border-line-strong bg-surface-2 text-muted', dot: 'bg-muted animate-pulse' };
}

/**
 * There is deliberately no `provider/model` qualifier here, and there used to be.
 *
 * `modelReference` returned the bare id for OpenRouter and `${providerId}/${model}` for everything
 * else, so a user on the Mistral page saw `mistral-large` as the model name and
 * `mistral/mistral-large` in the reference line directly beneath it — and the **copy button put the
 * qualified string on the clipboard**:
 *
 * ```ts
 * await navigator.clipboard.writeText(model);
 * ```
 *
 * Pasting that into a `model:` field sends an id Mistral does not know, and the provider rejects it.
 * The gateway routes by the `x-omnihilbras-provider` header and passes `model` to the adapter
 * **verbatim**, so a qualified string is not a friendlier spelling of the id; it is a different,
 * invalid one. The function was right for exactly one provider — OpenRouter's ids already carry their
 * own `vendor/` namespace, which is why it declined to add a second one — and wrong for the other
 * twelve.
 *
 * The provider is already the page this is rendered on, so the prefix carried no information either.
 * One id, one string: what the row names, what the reference line shows, what the toast confirms, and
 * what lands on the clipboard.
 */

export type ModelTestState = 'idle' | 'testing' | 'ok' | 'error';

export function DetailStat({
  label,
  value,
  icon: Icon,
  tone = 'muted',
}: {
  label: string;
  value: string;
  icon: typeof Activity;
  tone?: 'muted' | 'green' | 'gold' | 'blue';
}) {
  const toneClass = { muted: 'text-muted', green: 'text-success', gold: 'text-gold-text', blue: 'text-[info]' }[tone];
  return (
    <div className="rounded-xl border border-line bg-bg-soft/70 p-3.5">
      <Icon className={`h-4 w-4 ${toneClass}`} aria-hidden="true" />
      <p className="muted mt-3 text-[10px] uppercase tracking-[0.1em]">{label}</p>
      <p className="mt-1 truncate font-mono text-sm font-semibold">{value}</p>
    </div>
  );
}

/**
 * When this account's session ends, in the words the operator needs rather than a timestamp.
 *
 * Reported as *"the auth does not save, it lasts about an hour"*: the row said "credential accepted" and
 * nothing else, so an OAuth session that was about to lapse was indistinguishable from one that had just been
 * signed in. `expired` is the state that needs a person — the gateway cannot renew a refresh token the provider
 * has already refused, so "sign in again" is the honest instruction there. Everything else is on a timer.
 */
export function credentialExpiryLabel(
  connection?: GatewayConnection,
): { text: string; tone: 'ok' | 'warn' | 'bad' } | undefined {
  const state = connection?.credentialState;
  if (!state || state === 'none' || state === 'unknown') return undefined;
  const at = connection?.credentialExpiresAt ? Date.parse(connection.credentialExpiresAt) : Number.NaN;
  const minutes = Number.isFinite(at) ? Math.round((at - Date.now()) / 60_000) : undefined;
  if (state === 'expired') return { text: 'session expired · sign in again', tone: 'bad' };
  if (state === 'expiring') {
    return { text: minutes !== undefined && minutes > 0 ? `renews in ${minutes} min` : 'renewing now', tone: 'warn' };
  }
  const span =
    minutes === undefined ? undefined : minutes >= 90 ? `${Math.round(minutes / 60)} h` : `${Math.max(minutes, 1)} min`;
  return { text: span ? `valid for ${span} · renews automatically` : 'renews automatically', tone: 'ok' };
}
