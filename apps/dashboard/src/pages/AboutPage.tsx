import { Activity, BookOpen, Clock, Code2, Database, KeyRound, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { desktopBridge, type OmniBridge } from '../lib/electronBridge';
import { useGatewayStatus } from '../lib/useGatewayStatus';
import { badgeBase, badgeTone } from '../ui/primitives';

type AppInfo = Awaited<ReturnType<NonNullable<OmniBridge>['appInfo']>>;

function formatUptime(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

export function AboutContent() {
  const bridge = desktopBridge();
  const [info, setInfo] = useState<AppInfo | undefined>();
  const { buildVersion, reachable, uptimeMs } = useGatewayStatus();

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    void bridge.appInfo().then((next) => {
      if (active) setInfo(next);
    });
    return () => {
      active = false;
    };
  }, [bridge]);

  const platform = info ? `${info.platform} · ${info.arch}` : navigator.platform;
  const mode = info ? (info.packaged ? 'installed' : 'development') : 'browser';
  const uptime = uptimeMs === undefined ? undefined : formatUptime(uptimeMs);
  const cells = [
    { label: 'App', value: info?.version ?? 'web' },
    { label: 'Gateway', value: buildVersion ?? 'unknown' },
    { label: 'Platform', value: platform },
    { label: 'Mode', value: mode },
  ];

  return (
    <div id="about" className="space-y-5">
      <section className="card overflow-hidden p-0">
        <div
          className="relative overflow-hidden p-6"
          style={{ background: 'radial-gradient(900px 260px at 12% -60%, var(--gold-soft), transparent 72%)' }}
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <span className="muted text-[10px] font-semibold uppercase tracking-[0.18em]">OmniHilbras</span>
              <h2 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">A gateway you can inspect.</h2>
              <p className="muted mt-2 max-w-2xl text-xs leading-relaxed sm:text-sm">
                One local endpoint in front of the providers you already use. Routing, budgets, credentials and measured
                traffic stay on this machine; the dashboard reads the gateway's own records.
              </p>
            </div>
            <div className="flex flex-col items-start gap-2 sm:items-end">
              <span className={`${badgeBase} ${reachable ? badgeTone.ok : badgeTone.neutral}`}>
                <span
                  className={`h-1.5 w-1.5 rounded-full ${reachable ? 'bg-success' : 'bg-muted'}`}
                  aria-hidden="true"
                />
                {reachable === undefined ? 'checking gateway' : reachable ? 'gateway online' : 'gateway offline'}
              </span>
              <span className={`${badgeBase} ${badgeTone.neutral}`}>build {buildVersion ?? 'unknown'}</span>
            </div>
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            <a
              href="https://omnihilbras.hilbras.com/docs/"
              target="_blank"
              rel="noreferrer"
              className="btn-gold inline-flex items-center gap-1.5 !px-3 !py-2 !text-xs"
            >
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              Documentation
            </a>
            <a
              href="https://github.com/Hilbras/OmniHilbras"
              target="_blank"
              rel="noreferrer"
              className="btn-ghost inline-flex items-center gap-1.5 !px-3 !py-2 !text-xs"
            >
              <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
              Source
            </a>
            <a
              href="https://omnihilbras.hilbras.com/security/"
              target="_blank"
              rel="noreferrer"
              className="btn-ghost inline-flex items-center gap-1.5 !px-3 !py-2 !text-xs"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Security model
            </a>
            {bridge && (
              <button
                type="button"
                onClick={() => void bridge.diagnostics.export()}
                className="btn-ghost inline-flex items-center gap-1.5 !px-3 !py-2 !text-xs"
              >
                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                Export diagnostics
              </button>
            )}
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-px border-t border-line bg-line text-xs sm:grid-cols-4">
          {cells.map((cell) => (
            <div key={cell.label} className="min-w-0 bg-surface p-4">
              <dt className="muted text-[10px] uppercase tracking-wide">{cell.label}</dt>
              <dd className="mt-1 truncate font-mono" title={cell.value}>
                {cell.value}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="card p-5">
          <h2 className="text-sm font-semibold">This installation</h2>
          <dl className="mt-3 space-y-3 text-xs">
            <div className="flex items-start gap-2.5">
              <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold-text" aria-hidden="true" />
              <div>
                <dt className="muted text-[10px] uppercase tracking-wide">Gateway uptime</dt>
                <dd className="mt-0.5 font-mono">{uptime ?? '—'}</dd>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <Activity className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold-text" aria-hidden="true" />
              <div>
                <dt className="muted text-[10px] uppercase tracking-wide">Runtime</dt>
                <dd className="mt-0.5 font-mono">
                  {info ? `Electron ${info.electron} · Chrome ${info.chrome} · Node ${info.node}` : 'browser session'}
                </dd>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <Database className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold-text" aria-hidden="true" />
              <div className="min-w-0">
                <dt className="muted text-[10px] uppercase tracking-wide">API surface</dt>
                <dd className="mt-0.5 truncate font-mono" title="/v1/chat/completions · /v1/messages · /v1/responses">
                  /v1/chat/completions · /v1/messages · /v1/responses
                </dd>
              </div>
            </div>
          </dl>
        </section>

        <section className="card p-5">
          <h2 className="text-sm font-semibold">What stays here</h2>
          <ul className="mt-3 space-y-3 text-xs">
            <li className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold-text" aria-hidden="true" />
              <span className="muted leading-relaxed">
                Provider credentials in an encrypted local vault, never in browser storage.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <Database className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold-text" aria-hidden="true" />
              <span className="muted leading-relaxed">
                One SQLite ledger for usage, spend and token-saver figures, on this machine.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <Activity className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold-text" aria-hidden="true" />
              <span className="muted leading-relaxed">
                The dashboard token stays outside the page; the desktop shell keeps it in the main process.
              </span>
            </li>
          </ul>
        </section>
      </div>

      <section className="card p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <ShieldCheck className="h-4 w-4 text-gold-text" aria-hidden="true" />
          Credential handling
        </h2>
        <p className="muted mt-1 text-xs leading-relaxed">
          Provider credentials live in the gateway vault, encrypted at rest, and are never placed in browser storage.
          The desktop app keeps the dashboard token in the main process; the renderer asks for paths. The backup page is
          the only export that contains credentials, and it is encrypted with a passphrase the gateway never stores.
        </p>
        <p className="muted mt-2 text-xs leading-relaxed">
          The full model — loopback binding, envelope encryption, hashed API keys and supply-chain checks — is on the{' '}
          <a
            href="https://omnihilbras.hilbras.com/security/"
            target="_blank"
            rel="noreferrer"
            className="text-gold-text underline-offset-2 hover:underline"
          >
            security page
          </a>
          .
        </p>
      </section>
    </div>
  );
}
