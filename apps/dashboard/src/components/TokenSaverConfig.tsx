import { useEffect, useState } from 'react';
import {
  checkGatewayHeadroom,
  type GatewayTokenSaverConfig,
  getGatewayTokenSaverConfig,
  saveGatewayTokenSaverConfig,
} from '../lib/gatewayClient';
import { Switch } from '../ui/Switch';

/**
 * The token saver's configuration card.
 *
 * The gateway owns the defaults and validation; this form edits the stored object and saves it with
 * one PUT. A field is written exactly as the gateway's `tokenSaver` settings shape, so a value cannot
 * mean one thing here and another on the request path.
 */
export function TokenSaverConfig() {
  const [config, setConfig] = useState<GatewayTokenSaverConfig | undefined>();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState(false);
  const [headroomCheck, setHeadroomCheck] = useState<string | undefined>();
  const [checkingHeadroom, setCheckingHeadroom] = useState(false);
  const [copiedHeader, setCopiedHeader] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    getGatewayTokenSaverConfig(controller.signal)
      .then((next) => {
        setConfig(next.tokenSaver);
        setError(false);
      })
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setError(true);
        setNotice(cause instanceof Error ? cause.message : 'The token saver settings could not be read.');
      });
    return () => controller.abort();
  }, []);

  function update<K extends keyof GatewayTokenSaverConfig>(key: K, value: GatewayTokenSaverConfig[K]) {
    setConfig((current) => (current ? { ...current, [key]: value } : current));
    setNotice('');
  }

  async function save() {
    if (!config || saving) return;
    setSaving(true);
    try {
      await saveGatewayTokenSaverConfig(config);
      setError(false);
      setNotice('Saved. The next request uses this configuration.');
    } catch (cause) {
      setError(true);
      setNotice(cause instanceof Error ? cause.message : 'The configuration could not be saved.');
    } finally {
      setSaving(false);
    }
  }

  async function copyHeader() {
    try {
      await navigator.clipboard.writeText('x-omnihilbras-token-saver: off');
      setCopiedHeader(true);
      window.setTimeout(() => setCopiedHeader(false), 1500);
    } catch {
      setCopiedHeader(false);
    }
  }

  async function checkHeadroom() {
    if (checkingHeadroom) return;
    setCheckingHeadroom(true);
    try {
      const result = await checkGatewayHeadroom();
      setHeadroomCheck(
        result.ok
          ? `Reachable${result.status ? ` · HTTP ${result.status}` : ''}${result.url ? ` · ${result.url}` : ''}`
          : `Not reachable${result.reason ? `: ${result.reason}` : ''}`,
      );
    } catch (cause) {
      setHeadroomCheck(cause instanceof Error ? cause.message : 'The health check failed.');
    } finally {
      setCheckingHeadroom(false);
    }
  }

  if (!config) {
    return (
      <section className="card p-4" aria-label="Token saver configuration">
        <p className="muted text-xs">{notice || 'Reading the token saver configuration…'}</p>
      </section>
    );
  }

  return (
    <section className="card p-4" aria-label="Token saver configuration">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Configuration</h2>
          <p className="muted mt-1 max-w-2xl text-[11px] leading-relaxed">
            Every saver is fail-open. A client can bypass all of them for one request with{' '}
            <code className="font-mono text-[10px]">x-omnihilbras-token-saver: off</code>.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void copyHeader()} className="btn-ghost !px-2.5 !py-1.5 !text-[10px]">
            {copiedHeader ? 'Copied' : 'Copy bypass header'}
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving}
            className="btn-gold !px-3.5 !py-2 !text-xs disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save configuration'}
          </button>
        </div>
      </div>

      {notice && (
        <p
          role={error ? 'alert' : 'status'}
          className={`mt-3 rounded-lg border px-3 py-2 text-[11px] ${error ? 'border-danger/25 bg-danger/10 text-danger' : 'border-success/25 bg-success/10 text-success'}`}
        >
          {notice}
        </p>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          <Row
            label="Token saver"
            detail="Master switch for every saver."
            checked={config.enabled}
            onChange={(v) => update('enabled', v)}
          />
          <Row
            label="Tool-output filters (RTK)"
            detail="git, grep, ls, tree, logs and build output."
            checked={config.rtk}
            onChange={(v) => update('rtk', v)}
          />
          <Row
            label="Generic compression"
            detail="JSON, logs and prose. Reversible."
            checked={config.generic}
            onChange={(v) => update('generic', v)}
          />
          <Row
            label="Code compression"
            detail="Off by default: removing a body changes meaning."
            checked={config.code}
            onChange={(v) => update('code', v)}
          />
          <Row
            label="Reversible"
            detail="Keep originals behind retrieval markers."
            checked={config.reversible}
            onChange={(v) => update('reversible', v)}
          />
        </div>

        <div className="grid grid-cols-2 gap-3 text-[11px]">
          <NumberField
            label="Protect recent"
            value={config.protectRecent}
            onChange={(v) => update('protectRecent', v)}
            min={0}
            max={100}
          />
          <NumberField
            label="Target ratio"
            value={config.targetRatio}
            onChange={(v) => update('targetRatio', v)}
            min={0.05}
            max={0.95}
            step={0.05}
          />
          <NumberField
            label="CCR entries"
            value={config.ccrLimit}
            onChange={(v) => update('ccrLimit', v)}
            min={1}
            max={10000}
          />
          <NumberField
            label="Minimum chars"
            value={config.minChars}
            onChange={(v) => update('minChars', v)}
            min={100}
            max={100000}
          />
          <Row
            label="Compress users"
            detail="Off by default."
            checked={config.compressUsers}
            onChange={(v) => update('compressUsers', v)}
          />
          <Row
            label="Compress system"
            detail="Off by default."
            checked={config.compressSystem}
            onChange={(v) => update('compressSystem', v)}
          />
        </div>
      </div>

      <div className="mt-4 grid gap-4 border-t border-line pt-4 lg:grid-cols-2">
        <details className="rounded-lg border border-line bg-bg-soft/50 p-3">
          <summary className="cursor-pointer text-xs font-semibold">Output style and history</summary>
          <div className="mt-3 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[11px]">Caveman</p>
              <div className="flex items-center gap-2">
                <select
                  value={config.caveman?.level ?? 'full'}
                  onChange={(event) =>
                    update('caveman', { enabled: config.caveman?.enabled === true, level: event.target.value })
                  }
                  aria-label="Caveman level"
                  className="input !h-8 !w-auto !py-1 !text-[10px]"
                >
                  {['lite', 'full', 'ultra', 'wenyan-lite', 'wenyan', 'wenyan-ultra'].map((level) => (
                    <option key={level} value={level}>
                      {level}
                    </option>
                  ))}
                </select>
                <Switch
                  checked={config.caveman?.enabled === true}
                  onChange={(v) => update('caveman', { enabled: v, level: config.caveman?.level ?? 'full' })}
                  label="Caveman output style"
                />
              </div>
            </div>
            <div className="flex items-center justify-between gap-3">
              <p className="text-[11px]">Ponytail</p>
              <div className="flex items-center gap-2">
                <select
                  value={config.ponytail?.level ?? 'full'}
                  onChange={(event) =>
                    update('ponytail', { enabled: config.ponytail?.enabled === true, level: event.target.value })
                  }
                  aria-label="Ponytail level"
                  className="input !h-8 !w-auto !py-1 !text-[10px]"
                >
                  {['lite', 'full', 'ultra'].map((level) => (
                    <option key={level} value={level}>
                      {level}
                    </option>
                  ))}
                </select>
                <Switch
                  checked={config.ponytail?.enabled === true}
                  onChange={(v) => update('ponytail', { enabled: v, level: config.ponytail?.level ?? 'full' })}
                  label="Ponytail output style"
                />
              </div>
            </div>
            <div className="flex items-center justify-between gap-3">
              <p className="text-[11px]">History trim</p>
              <Switch
                checked={config.historyTrim !== undefined}
                onChange={(v) => update('historyTrim', v ? { maxInputTokens: 200_000, keepRecent: 10 } : undefined)}
                label="Trim old history"
              />
            </div>
            {config.historyTrim && (
              <div className="grid grid-cols-2 gap-2">
                <NumberField
                  label="Max input tokens"
                  value={config.historyTrim.maxInputTokens}
                  onChange={(v) => update('historyTrim', { ...config.historyTrim!, maxInputTokens: v })}
                  min={1000}
                  max={10000000}
                />
                <NumberField
                  label="Keep recent"
                  value={config.historyTrim.keepRecent}
                  onChange={(v) => update('historyTrim', { ...config.historyTrim!, keepRecent: v })}
                  min={1}
                  max={200}
                />
              </div>
            )}
            <div>
              <p className="text-[11px] font-medium">Custom system prompt</p>
              <textarea
                value={config.customPrompt?.text ?? ''}
                onChange={(event) =>
                  update('customPrompt', {
                    enabled: config.customPrompt?.enabled === true,
                    text: event.target.value,
                  })
                }
                rows={3}
                placeholder="Appended to the system message when enabled."
                aria-label="Custom system prompt"
                className="input mt-1.5 w-full !text-[11px]"
              />
              <label className="mt-2 flex items-center justify-between gap-3 text-[11px]">
                Append this prompt
                <Switch
                  checked={config.customPrompt?.enabled === true}
                  onChange={(v) => update('customPrompt', { enabled: v, text: config.customPrompt?.text ?? '' })}
                  label="Append the custom system prompt"
                />
              </label>
            </div>
          </div>
        </details>

        <details className="rounded-lg border border-line bg-bg-soft/50 p-3">
          <summary className="cursor-pointer text-xs font-semibold">Advanced</summary>
          <div className="mt-3 space-y-3">
            <Row
              label="Cache-safe sessions"
              detail="Replay an unchanged prefix when a conversation id header is sent."
              checked={config.session?.cacheSafe !== false}
              onChange={(v) => update('session', { cacheSafe: v, ttlMinutes: config.session?.ttlMinutes ?? 15 })}
            />
            <NumberField
              label="Session TTL (minutes)"
              value={config.session?.ttlMinutes ?? 15}
              onChange={(v) => update('session', { cacheSafe: config.session?.cacheSafe !== false, ttlMinutes: v })}
              min={1}
              max={1440}
            />
            <Row
              label="Headroom"
              detail="Optional local proxy. Loopback only."
              checked={config.headroom?.enabled === true}
              onChange={(v) =>
                update('headroom', {
                  enabled: v,
                  url: config.headroom?.url ?? 'http://127.0.0.1:8787',
                  timeoutMs: config.headroom?.timeoutMs ?? 3000,
                  compressUserMessages: config.headroom?.compressUserMessages ?? false,
                  allowRemote: config.headroom?.allowRemote ?? false,
                })
              }
            />
            {config.headroom && (
              <div className="grid gap-2">
                <label className="text-[10px] text-muted">
                  Headroom URL
                  <input
                    value={config.headroom.url}
                    onChange={(event) => update('headroom', { ...config.headroom!, url: event.target.value })}
                    className="input mt-1 !h-8 !text-[10px]"
                    placeholder="http://127.0.0.1:8787"
                  />
                </label>
                <NumberField
                  label="Headroom timeout (ms)"
                  value={config.headroom.timeoutMs}
                  onChange={(v) => update('headroom', { ...config.headroom!, timeoutMs: v })}
                  min={100}
                  max={120000}
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void checkHeadroom()}
                    disabled={checkingHeadroom}
                    className="btn-ghost !px-2.5 !py-1.5 !text-[10px] disabled:opacity-40"
                  >
                    {checkingHeadroom ? 'Checking…' : 'Check Headroom'}
                  </button>
                  {headroomCheck && <span className="text-[10px] text-muted">{headroomCheck}</span>}
                </div>
                <p className="muted text-[10px] leading-relaxed">
                  Marker-free `/v1/compress`; any error or timeout leaves the request untouched.
                </p>
              </div>
            )}
          </div>
        </details>
      </div>
    </section>
  );
}

function Row({
  label,
  detail,
  checked,
  onChange,
}: {
  label: string;
  detail: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-[11px] font-medium">{label}</p>
        <p className="muted text-[10px] leading-relaxed">{detail}</p>
      </div>
      <Switch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
}: {
  label: string;
  value: number;
  onChange: (next: number) => void;
  min: number;
  max: number;
  step?: number;
}) {
  return (
    <label className="block text-[10px] text-muted">
      {label}
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) onChange(Math.min(max, Math.max(min, next)));
        }}
        className="input mt-1 !h-8 !text-[10px]"
      />
    </label>
  );
}
