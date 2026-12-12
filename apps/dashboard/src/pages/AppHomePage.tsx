import { CircleAlert, CircleCheck, Copy, FileWarning, Play, RotateCcw, Server, Square, Terminal } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { copyText } from '../lib/copyText';
import { type DesktopServerLog, type DesktopServerSnapshot, desktopBridge } from '../lib/electronBridge';
import {
  type GatewayLogEvent,
  type GatewaySystemStats,
  getGatewaySystemStats,
  listGatewayConnections,
  openGatewayLogStream,
} from '../lib/gatewayClient';
import { badgeTone } from '../ui/primitives';

const MAX_PROCESS_LINES = 200;
const MAX_EVENTS = 100;

function timeOf(value: string | undefined) {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '—' : parsed.toLocaleTimeString();
}

const STATE_TONE: Record<DesktopServerSnapshot['state'], string> = {
  running: 'border-success/25 bg-success/10 text-success',
  starting: badgeTone.warn,
  stopping: badgeTone.warn,
  stopped: 'border-line bg-bg-soft text-muted',
  failed: badgeTone.bad,
};

function formatBytes(value: number | undefined) {
  if (value === undefined || !Number.isFinite(value)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size >= 10 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

/** One measured host resource, with its bar and the detail that makes the number checkable. */
function ResourceMeter({ label, percent, detail }: { label: string; percent: number | undefined; detail: string }) {
  const value = percent !== undefined && Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : undefined;
  const tone = value === undefined ? 'bg-line' : value >= 90 ? 'bg-danger' : value >= 75 ? 'bg-gold' : 'bg-success';
  return (
    <div className="rounded-lg border border-line bg-bg-soft/50 p-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="muted text-[10px] uppercase tracking-wide">{label}</span>
        <span className="font-mono text-sm">{value === undefined ? '—' : `${value.toFixed(1)}%`}</span>
      </div>
      <div
        className="mt-2 h-2 overflow-hidden rounded-full bg-bg-soft"
        role="progressbar"
        aria-label={`${label} usage`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value === undefined ? 0 : Math.round(value)}
        aria-valuetext={value === undefined ? 'unavailable' : `${value.toFixed(1)} percent`}
      >
        <div
          className={`h-full rounded-full ${tone} transition-[width] duration-500`}
          style={{ width: `${value ?? 0}%` }}
        />
      </div>
      <p className="muted mt-2 text-[11px]">{detail}</p>
    </div>
  );
}

/**
 * The desktop main page: the gateway's lifecycle and the two logs that explain it.
 *
 * Process output is what a failed start says; the request feed is what the gateway served. They were
 * two separate pages in the browser dashboard, and the one fact a desktop app must show — "is the
 * server up, and why not" — was on neither.
 */
export function AppHomeContent() {
  const bridge = desktopBridge();
  const [snapshot, setSnapshot] = useState<DesktopServerSnapshot | undefined>();
  const [systemStats, setSystemStats] = useState<GatewaySystemStats | undefined>();
  // A gateway that answered with a partial sample is not the same as one that answered with a full one. Optional
  // chaining on `systemStats` alone still dereferenced `.cpu.percent` and took the shell down — the same class of
  // crash the usage page had when `summary.totals` was missing. Normalise the shape before reading it.
  const cpu = systemStats?.cpu;
  const memory = systemStats?.memory;
  const [systemError, setSystemError] = useState<string | undefined>();
  const [processLogs, setProcessLogs] = useState<DesktopServerLog[]>([]);
  const [events, setEvents] = useState<GatewayLogEvent[]>([]);
  const [streamConnected, setStreamConnected] = useState(false);
  const [busy, setBusy] = useState<'start' | 'stop' | 'restart' | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [copied, setCopied] = useState(false);
  const [connections, setConnections] = useState<number | undefined>(undefined);
  const [diagnostics, setDiagnostics] = useState<string | undefined>();
  const [feedFilter, setFeedFilter] = useState<'all' | 'success' | 'failure'>('all');
  const [feedPaused, setFeedPaused] = useState(false);
  const navigate = useNavigate();
  const terminalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    void bridge.server.getState().then((state) => {
      if (!active) return;
      setSnapshot(state);
      setProcessLogs(state.logs.slice(-MAX_PROCESS_LINES));
    });
    const offState = bridge.server.onState((state) => {
      setSnapshot(state);
      setProcessLogs(state.logs.slice(-MAX_PROCESS_LINES));
    });
    const offLog = bridge.server.onLog((entry) => {
      setProcessLogs((current) => [...current, entry].slice(-MAX_PROCESS_LINES));
    });
    return () => {
      active = false;
      offState();
      offLog();
    };
  }, [bridge]);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const next = await getGatewaySystemStats();
        if (!active) return;
        setSystemStats(next);
        setSystemError(undefined);
      } catch (cause) {
        if (active) setSystemError(cause instanceof Error ? cause.message : 'Host statistics are unavailable.');
      } finally {
        if (active) timer = window.setTimeout(() => void poll(), 2_000);
      }
    };
    void poll();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const close = openGatewayLogStream((event) => {
      if (feedPaused) return;
      setEvents((current) => [event, ...current].slice(0, MAX_EVENTS));
    }, setStreamConnected);
    return close;
  }, [feedPaused]);

  useEffect(() => {
    const node = terminalRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [processLogs]);

  useEffect(() => {
    if (!bridge || snapshot?.state !== 'running') return;
    let active = true;
    listGatewayConnections()
      .then((list) => {
        if (active) setConnections(list.length);
      })
      .catch(() => {
        if (active) setConnections(undefined);
      });
    return () => {
      active = false;
    };
  }, [bridge, snapshot?.state]);

  const exportDiagnostics = useCallback(async () => {
    if (!bridge) return;
    try {
      const result = await bridge.diagnostics.export();
      setDiagnostics(result.path);
    } catch (cause) {
      setDiagnostics(cause instanceof Error ? cause.message : 'Diagnostics could not be exported.');
    }
  }, [bridge]);

  const run = useCallback(
    async (action: 'start' | 'stop' | 'restart') => {
      if (!bridge) return;
      setBusy(action);
      setError(undefined);
      try {
        const next = await bridge.server[action]();
        setSnapshot(next);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'The server action failed.');
      } finally {
        setBusy(undefined);
      }
    },
    [bridge],
  );

  const copyLogs = useCallback(() => {
    const text = processLogs.map((entry) => `[${entry.stream}] ${entry.line}`).join('\n');
    void copyText(text).then((ok) => {
      setCopied(ok);
      if (ok) window.setTimeout(() => setCopied(false), 1_500);
    });
  }, [processLogs]);

  const state = snapshot?.state ?? 'stopped';
  const canStart = bridge && (state === 'stopped' || state === 'failed');
  const canStop = bridge && (state === 'running' || state === 'starting');
  const requestCounts = useMemo(() => {
    const counts = { success: 0, failure: 0, cancelled: 0 };
    for (const event of events) if (event.outcome) counts[event.outcome] += 1;
    return counts;
  }, [events]);
  const visibleEvents = useMemo(
    () => (feedFilter === 'all' ? events : events.filter((event) => event.outcome === feedFilter)),
    [events, feedFilter],
  );

  return (
    <>
      <div id="app-home" className="space-y-5">
        <section className="card p-5">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 place-items-center rounded-xl border border-gold/25 bg-gold-soft text-gold-text">
                <Server className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold">Local gateway</h2>
                  <span
                    className={`rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase ${STATE_TONE[state]}`}
                  >
                    {state}
                  </span>
                </div>
                <p className="muted mt-1 text-xs">
                  {snapshot ? `127.0.0.1:${snapshot.port}` : 'Managed by pnpm dev:gateway in the browser dashboard'}
                  {snapshot?.pid ? ` · pid ${snapshot.pid}` : ''}
                  {snapshot?.restarts ? ` · ${snapshot.restarts} restart${snapshot.restarts === 1 ? '' : 's'}` : ''}
                  {snapshot?.startedAt ? ` · up since ${timeOf(snapshot.startedAt)}` : ''}
                </p>
                {snapshot?.lastError && (
                  <p className="mt-2 flex items-start gap-1.5 text-[11px] text-danger">
                    <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    {snapshot.lastError}
                  </p>
                )}
                {!bridge && (
                  <p className="mt-2 text-[11px] leading-relaxed text-muted">
                    This page controls the server inside the desktop app. In a browser, start it with{' '}
                    <code className="font-mono">pnpm dev:gateway</code>.
                  </p>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void run('start')}
                disabled={!canStart || Boolean(busy)}
                className="btn-gold !px-3 !py-2 !text-xs disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                {busy === 'start' ? 'Starting' : 'Start'}
              </button>
              <button
                type="button"
                onClick={() => void run('stop')}
                disabled={!canStop || Boolean(busy)}
                className="btn-ghost !px-3 !py-2 !text-xs disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                {busy === 'stop' ? 'Stopping' : 'Stop'}
              </button>
              <button
                type="button"
                onClick={() => void run('restart')}
                disabled={!bridge || Boolean(busy)}
                className="btn-ghost !px-3 !py-2 !text-xs disabled:cursor-not-allowed disabled:opacity-40"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                {busy === 'restart' ? 'Restarting' : 'Restart'}
              </button>
              <button
                type="button"
                onClick={() => void exportDiagnostics()}
                disabled={!bridge}
                className="btn-ghost !px-3 !py-2 !text-xs disabled:cursor-not-allowed disabled:opacity-40"
              >
                <FileWarning className="h-3.5 w-3.5" aria-hidden="true" />
                Diagnostics
              </button>
            </div>
          </div>
          {error && (
            <p
              role="alert"
              className="mt-3 rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-[11px] text-danger"
            >
              {error}
            </p>
          )}
          {diagnostics && (
            <p className="mt-3 rounded-lg border border-line bg-bg-soft/60 px-3 py-2 font-mono text-[10px] text-muted">
              diagnostics: {diagnostics}
            </p>
          )}
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-line bg-bg-soft/50 p-3">
              <p className="muted text-[10px] uppercase tracking-wide">Served</p>
              <p className="mt-1 font-mono text-lg">{requestCounts.success}</p>
            </div>
            <div className="rounded-lg border border-line bg-bg-soft/50 p-3">
              <p className="muted text-[10px] uppercase tracking-wide">Failed</p>
              <p className="mt-1 font-mono text-lg text-danger">{requestCounts.failure}</p>
            </div>
            <div className="rounded-lg border border-line bg-bg-soft/50 p-3">
              <p className="muted text-[10px] uppercase tracking-wide">Cancelled</p>
              <p className="mt-1 font-mono text-lg">{requestCounts.cancelled}</p>
            </div>
            <div className="rounded-lg border border-line bg-bg-soft/50 p-3">
              <p className="muted text-[10px] uppercase tracking-wide">Feed</p>
              <p
                className={`mt-1 flex items-center gap-1.5 text-xs font-semibold ${streamConnected ? 'text-success' : 'text-muted'}`}
              >
                {streamConnected ? (
                  <CircleCheck className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {streamConnected ? 'live' : 'unavailable'}
              </p>
            </div>
          </div>
        </section>

        <section className="card p-5" aria-labelledby="host-resources-title">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 id="host-resources-title" className="text-sm font-semibold">
                Host resources
              </h2>
              <p className="muted mt-1 text-xs">
                CPU and memory of the machine running the gateway
                {systemStats ? ` · sampled ${timeOf(systemStats.sampledAt)}` : ''}.
              </p>
            </div>
            <span
              className={`rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase ${systemError ? badgeTone.bad : systemStats ? 'border-success/25 bg-success/10 text-success' : 'border-line bg-bg-soft text-muted'}`}
            >
              {systemError ? 'stale' : systemStats ? 'live' : 'waiting'}
            </span>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <ResourceMeter
              label="CPU"
              percent={cpu?.percent}
              detail={
                cpu
                  ? `${cpu.cores ?? '—'} cores · load ${(Array.isArray(cpu.loadAverage) ? cpu.loadAverage : []).map((value) => Number(value).toFixed(2)).join(' / ') || '—'}`
                  : 'Waiting for the gateway to answer.'
              }
            />
            <ResourceMeter
              label="Memory"
              percent={memory?.percent}
              detail={
                memory && Number.isFinite(memory.usedBytes) && Number.isFinite(memory.totalBytes)
                  ? `${formatBytes(memory.usedBytes)} of ${formatBytes(memory.totalBytes)} used`
                  : 'Waiting for the gateway to answer.'
              }
            />
          </div>
          {systemError && <p className="mt-3 text-[11px] text-danger">{systemError}</p>}
        </section>

        {connections === 0 && (
          <section className="card border-gold/30 p-5" aria-label="First run">
            <h2 className="text-sm font-semibold">No provider connections yet</h2>
            <p className="muted mt-1 text-xs leading-relaxed">
              The gateway is running. Add a provider to route your first request. The gateway URL is
              <code className="mx-1 font-mono">http://127.0.0.1:{snapshot?.port ?? 20138}/v1</code>.
            </p>
            <Link to="/providers" className="btn-gold mt-3 inline-flex !px-3 !py-2 !text-xs">
              Add your first provider
            </Link>
          </section>
        )}

        <section className="card overflow-hidden" aria-labelledby="process-log-title">
          <div className="flex items-center justify-between gap-3 border-b border-line p-4">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-muted" aria-hidden="true" />
              <h2 id="process-log-title" className="text-sm font-semibold">
                Server output
              </h2>
            </div>
            <button
              type="button"
              onClick={copyLogs}
              disabled={processLogs.length === 0}
              className="btn-ghost !px-2.5 !py-1.5 !text-[11px] disabled:opacity-40"
            >
              <Copy className="h-3 w-3" aria-hidden="true" />
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <div
            ref={terminalRef}
            className="max-h-[320px] overflow-y-auto bg-[#0a0908] p-4 font-mono text-[11px] leading-relaxed text-[#d8d2c4]"
          >
            {processLogs.length === 0 ? (
              <p className="text-[#888]">No output yet. Start the gateway to see its log here.</p>
            ) : (
              processLogs.map((entry, index) => (
                <p key={`${entry.at}-${index}`} className={entry.stream === 'stderr' ? 'text-[#e8a3a3]' : undefined}>
                  <span className="text-[#666]">{timeOf(entry.at)} </span>
                  <span className="text-[#8f8a7e]">[{entry.stream}] </span>
                  {entry.line}
                </p>
              ))
            )}
          </div>
        </section>

        <section className="card overflow-hidden" aria-label="Live requests">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-4">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold">Live requests</h2>
              <span className="muted font-mono text-[10px]">{streamConnected ? 'streaming' : 'no stream'}</span>
            </div>
            <div className="flex items-center gap-1">
              {(['all', 'success', 'failure'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setFeedFilter(value)}
                  className={`rounded-md border px-2 py-1 text-[10px] capitalize ${feedFilter === value ? 'border-gold/40 bg-gold-soft text-gold-text' : 'border-line text-muted hover:text-text'}`}
                >
                  {value === 'all' ? `All (${events.length})` : value}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setFeedPaused((value) => !value)}
                className={`ml-1 rounded-md border px-2 py-1 text-[10px] ${feedPaused ? 'border-gold/40 bg-gold-soft text-gold-text' : 'border-line text-muted hover:text-text'}`}
              >
                {feedPaused ? 'Resume' : 'Pause'}
              </button>
            </div>
          </div>
          {visibleEvents.length === 0 ? (
            <p className="muted px-4 py-8 text-center text-xs">
              {events.length === 0
                ? 'Finished requests appear here as the gateway records them.'
                : `No ${feedFilter} requests in this feed.`}
            </p>
          ) : (
            <ul className="divide-y divide-line font-mono text-[11px]">
              {visibleEvents.map((event, index) => (
                <li key={`${event.requestId ?? event.at ?? index}-${index}`}>
                  <button
                    type="button"
                    onClick={() => navigate('/logs')}
                    className="grid w-full grid-cols-[auto_1fr_auto] items-center gap-3 px-4 py-2 text-left hover:bg-bg-soft/60"
                  >
                    <span className="muted">{timeOf(event.at)}</span>
                    <span className="truncate">
                      {event.model ?? '—'} · {event.providerId ?? 'no provider'} · {event.attempts ?? '?'}{' '}
                      {(event.attempts ?? 0) === 1 ? 'attempt' : 'attempts'}
                      {event.errorCode ? ` · ${event.errorCode}` : ''}
                    </span>
                    <span
                      className={
                        event.outcome === 'success' ? 'text-ok' : event.outcome === 'failure' ? 'text-danger' : 'muted'
                      }
                    >
                      {event.outcome ?? '—'} · {event.latencyMs ?? '?'} ms
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
