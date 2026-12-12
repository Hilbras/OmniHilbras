import { BarChart3, Coins, Cpu, Database } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { TokenSaverConfig } from '../components/TokenSaverConfig';
import {
  analyzeGatewayTokenSaver,
  type GatewayTokenSaverStats,
  getGatewayTokenSaverStats,
  retrieveGatewayTokenSaver,
  type TokenSaverAnalysis,
} from '../lib/gatewayClient';
import { useGatewayReload } from '../lib/useGatewayStatus';
import { Skeleton, TableSkeleton } from '../ui/Skeleton';

const PERIODS = [
  ['today', 'Today'],
  ['7d', '7 days'],
  ['30d', '30 days'],
  ['all', 'All'],
] as const;

function formatTokens(value: number) {
  return value >= 1_000_000
    ? `${(value / 1_000_000).toFixed(1)}M`
    : value >= 1_000
      ? `${(value / 1_000).toFixed(1)}k`
      : String(value);
}

function formatBytes(value: number) {
  return value >= 1024 * 1024
    ? `${(value / 1024 / 1024).toFixed(1)} MB`
    : value >= 1024
      ? `${(value / 1024).toFixed(1)} KB`
      : `${value} B`;
}

export function TokenSaverContent() {
  const [period, setPeriod] = useState('7d');
  const [stats, setStats] = useState<GatewayTokenSaverStats | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [analysisText, setAnalysisText] = useState('');
  const [analysis, setAnalysis] = useState<TokenSaverAnalysis | undefined>();
  const [analyzing, setAnalyzing] = useState(false);
  const [retrievalId, setRetrievalId] = useState('');
  const [retrievalContent, setRetrievalContent] = useState<string | undefined>();
  const [retrievalError, setRetrievalError] = useState<string | undefined>();
  const [retrieving, setRetrieving] = useState(false);

  const load = useCallback(
    (signal?: AbortSignal) => {
      setLoading(true);
      getGatewayTokenSaverStats(period, signal)
        .then((next) => {
          setStats(next);
          setError(undefined);
        })
        .catch((cause: unknown) => {
          if (cause instanceof DOMException && cause.name === 'AbortError') return;
          setError(cause instanceof Error ? cause.message : 'The gateway did not answer.');
        })
        .finally(() => setLoading(false));
    },
    [period],
  );

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);
  useGatewayReload(load);

  const runAnalysis = async () => {
    if (!analysisText.trim() || analyzing) return;
    setAnalyzing(true);
    setError(undefined);
    try {
      setAnalysis(await analyzeGatewayTokenSaver({ text: analysisText }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The analysis failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  const runRetrieval = async () => {
    const id = retrievalId.trim();
    if (!/^[a-f0-9]{12}$/.test(id) || retrieving) return;
    setRetrieving(true);
    setRetrievalError(undefined);
    setRetrievalContent(undefined);
    try {
      const result = await retrieveGatewayTokenSaver(id);
      setRetrievalContent(result.content);
    } catch (cause) {
      setRetrievalError(cause instanceof Error ? cause.message : 'That entry could not be retrieved.');
    } finally {
      setRetrieving(false);
    }
  };

  // A response can omit a section without being a failed request: an older gateway, a partial read, or an
  // endpoint that has not gathered that table yet. The page must say "no data", not blank the shell — the same
  // class of crash that blanked the usage page when `summary.totals` was missing (3.66.2).
  const cache = stats?.cache;
  const savers = Array.isArray(stats?.savers) ? stats.savers : [];
  const byProvider = Array.isArray(stats?.byProvider) ? stats.byProvider : [];
  /**
   * A missing field is `—`, not zero.
   *
   * `?? 0` turned a partial response into a measured-looking "0 tokens saved" and "0 / 0 requests",
   * which is a claim the gateway did not make. Zero is a real value and still renders as zero; only
   * `undefined` — no data for that field — renders as absent.
   */
  const metric = (value: number | undefined, format: (value: number) => string = String) =>
    value === undefined ? '—' : format(value);

  return (
    <div id="token-saver" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="muted text-xs leading-relaxed">
          What the context saver changed, from the gateway's own request records. Tokens are estimates; the saver's
          estimator is bytes/4, not a provider tokenizer.
        </p>
        <div className="flex items-center gap-1">
          {PERIODS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setPeriod(value)}
              className={`rounded-md border px-2 py-1 text-[10px] ${period === value ? 'border-gold/40 bg-gold-soft text-gold-text' : 'border-line text-muted hover:text-text'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <TokenSaverConfig />

      {error && (
        <p role="alert" className="rounded-xl border border-danger/25 bg-danger/10 px-3 py-2 text-xs text-danger">
          {error}
        </p>
      )}

      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Savings">
        <div className="card p-4">
          <p className="muted text-[10px] uppercase tracking-wide">Estimated saved</p>
          <p className="mt-1 font-mono text-xl">
            {loading ? <Skeleton className="h-6 w-20" /> : metric(stats?.totalTokensSaved, formatTokens)}
          </p>
          <p className="muted mt-1 text-[10px]">tokens</p>
        </div>
        <div className="card p-4">
          <p className="muted text-[10px] uppercase tracking-wide">Bytes avoided</p>
          <p className="mt-1 font-mono text-xl">
            {loading ? <Skeleton className="h-6 w-20" /> : metric(stats?.totalBytesSaved, formatBytes)}
          </p>
          <p className="muted mt-1 text-[10px]">prompt payload</p>
        </div>
        <div className="card p-4">
          <p className="muted text-[10px] uppercase tracking-wide">Requests compressed</p>
          <p className="mt-1 font-mono text-xl">
            {loading ? (
              <Skeleton className="h-6 w-24" />
            ) : stats?.requests === undefined ? (
              '—'
            ) : (
              `${metric(stats.requestsWithSavings)} / ${stats.requests}`
            )}
          </p>
          <p className="muted mt-1 text-[10px]">with savings / all requests</p>
        </div>
        <div className="card p-4">
          <p className="muted text-[10px] uppercase tracking-wide">Provider cache</p>
          <p className="mt-1 font-mono text-xl">
            {loading ? (
              <Skeleton className="h-6 w-24" />
            ) : cache === undefined ? (
              '—'
            ) : (
              `${metric(cache.read, formatTokens)} / ${metric(cache.write, formatTokens)}`
            )}
          </p>
          <p className="muted mt-1 text-[10px]">read / write tokens</p>
        </div>
      </section>

      <section className="card p-4" aria-label="Token saver analysis">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">Analyse a conversation</h2>
            <p className="muted mt-1 text-[11px]">
              Runs the configured savers in memory. The text is not stored and no provider request is made.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void runAnalysis()}
            disabled={analyzing || !analysisText.trim()}
            className="btn-gold !px-3 !py-2 !text-xs disabled:opacity-40"
          >
            {analyzing ? 'Analysing…' : 'Analyse'}
          </button>
        </div>
        <textarea
          value={analysisText}
          onChange={(event) => setAnalysisText(event.target.value)}
          rows={4}
          placeholder="Paste a conversation, a tool output, or a long prompt to see what the savers would do."
          aria-label="Conversation to analyse"
          className="input mt-3 w-full !text-xs"
        />
        {analysis && (
          <div className="mt-3 space-y-2 text-[11px]">
            <p className="font-mono">
              {formatBytes(analysis.beforeBytes)} → {formatBytes(analysis.afterBytes)} · ~
              {formatTokens(analysis.tokensSaved)} tokens saved
            </p>
            {analysis.savers.length === 0 ? (
              <p className="muted">No saver changed this input.</p>
            ) : (
              <ul className="divide-y divide-line">
                {analysis.savers.map((saver) => (
                  <li key={saver.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 font-mono">
                    <span>
                      {saver.id}{' '}
                      <span className="muted">
                        · {saver.kind} · {saver.state}
                      </span>
                    </span>
                    <span className="muted">
                      {formatBytes(saver.bytesBefore)} → {formatBytes(saver.bytesAfter)}
                      {saver.detail ? ` · ${saver.detail}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <section className="card p-4" aria-label="Retrieve compressed content">
        <h2 className="text-sm font-semibold">Retrieve an original</h2>
        <p className="muted mt-1 text-[11px] leading-relaxed">
          A lossy rewrite leaves a <code className="font-mono text-[10px]">&lt;&lt;token-saver:id ...&gt;&gt;</code>{' '}
          marker. Paste the id to read the bytes it replaced. This is unredacted prompt content; entries are kept in
          memory and are lost when the gateway restarts.
        </p>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="min-w-[12rem] flex-1 text-[10px] text-muted">
            Retrieval id
            <input
              value={retrievalId}
              onChange={(event) => setRetrievalId(event.target.value)}
              placeholder="12 lowercase hex characters"
              className="input mt-1 !h-9 font-mono !text-[11px]"
            />
          </label>
          <button
            type="button"
            onClick={() => void runRetrieval()}
            disabled={retrieving || !/^[a-f0-9]{12}$/.test(retrievalId.trim())}
            className="btn-ghost !px-3 !py-2 !text-xs disabled:opacity-40"
          >
            {retrieving ? 'Retrieving…' : 'Retrieve'}
          </button>
        </div>
        {retrievalError && (
          <p role="alert" className="mt-2 text-[11px] text-danger">
            {retrievalError}
          </p>
        )}
        {retrievalContent !== undefined && (
          <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-surface-2 p-3 font-mono text-[11px]">
            {retrievalContent}
          </pre>
        )}
      </section>

      <section className="card overflow-hidden" aria-label="Savings by saver">
        <div className="flex items-center gap-2 border-b border-line p-4">
          <BarChart3 className="h-4 w-4 text-muted" aria-hidden="true" />
          <h2 className="text-sm font-semibold">By saver</h2>
        </div>
        {loading ? (
          <TableSkeleton rows={4} />
        ) : savers.length === 0 ? (
          <p className="muted px-4 py-8 text-center text-xs">
            No compression telemetry in this period. Enable a saver and send a request with tool output.
          </p>
        ) : (
          <table className="w-full text-left text-[11px]">
            <thead className="muted border-b border-line text-[10px] uppercase tracking-wide">
              <tr>
                <th className="px-4 py-2">Saver</th>
                <th className="px-4 py-2">Saved / requests</th>
                <th className="px-4 py-2">Ran / skipped</th>
                <th className="px-4 py-2">Bytes before → after</th>
                <th className="px-4 py-2">Saved</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line font-mono">
              {savers.map((saver) => (
                <tr key={saver.id}>
                  <td className="px-4 py-2 align-top">
                    <span>
                      {saver.id} <span className="muted">· {saver.kind}</span>
                    </span>
                    {saver.details && Object.keys(saver.details).length > 0 && (
                      <ul className="mt-1 space-y-0.5 text-[10px] text-muted">
                        {Object.entries(saver.details)
                          .sort((left, right) => right[1] - left[1])
                          .slice(0, 3)
                          .map(([reason, count]) => (
                            <li key={reason}>
                              {count} × {reason}
                            </li>
                          ))}
                      </ul>
                    )}
                  </td>
                  <td className="px-4 py-2 align-top">
                    {saver.requestsWithSavings} / {saver.requests}
                  </td>
                  <td className="px-4 py-2 align-top">
                    {saver.ran ?? saver.requests} / {saver.skipped ?? 0}
                  </td>
                  <td className="px-4 py-2 align-top">
                    {saver.bytesBefore === undefined
                      ? '—'
                      : `${formatBytes(saver.bytesBefore)} → ${formatBytes(saver.bytesAfter ?? 0)}`}
                  </td>
                  <td className="px-4 py-2 align-top">
                    {formatTokens(saver.tokensSaved)} <span className="muted">({formatBytes(saver.bytesSaved)})</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card overflow-hidden" aria-label="Savings by provider">
        <div className="flex items-center gap-2 border-b border-line p-4">
          <Database className="h-4 w-4 text-muted" aria-hidden="true" />
          <h2 className="text-sm font-semibold">By provider</h2>
        </div>
        {byProvider.length === 0 ? (
          <p className="muted px-4 py-8 text-center text-xs">No per-provider savings in this period.</p>
        ) : (
          <ul className="divide-y divide-line text-[11px]">
            {byProvider.map((provider) => (
              <li key={provider.providerId} className="grid grid-cols-3 gap-3 px-4 py-2 font-mono">
                <span>{provider.providerId}</span>
                <span>{formatTokens(provider.tokensSaved)} tokens</span>
                <span className="muted">{formatBytes(provider.bytesSaved)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="muted flex items-center gap-1.5 text-[10px]">
        <Cpu className="h-3 w-3" aria-hidden="true" />
        Retrieval originals are in a bounded in-memory store; they are lost when the gateway restarts.
      </p>
      <p className="muted flex items-center gap-1.5 text-[10px]">
        <Coins className="h-3 w-3" aria-hidden="true" />
        Cost avoided is not claimed here: saved tokens are estimated, and pricing varies by provider.
      </p>
    </div>
  );
}
