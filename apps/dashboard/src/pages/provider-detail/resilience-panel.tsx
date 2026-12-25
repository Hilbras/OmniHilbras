import { ChevronDown, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  GatewayConnection,
  GatewayProviderStrategy,
  GatewayResilience,
  GatewayRoutingState,
} from '../../lib/gatewayClient';
import { DEFAULT_RESILIENCE, isValidResilience } from './config.ts';

export function ResiliencePanel({
  connection,
  routingState,
  onSave,
  strategy,
  onStrategy,
}: {
  connection: GatewayConnection;
  routingState?: GatewayRoutingState;
  onSave: (next: GatewayResilience) => void | Promise<void>;
  strategy: GatewayProviderStrategy;
  onStrategy: (next: GatewayProviderStrategy) => void | Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  // A resilience block is required to render this panel. Reading it unguarded
  // meant one incomplete record threw during render and blanked the whole page,
  // so an absent block falls back to the documented defaults instead.
  const resilience = connection.resilience ?? DEFAULT_RESILIENCE;
  const [draft, setDraft] = useState<GatewayResilience>(resilience);
  const live = routingState?.connections.find((item) => item.providerId === connection.providerId);

  useEffect(() => {
    setDraft(resilience);
  }, [resilience]);

  const summary = [
    resilience.hedgeAfterMs > 0 ? `hedge ${Math.round(resilience.hedgeAfterMs / 100) / 10}s` : undefined,
    resilience.timeoutMs > 0 ? `${Math.round(resilience.timeoutMs / 1000)}s timeout` : undefined,
    `${resilience.maxRetries} ${resilience.maxRetries === 1 ? 'retry' : 'retries'}`,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="mt-5 border-t border-line pt-5">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 text-left"
      >
        <span className="text-xs font-semibold">Reliability</span>
        <span className="flex items-center gap-2">
          {live?.ejected && (
            <span className="rounded-full border border-danger/25 bg-danger/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-wide text-danger">
              ejected
            </span>
          )}
          <span className="muted font-mono text-[10px]">{summary}</span>
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
          )}
        </span>
      </button>

      {open && (
        <div className="mt-4 space-y-3">
          <p className="muted text-[11px] leading-relaxed">
            OmniHilbras retries a failed request here, then falls through to the next connection by priority. Requests
            without a valid key are never retried.
          </p>
          <label className="block">
            <span className="mono-label mb-1.5 block">Connections</span>
            <select
              value={strategy}
              onChange={(event) => {
                void onStrategy(event.target.value as GatewayProviderStrategy);
              }}
              className="input !py-2 !text-xs"
            >
              <option value="priority">Follow priority</option>
              <option value="round-robin">Take turns (round-robin)</option>
              <option value="fastest">Fastest measured account</option>
            </select>
          </label>
          <p className="muted text-[11px] leading-relaxed">
            {strategy === 'round-robin'
              ? 'Accounts at the same priority take turns as the first choice, so no single account carries all the traffic. A lower priority number still leads, and a failed attempt moves on to the next account.'
              : strategy === 'fastest'
                ? 'Accounts at the same priority are tried quickest-measured first. A reading comes from the requests each account has served, so a new account competes once it has answered one; an account with no reading is never treated as fast. Priority is still respected, and the others remain fallbacks.'
                : 'The lowest priority number serves requests and the other accounts are ordered fallbacks. A failed account hands the request to the next one before any output is sent.'}
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="block">
              <span className="mono-label mb-1.5 block">Hedge after (ms)</span>
              <input
                type="number"
                min={0}
                max={30000}
                step={100}
                value={draft.hedgeAfterMs}
                onChange={(event) => setDraft((current) => ({ ...current, hedgeAfterMs: Number(event.target.value) }))}
                className="input !py-2 !text-xs"
              />
            </label>
            <label className="block">
              <span className="mono-label mb-1.5 block">Retries</span>
              <input
                type="number"
                min={0}
                max={5}
                value={draft.maxRetries}
                onChange={(event) => setDraft((current) => ({ ...current, maxRetries: Number(event.target.value) }))}
                className="input !py-2 !text-xs"
              />
            </label>
            <label className="block">
              <span className="mono-label mb-1.5 block">Timeout (ms)</span>
              <input
                type="number"
                min={0}
                max={600000}
                step={1000}
                value={draft.timeoutMs}
                onChange={(event) => setDraft((current) => ({ ...current, timeoutMs: Number(event.target.value) }))}
                className="input !py-2 !text-xs"
              />
            </label>
            <label className="block">
              <span className="mono-label mb-1.5 block">Requests / min</span>
              <input
                type="number"
                min={0}
                max={100000}
                value={draft.requestsPerMinute}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, requestsPerMinute: Number(event.target.value) }))
                }
                className="input !py-2 !text-xs"
              />
            </label>
            <label className="block">
              <span className="mono-label mb-1.5 block">In flight</span>
              <input
                type="number"
                min={0}
                max={1000}
                value={draft.maxConcurrentRequests ?? 0}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, maxConcurrentRequests: Number(event.target.value) }))
                }
                className="input !py-2 !text-xs"
              />
            </label>
          </div>
          <p className="muted text-[11px] leading-relaxed">
            {draft.hedgeAfterMs > 0
              ? `If this connection has not answered in ${draft.hedgeAfterMs} ms, the next eligible connection is raced against it and the first reply wins. The loser is cancelled, so its tokens are usually not billed.`
              : 'Set a hedge delay to race a second connection when this one is slow. With a single connection nothing is sent, so there is no extra cost.'}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void onSave(draft);
              }}
              disabled={!isValidResilience(draft)}
              className="btn-gold ml-1 !px-3 !py-2 !text-xs disabled:opacity-60"
            >
              Save reliability
            </button>
            <button type="button" onClick={() => setDraft(resilience)} className="btn-quiet !px-2 !py-2 !text-xs">
              Reset
            </button>
            {live && (
              <span className="muted ml-auto font-mono text-[10px]">
                {live.failures ? `${live.failures} recent failures` : `${live.successes ?? 0} successes`}
              </span>
            )}
          </div>
          {!isValidResilience(draft) && (
            <p className="text-[11px] text-danger">
              Hedge 0–30000 ms, retries 0–5, timeout 0–600000 ms, requests per minute 0–100000.
            </p>
          )}
          {live?.lastError && (
            <p className="muted truncate font-mono text-[10px]" title={live.lastError}>
              last error: {live.lastError}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
