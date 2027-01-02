import { contextLabel, type ModelFacets, priceLabel } from '@omnihilbras/kernel-api/public';
import { CheckCircle2, CircleAlert, Clock3, Copy, Cpu, LoaderCircle, Trash2, Zap } from 'lucide-react';
import { badgeTone } from '../../ui/primitives';
import type { ModelTestState } from './primitives.tsx';

export const concurrencyOptions = [1, 2, 4, 8, 16];

export function omitKey(record: Record<string, string>, key: string) {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

export function omitNumberKey(record: Record<string, number>, key: string) {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

export function ModelRow({
  model,
  prefix,
  facets,
  providerTools,
  onCopy,
  onTest,
  onRemove,
  testing,
  removing,
  disabled,
  testState,
  testError,
  testLatencyMs,
  testNote,
  cooling,
}: {
  model: string;
  prefix: string;
  facets: ModelFacets;
  /** Provider-level support, used only as a labelled fallback when the model's catalog was silent. */
  providerTools?: boolean;
  onCopy: () => void;
  onTest: () => void;
  onRemove?: () => void;
  removing?: boolean;
  testing: boolean;
  disabled: boolean;
  testState: ModelTestState;
  testError?: string;
  testLatencyMs?: number;
  testNote?: string;
  /** The model is cooling on the gateway (degraded cluster or account cooldown). */
  cooling?: { reason: 'degraded' | 'cooldown'; until: string };
}) {
  const input = priceLabel(facets.prices, 'input');
  const output = priceLabel(facets.prices, 'output');
  const context = contextLabel(facets.contextWindow);
  // Only badges the provider actually stated are shown. A missing price is not "Free",
  // and an unstated modality is not "Text".
  const badges: string[] = [];
  if (cooling) {
    const until = new Date(cooling.until);
    const when = Number.isNaN(until.getTime())
      ? ''
      : ` until ${until.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    badges.push(cooling.reason === 'degraded' ? `Cooling (degraded)${when}` : `Cooling${when}`);
  }
  // A price our list table supplied rather than the catalog is labelled, so an estimate never reads
  // as a provider quote.
  const priceNote = facets.source === 'list-price' ? ' · list' : '';
  if (input) {
    badges.push(`${input === output ? `${input}/M in & out` : `${input}/M in · ${output ?? '?'}/M out`}${priceNote}`);
  } else if (output) {
    badges.push(`${output}/M out${priceNote}`);
  }
  if (context) badges.push(`${context} ctx`);
  // Only provider-stated facts become badges. A missing max-output or tool declaration is not a guess.
  if (facets.maxOutputTokens) badges.push(`${contextLabel(facets.maxOutputTokens)} out`);
  if (facets.supportedParameters.includes('tools')) badges.push('Tools');
  if (facets.reasoning) badges.push('Reasoning');
  if (facets.status) badges.push(facets.status);
  if (facets.acceptsImage) badges.push('Vision');
  else if (facets.inputModalities.length > 0) badges.push('Text');
  return (
    <div
      className="flex flex-col gap-3 rounded-xl border border-line bg-bg-soft/45 p-3.5 transition-colors hover:border-line-strong sm:flex-row sm:items-center sm:justify-between"
      title={facets.description ?? undefined}
    >
      <div className="flex min-w-0 items-center gap-3">
        <span
          className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg border ${testState === 'ok' ? 'border-success/25 bg-success/10 text-success' : testState === 'error' ? badgeTone.bad : 'border-line bg-surface text-muted'}`}
        >
          {testing ? (
            <LoaderCircle className="h-4 w-4 animate-spin text-gold-text" aria-hidden="true" />
          ) : testState === 'ok' ? (
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          ) : testState === 'error' ? (
            <CircleAlert className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Cpu className="h-4 w-4" aria-hidden="true" />
          )}
        </span>
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <p className="truncate text-xs font-semibold" title={`${prefix}/${model}`}>
              {prefix}/{model}
            </p>
            {facets.displayName && facets.displayName !== model && (
              <p className="truncate text-[10px] text-muted">{facets.displayName}</p>
            )}
            {testLatencyMs !== undefined && testState === 'ok' && (
              <span
                title={testNote || undefined}
                className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-success"
              >
                <Clock3 className="h-3 w-3" aria-hidden="true" />
                Ping {testLatencyMs} ms{testNote ? ' · reasoning only' : ''}
              </span>
            )}
            {testState === 'error' && (
              <span title={testError} className="shrink-0 font-mono text-[10px] text-danger">
                Test failed
              </span>
            )}
          </div>
          {/* Catalog facts belong under the id, not beside it: context, both prices, output cap and
              capabilities are a second line the eye can scan down a list of models. */}
          <code className="mt-1 block truncate font-mono text-[10px] text-muted">
            {prefix}/{model}
          </code>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {badges.length > 0 ? (
              badges.map((badge) => (
                <span
                  key={badge}
                  className="shrink-0 rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[9px] text-muted"
                >
                  {badge}
                </span>
              ))
            ) : (
              /*
               * The catalog said nothing about this model. That is not an empty card: the route is
               * still a chat route, its price is simply not published, and the provider's own tool
               * support is a fact (labelled as provider-level, not model-level).
               */
              <>
                <span className="shrink-0 rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[9px] text-muted">
                  Price not published
                </span>
                <span className="shrink-0 rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[9px] text-muted">
                  Text
                </span>
                <span className="shrink-0 rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[9px] text-muted">
                  Streaming
                </span>
                {providerTools && (
                  <span
                    title="The provider accepts function tools; this model's own catalog did not state its capabilities."
                    className="shrink-0 rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[9px] text-muted"
                  >
                    Tools
                  </span>
                )}
              </>
            )}
          </div>
          {testState === 'error' && testError && (
            <p className="mt-1 text-[10px] leading-relaxed text-danger/90">{testError}</p>
          )}
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onCopy}
          aria-label={`Copy ${model} model ID`}
          className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-surface hover:text-gold-text"
        >
          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onTest}
          disabled={disabled || testing}
          aria-label={`Test ${model}`}
          aria-busy={testing}
          className="btn-quiet !px-2 !py-2 text-[11px]"
        >
          {testing ? (
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Zap className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {testing ? 'Testing' : 'Test'}
        </button>
        {/* Only an id this gateway added can be removed: a discovered one is the provider's answer, and the
            next "Update models" would only publish it again. The caller passes `onRemove` for those rows. */}
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            disabled={removing}
            aria-label={`Remove added model ${model}`}
            aria-busy={removing}
            title="Forget this model — it was added by hand, not reported by the provider"
            className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-surface hover:text-danger disabled:opacity-40"
          >
            {removing ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        )}
      </div>
    </div>
  );
}
