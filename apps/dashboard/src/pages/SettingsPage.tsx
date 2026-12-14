import {
  CheckCircle2,
  CircleAlert,
  MonitorCog,
  Moon,
  Palette,
  RefreshCw,
  ShieldCheck,
  Sun,
  Terminal,
  Timer,
  Wrench,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { copyText } from '../lib/copyText';
import { type DesktopAppSettings, desktopBridge, type UpdateState } from '../lib/electronBridge';
import {
  type GatewaySettings,
  gatewayOrigin,
  getGatewaySettings,
  listGatewayApiKeys,
  setGatewayRequireApiKey,
} from '../lib/gatewayClient';
import { dashboardRoutes } from '../lib/routes';
import { useGatewayReload } from '../lib/useGatewayStatus';
import { useUpdateState } from '../lib/useUpdateState';
import { badgeTone } from '../ui/primitives';
import { SkeletonText } from '../ui/Skeleton';
import { Switch } from '../ui/Switch';

/**
 * Settings that are real.
 *
 * Browser-facing rows read the gateway's resolved configuration; desktop rows persist to
 * `userData/config.json` and take effect in main. The only gateway setting mutable without a restart is
 * API-key enforcement; the port restarts the gateway, and everything under "loaded at startup" is
 * read-only because it comes from the environment this process was started with.
 */

const THEME_KEY = 'omnihilbras-theme';
const REDUCE_KEY = 'omnihilbras-reduce-motion';

function Toggle({
  label,
  detail,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  detail?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="flex items-start justify-between gap-4 py-3">
      <span>
        <span className="block text-xs font-medium">{label}</span>
        {detail && <span className="muted mt-0.5 block text-[11px] leading-relaxed">{detail}</span>}
      </span>
      <Switch checked={checked} onChange={onChange} label={label} disabled={disabled} className="mt-0.5" />
    </label>
  );
}

function Section({
  icon,
  title,
  description,
  children,
  id,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section id={id} className="card scroll-mt-24 p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        {icon}
        {title}
      </h2>
      <p className="muted mt-1 text-xs leading-relaxed">{description}</p>
      <div className="mt-3 divide-y divide-line">{children}</div>
    </section>
  );
}

function KeyValue({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="grid grid-cols-[150px_1fr] gap-3 py-2 text-[11px]">
      <span className="muted">{label}</span>
      <span className="break-all font-mono">{value}</span>
    </div>
  );
}

export function SettingsContent() {
  const bridge = desktopBridge();
  // The same actions the sidebar uses, including the shared download/install questions. The local
  // `update` state below is only for display; it must not become a second way to perform an action.
  const { check: checkUpdate, download: downloadUpdate, install: installUpdate, openStore } = useUpdateState();
  const [settings, setSettings] = useState<GatewaySettings | undefined>();
  const [preferences, setPreferences] = useState<DesktopAppSettings | undefined>();
  const [update, setUpdate] = useState<UpdateState | undefined>();
  const [requireApiKey, setRequireApiKey] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const [failed, setFailed] = useState(false);
  const [testing, setTesting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(() => {
    try {
      const stored = localStorage.getItem(THEME_KEY);
      return stored === 'light' || stored === 'dark' ? stored : 'system';
    } catch {
      return 'system';
    }
  });
  const [reduceMotion, setReduceMotion] = useState(() => {
    try {
      return localStorage.getItem(REDUCE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const flash = useCallback((message: string, error = false) => {
    setNotice(message);
    setFailed(error);
  }, []);

  const loadGateway = useCallback(
    async (signal?: AbortSignal): Promise<boolean> => {
      setLoading(true);
      try {
        const [resolved, keys] = await Promise.all([getGatewaySettings(signal), listGatewayApiKeys(signal)]);
        setSettings(resolved.settings ?? undefined);
        setRequireApiKey(keys.requireApiKey);
        return true;
      } catch (error) {
        if (signal?.aborted) return false;
        flash(error instanceof Error ? error.message : 'The gateway did not answer.', true);
        return false;
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [flash],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadGateway(controller.signal);
    if (bridge) {
      void bridge.settings.get().then(setPreferences);
      void bridge.updates.getState().then(setUpdate);
      const off = bridge.updates.onState(setUpdate);
      return () => {
        controller.abort();
        off();
      };
    }
    return () => controller.abort();
  }, [bridge, loadGateway]);

  useGatewayReload(() => {
    void loadGateway();
  }, [loadGateway]);
  const saveDesktop = useCallback(
    async (patch: Partial<DesktopAppSettings>, label: string) => {
      if (!bridge) return;
      setSaving(label);
      try {
        setPreferences(await bridge.settings.set(patch));
        flash(`${label} saved.`);
      } catch (error) {
        flash(error instanceof Error ? error.message : 'The setting was not saved.', true);
      } finally {
        setSaving(undefined);
      }
    },
    [bridge, flash, loadGateway],
  );

  const applyTheme = (next: 'light' | 'dark' | 'system') => {
    setTheme(next);
    try {
      if (next === 'system') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, next);
    } catch {
      /* storage unavailable */
    }
    const resolved =
      next === 'system' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : next;
    document.documentElement.dataset.theme = resolved;
  };

  const applyReduceMotion = (next: boolean) => {
    setReduceMotion(next);
    document.documentElement.classList.toggle('reduce-motion', next);
    try {
      localStorage.setItem(REDUCE_KEY, String(next));
    } catch {
      /* storage unavailable */
    }
  };

  const updateAction = async (action: 'check' | 'download' | 'install') => {
    if (!bridge) return;
    setSaving(`update-${action}`);
    try {
      if (action === 'check') {
        const next = await checkUpdate();
        if (next) setUpdate(next);
      } else if (action === 'download') {
        const next = await downloadUpdate?.();
        if (next) setUpdate(next);
      } else {
        const result = await installUpdate?.();
        if (result === 'cancelled') flash('Install cancelled — the update was not accepted.', true);
      }
    } catch (error) {
      flash(error instanceof Error ? error.message : 'The update action failed.', true);
    } finally {
      setSaving(undefined);
    }
  };

  const toggleRequireApiKey = async (next: boolean) => {
    setRequireApiKey(next);
    setSaving('api-key-gate');
    try {
      setRequireApiKey(await setGatewayRequireApiKey(next));
      flash(next ? 'API-key enforcement is on.' : 'API-key enforcement is off. Every local client is accepted.');
    } catch (error) {
      setRequireApiKey(!next);
      flash(error instanceof Error ? error.message : 'The gate was not changed.', true);
    } finally {
      setSaving(undefined);
    }
  };

  return (
    <div id="settings" className="space-y-5">
      {notice && (
        <div
          role="status"
          className={`flex items-center gap-2 rounded-xl border px-3.5 py-3 text-xs ${failed ? badgeTone.bad : 'border-success/25 bg-success/10 text-success'}`}
        >
          {failed ? (
            <CircleAlert className="h-4 w-4" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          )}
          {notice}
          <button type="button" onClick={() => setNotice(undefined)} className="ml-auto text-[10px] underline">
            dismiss
          </button>
        </div>
      )}

      <nav
        aria-label="Settings sections"
        className="sticky top-0 z-10 -mx-1 flex gap-1 overflow-x-auto rounded-xl border border-line bg-bg p-1.5"
      >
        {[
          ['settings-appearance', 'Appearance'],
          ['settings-gateway', 'Gateway'],
          ['settings-desktop', 'Desktop'],
          ['settings-updates', 'Updates'],
          ['settings-runtime', 'Runtime'],
          ['settings-data', 'Data'],
        ].map(([id, label]) => (
          <a
            key={id}
            href={`#${id}`}
            className="shrink-0 rounded-lg px-3 py-1.5 text-[11px] text-muted hover:bg-bg-soft hover:text-text"
          >
            {label}
          </a>
        ))}
      </nav>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section
          icon={<Palette className="h-4 w-4 text-gold-text" aria-hidden="true" />}
          id="settings-appearance"
          title="Appearance"
          description="Saved in this browser. The desktop app uses the same renderer."
        >
          <div className="flex flex-wrap items-center gap-2 py-3">
            {(
              [
                ['light', Sun],
                ['dark', Moon],
                ['system', MonitorCog],
              ] as const
            ).map(([value, Icon]) => (
              <button
                key={value}
                type="button"
                onClick={() => applyTheme(value)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[11px] capitalize ${theme === value ? 'border-gold/40 bg-gold-soft text-gold-text' : 'border-line text-muted hover:text-text'}`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {value}
              </button>
            ))}
          </div>
          <Toggle
            label="Reduce motion"
            detail="Disables page transitions, hover lifts and animated icons."
            checked={reduceMotion}
            onChange={applyReduceMotion}
          />
        </Section>

        <Section
          icon={<ShieldCheck className="h-4 w-4 text-gold-text" aria-hidden="true" />}
          id="settings-gateway"
          title="Gateway access"
          description="The one gateway setting that can change without a restart."
        >
          <Toggle
            label="Require an API key"
            detail={
              requireApiKey === null
                ? 'Unknown until the gateway answers; the switch stays off and inert rather than claiming a value nobody measured.'
                : 'When on, every LLM and management request must present a key created on the API keys page.'
            }
            checked={requireApiKey === true}
            disabled={requireApiKey === null || loading || Boolean(saving)}
            onChange={(next) => void toggleRequireApiKey(next)}
          />
          <div className="flex flex-wrap items-center gap-2 py-3">
            <button
              type="button"
              onClick={async () => {
                if (!settings) return;
                const gatewayUrl = `http://${settings.host}:${settings.port}`;
                if (!(await copyText(gatewayUrl))) {
                  flash('The clipboard is not available here. Select the address and copy it by hand.', true);
                  return;
                }
                setCopied(true);
                setTimeout(() => setCopied(false), 2_000);
              }}
              disabled={!settings}
              className="btn-ghost !px-3 !py-2 !text-xs disabled:opacity-40"
            >
              {copied ? 'Copied gateway URL' : 'Copy gateway URL'}
            </button>
            <button
              type="button"
              onClick={async () => {
                setTesting(true);
                try {
                  if (await loadGateway()) flash('Gateway connection OK.');
                } finally {
                  setTesting(false);
                }
              }}
              disabled={Boolean(saving) || testing}
              className="btn-ghost !px-3 !py-2 !text-xs disabled:opacity-40"
            >
              Test connection
            </button>
            <span className="muted text-[10px]">Re-reads the gateway to confirm it answers.</span>
          </div>
        </Section>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section
          icon={<Wrench className="h-4 w-4 text-gold-text" aria-hidden="true" />}
          id="settings-desktop"
          title="Desktop app"
          description={
            bridge
              ? 'Saved to the app config and applied in the main process.'
              : 'Close-to-tray, launch behaviour, the gateway port and the updater live in the desktop app.'
          }
        >
          {bridge ? (
            <>
              <Toggle
                label="Close to tray"
                detail="Closing the window hides the app; the gateway keeps serving."
                checked={preferences?.closeToTray ?? true}
                disabled={Boolean(saving)}
                onChange={(next) => void saveDesktop({ closeToTray: next }, 'Close to tray')}
              />
              <Toggle
                label="Start gateway on launch"
                detail="When off, the app opens with the gateway stopped."
                checked={preferences?.autoStartGateway ?? true}
                disabled={Boolean(saving)}
                onChange={(next) => void saveDesktop({ autoStartGateway: next }, 'Start gateway on launch')}
              />
              <Toggle
                label="Check for updates on launch"
                detail="Checks five seconds after startup. A skipped or failed check is reported honestly."
                checked={preferences?.checkUpdatesOnLaunch ?? true}
                disabled={Boolean(saving)}
                onChange={(next) => void saveDesktop({ checkUpdatesOnLaunch: next }, 'Update check on launch')}
              />
              <div className="space-y-1 py-3 text-[11px]">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">Gateway endpoint</span>
                  <code className="font-mono text-muted">{gatewayOrigin()}</code>
                </p>
                <p className="muted text-[10px] leading-relaxed">
                  The desktop app always uses port 20198. A stale OmniHilbras gateway on it is stopped and replaced at
                  launch; a different application on that port is reported and never killed.
                </p>
              </div>
            </>
          ) : (
            <p className="muted py-3 text-xs leading-relaxed">
              These controls exist only in the desktop app; the browser dashboard reads the gateway through a
              same-origin proxy and cannot change the app's window, launch or port. Open the installed app to edit them.
            </p>
          )}
        </Section>

        <Section
          icon={<RefreshCw className="h-4 w-4 text-gold-text" aria-hidden="true" />}
          id="settings-updates"
          title="Updates"
          description={
            bridge
              ? 'The app checks the release feed. Windows, signed macOS and the Linux AppImage install from here; a .deb is downloaded and verified here, then the setup app installs that local file with your password; a snap opens App Center.'
              : 'This browser checks npm for the newest published version. Updating is done in a terminal with the command shown in the update notice.'
          }
        >
          {bridge ? (
            <>
              <KeyValue
                label="Status"
                value={
                  update
                    ? `${update.status}${update.version ? ` · ${update.version}` : ''}${typeof update.percent === 'number' ? ` · ${update.percent}%` : ''}`
                    : 'not checked'
                }
              />
              {update?.feed && (
                <KeyValue
                  label="Feed"
                  value={update.feed === 'custom' ? 'custom · OMNIHILBRAS_UPDATE_FEED_URL' : 'GitHub releases'}
                />
              )}
              {update?.reason && <KeyValue label="Reason" value={update.reason} />}
              <div className="flex flex-wrap gap-2 py-3">
                <button
                  type="button"
                  onClick={() => void updateAction('check')}
                  disabled={Boolean(saving)}
                  className="btn-ghost !px-3 !py-2 !text-xs disabled:opacity-40"
                >
                  Check now
                </button>
                {update?.canInstall && update.status === 'available' && (
                  <button
                    type="button"
                    onClick={() => void updateAction('download')}
                    disabled={Boolean(saving)}
                    className="btn-gold !px-3 !py-2 !text-xs"
                  >
                    Download
                  </button>
                )}
                {update?.canInstall && update.status === 'downloaded' && (
                  <button
                    type="button"
                    onClick={() => void updateAction('install')}
                    disabled={Boolean(saving)}
                    className="btn-gold !px-3 !py-2 !text-xs"
                  >
                    {update.installMethod === 'deb' ? 'Install now' : 'Install and restart'}
                  </button>
                )}
                {!update?.canInstall && update?.store === 'snap' && update.status === 'available' && (
                  <button type="button" onClick={() => void openStore?.()} className="btn-gold !px-3 !py-2 !text-xs">
                    Open App Center
                  </button>
                )}
                {!update?.canInstall &&
                  update?.store !== 'snap' &&
                  (update?.status === 'available' || update?.status === 'error') && (
                    <button
                      type="button"
                      onClick={() => void bridge?.updates.openRelease()}
                      className="btn-ghost !px-3 !py-2 !text-xs"
                    >
                      Release page
                    </button>
                  )}
              </div>
            </>
          ) : (
            <p className="muted py-3 text-xs leading-relaxed">
              This browser checks npm through the gateway. The sidebar notice shows the copyable install command; this
              page does not install anything.
            </p>
          )}
        </Section>
      </div>

      <section id="settings-runtime" className="card scroll-mt-24 p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <ClockIcon />
          Runtime
        </h2>
        <p className="muted mt-1 text-xs leading-relaxed">
          {loading
            ? 'Reading the configuration this process resolved.'
            : 'Read from the process this gateway started with. Change these in the launch configuration and restart the gateway; model-pipeline settings are editable on the Token Saver page.'}
        </p>
        {settings ? (
          <div className="mt-4 grid gap-5 md:grid-cols-2">
            <div>
              <h3 className="text-[10px] font-semibold uppercase tracking-wide text-gold-text">Network</h3>
              <div className="mt-1 divide-y divide-line">
                <KeyValue label="Listen" value={`${settings.host}:${settings.port}`} />
                <KeyValue label="Request timeout" value={`${settings.timeoutMs} ms`} />
                <KeyValue label="Health interval" value={`${settings.healthIntervalMs} ms`} />
                <KeyValue label="Failure threshold" value={String(settings.failureThreshold)} />
                <KeyValue label="Recovery cooldown" value={`${settings.recoveryCooldownMs} ms`} />
              </div>
            </div>
            <div>
              <h3 className="text-[10px] font-semibold uppercase tracking-wide text-gold-text">Environment</h3>
              <div className="mt-1 divide-y divide-line">
                <KeyValue label="Data directory" value={settings.dataDir} />
                <KeyValue label="CORS origins" value={settings.corsOrigins.join(', ') || 'none'} />
              </div>
            </div>
            <div>
              <h3 className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-gold-text">
                Model pipeline
                <Link
                  to={dashboardRoutes.tokenSaver}
                  className="normal-case text-gold-text underline-offset-2 hover:underline"
                >
                  configure
                </Link>
              </h3>
              <div className="mt-1 divide-y divide-line">
                <KeyValue
                  label="Context saver"
                  value={
                    settings.compression
                      ? `${settings.compression.enabled ? 'on' : 'off'} · ratio ${settings.compression.targetRatio} · keep last ${settings.compression.protectRecent}`
                      : 'not reported'
                  }
                />
                <KeyValue
                  label="Output cap"
                  value={settings.maxOutputTokensCap ? `${settings.maxOutputTokensCap} tokens` : 'none'}
                />
                <KeyValue
                  label="Thinking cap"
                  value={settings.thinkingBudgetCap ? `${settings.thinkingBudgetCap} tokens` : 'none'}
                />
                <KeyValue
                  label="History trim"
                  value={
                    settings.historyTrim
                      ? `over ${settings.historyTrim.maxInputTokens} tokens · keep last ${settings.historyTrim.keepRecent}`
                      : 'off'
                  }
                />
                <KeyValue
                  label="Prompt style"
                  value={
                    [
                      settings.caveman ? `caveman ${settings.caveman.level}` : '',
                      settings.ponytail ? `ponytail ${settings.ponytail.level}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ') || 'off'
                  }
                />
                <KeyValue
                  label="Headroom"
                  value={
                    settings.headroom?.enabled
                      ? `on${settings.headroom.timeoutMs ? ` · ${settings.headroom.timeoutMs} ms` : ''}`
                      : 'off'
                  }
                />
              </div>
            </div>
            <div>
              <h3 className="text-[10px] font-semibold uppercase tracking-wide text-gold-text">API surface</h3>
              <div className="mt-1 divide-y divide-line">
                <KeyValue
                  label="OpenAI-compatible"
                  value={`${settings.endpoints.compatible.name} · ${settings.endpoints.compatible.baseUrl}`}
                />
                <KeyValue label="Mutable at runtime" value={settings.mutableAtRuntime.join(', ') || '—'} />
                <KeyValue label="Mutable by restart" value={settings.mutableByRestart.join(', ') || '—'} />
              </div>
            </div>
          </div>
        ) : loading ? (
          <SkeletonText lines={4} className="py-3" />
        ) : (
          <p className="muted py-3 text-xs">No configuration was returned.</p>
        )}
      </section>

      <Section
        icon={<Terminal className="h-4 w-4 text-gold-text" aria-hidden="true" />}
        id="settings-data"
        title="Data and recovery"
        description="The encrypted backup has its own page; diagnostics stay here."
      >
        <div className="flex flex-wrap gap-2 py-3">
          <Link to={dashboardRoutes.backup} className="btn-ghost !px-3 !py-2 !text-xs">
            Encrypted backup
          </Link>
          {bridge && (
            <button
              type="button"
              onClick={() => void bridge.diagnostics.export()}
              className="btn-ghost !px-3 !py-2 !text-xs"
            >
              Export diagnostics
            </button>
          )}
        </div>
      </Section>
    </div>
  );
}

function ClockIcon() {
  return <Timer className="h-4 w-4 text-gold-text" aria-hidden="true" />;
}
