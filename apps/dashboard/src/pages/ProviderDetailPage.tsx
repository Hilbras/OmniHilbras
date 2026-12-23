import {
  applyModelFilters,
  contextLabel,
  contextOptions,
  defaultModelFilters,
  filterAvailability,
  type ModelFacets,
  type ModelFilterState,
  type ModelMetaMap,
  modelFacets,
  priceLabel,
  providerSlug,
} from '@omnihilbras/kernel-api/public';
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock3,
  Copy,
  Cpu,
  KeyRound,
  ListRestart,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AddProviderModal, type NewProvider } from '../components/AddProviderModal';
import { ConnectionMethodDialog } from '../components/ConnectionMethodDialog';
import { EnabledSwitch } from '../components/EnabledSwitch';
import { KiroConnectDialog } from '../components/KiroConnectDialog';
import { OauthConnectDialog } from '../components/OauthConnectDialog';
import { PaginationBar } from '../components/PaginationBar';
import { ProviderAccountsPanel } from '../components/ProviderAccountsPanel';
import type { ProviderRecord, ProviderStatus } from '../components/ProviderCard';
import { ProviderMark } from '../components/ProviderMark';
import { ProviderPlayground } from '../components/ProviderPlayground';
import { useToast } from '../components/Toast';
import { WebCookieConnectDialog } from '../components/WebCookieConnectDialog';
import { getProviderById } from '../data/providers';
import { copyText } from '../lib/copyText';
import {
  addGatewayConnectionModels,
  deleteGatewayConnection,
  type GatewayConnection,
  type GatewayOpencodeRuntime,
  type GatewayProviderStrategy,
  type GatewayResilience,
  type GatewayRoutingState,
  getGatewayProviderHealth,
  getGatewayRoutingState,
  getOpencodeRuntime,
  installOpencodeRuntime,
  listGatewayConnections,
  probeGatewayConnection,
  refreshGatewayConnectionModels,
  removeGatewayConnectionModels,
  saveGatewayConnectionDetailed,
  saveOpenRouterConnection,
  setGatewayConnectionEnabled,
  startOpencodeRuntime,
  testGatewayModel,
  updateGatewayConnectionResilience,
  updateGatewayProviderStrategy,
} from '../lib/gatewayClient';
import { formatLastUsed } from '../lib/providerCards';
import { dashboardRoutes, providerRoute, providerUsageRoute } from '../lib/routes';
import { useGatewayReload } from '../lib/useGatewayStatus';
import { usePagedList } from '../lib/usePagedList';
import { webSessionDescriptor, webSessionProviderIds } from '../lib/webSessionProviders';
import { badgeTone } from '../ui/primitives';
import { UsageContent } from './UsagePage';

/**
 * How long to wait for the connection list before treating the read as failed.
 *
 * The gateway answers `/v1/connections` in single-digit milliseconds, so this is not a budget
 * for a slow gateway — it is a ceiling on how long the page will claim a provider is
 * unconnected while knowing nothing. Without it, a request that stalls (a loaded machine, a
 * suspended laptop, six connections already open to the gateway) leaves the page asserting
 * "Not connected" indefinitely, which is worse than any error: it is a confident wrong answer
 * about a credential.
 */
const CONNECTION_LOAD_TIMEOUT_MS = 10_000;

function statusMeta(status: ProviderStatus) {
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
function unknownStatusMeta(state: 'loading' | 'failed') {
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

type ModelTestState = 'idle' | 'testing' | 'ok' | 'error';

function DetailStat({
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
function credentialExpiryLabel(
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

function ConnectionRow({
  provider,
  connection,
  healthy,
  pingMs,
  testing,
  onTest,
  onEdit,
  onReconnect,
  onToggleEnabled,
  togglingEnabled,
  onDelete,
  deleting,
}: {
  provider: ProviderRecord;
  connection?: GatewayConnection;
  healthy: boolean;
  pingMs?: number;
  testing: boolean;
  onTest: () => void;
  onEdit?: () => void;
  onReconnect?: () => void;
  onToggleEnabled?: () => void;
  togglingEnabled?: boolean;
  onDelete?: () => void;
  deleting?: boolean;
}) {
  const connectionName = connection?.name ?? provider.name;
  const expiry = credentialExpiryLabel(connection);
  const endpoint = connection?.endpoint ?? provider.endpoint;
  const priority = connection?.priority ?? 1;
  return (
    <div
      data-connection-state={connection ? (connection.enabled ? 'enabled' : 'disabled') : 'unsaved'}
      className={`flex flex-col gap-4 rounded-xl border p-4 transition-colors sm:flex-row sm:items-center sm:justify-between ${connection && !connection.enabled ? 'border-line/40 bg-black/50' : 'border-line bg-bg-soft/55'}`}
    >
      {/* The account's own description is dimmed when it is off — it is still there, and still this
          row, but it is not in play. The switch is left at full contrast, because it is the way back. */}
      <div className={`flex min-w-0 items-start gap-3 ${connection && !connection.enabled ? 'opacity-55' : ''}`}>
        <span
          className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg border ${connection && !connection.enabled ? 'border-line/50 bg-surface/50 text-muted' : badgeTone.ok}`}
        >
          <KeyRound className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{connectionName} · account</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[9px] ${healthy ? badgeTone.ok : badgeTone.warn}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${healthy ? 'bg-success' : 'bg-gold'}`} />
              {healthy ? 'credential accepted' : 'not checked'}
            </span>
            {connection?.email && (
              <span className="truncate font-mono text-[10px] text-muted" title={connection.email}>
                {connection.email}
              </span>
            )}
            {expiry && (
              <span
                data-credential-state={connection?.credentialState}
                title={
                  connection?.credentialExpiresAt
                    ? `expires ${new Date(connection.credentialExpiresAt).toISOString()}`
                    : undefined
                }
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9px] ${expiry.tone === 'ok' ? badgeTone.ok : expiry.tone === 'warn' ? badgeTone.warn : badgeTone.bad}`}
              >
                <Clock3 className="h-3 w-3" aria-hidden="true" />
                {expiry.text}
              </span>
            )}
            {pingMs !== undefined && (
              <span className="inline-flex items-center gap-1 rounded-full border border-line-strong bg-surface px-2 py-0.5 font-mono text-[9px] text-muted">
                <Clock3 className="h-3 w-3" aria-hidden="true" />
                Ping {pingMs} ms
              </span>
            )}
            <span className="rounded-full border border-line-strong px-2 py-0.5 font-mono text-[9px] text-muted">
              {provider.auth}
            </span>
            <span className="font-mono text-[10px] text-muted">priority #{priority}</span>
            {connection && (
              <span className="rounded-full border border-line-strong px-2 py-0.5 font-mono text-[9px] text-muted">
                {connection.modelPolicy === 'free' ? 'free import' : 'all import'}
              </span>
            )}
          </div>
          <p className="muted mt-2 truncate font-mono text-[10px]">{endpoint}</p>
        </div>
      </div>
      <div className="flex flex-wrap shrink-0 items-center gap-2">
        {onReconnect && (
          <button type="button" onClick={onReconnect} className="btn-ghost !px-3 !py-2 !text-xs">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Reconnect
          </button>
        )}
        <button type="button" onClick={() => onTest()} disabled={testing} className="btn-ghost !px-3 !py-2 !text-xs">
          {testing ? (
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {testing ? 'Testing' : 'Test account'}
        </button>
        {/* An auth provider is reconnected, not edited: it holds a session this page never sees, so an
            "Edit" form for it would be a form over a credential the user cannot type. API-key cards keep
            the button, because there the credential *is* the thing being edited. */}
        {onEdit && (
          <button type="button" onClick={onEdit} className="btn-quiet !px-2 !py-2 text-xs">
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            Edit
          </button>
        )}
        {/* Forget the account, not just switch it off. Placed beside Edit and deliberately not gold:
            the switch is the reversible action, this one is not. */}
        {connection && onDelete && (
          <button
            type="button"
            onClick={onDelete}
            disabled={deleting}
            aria-busy={deleting}
            aria-label={`Delete the ${connectionName} account`}
            title="Delete this account"
            className="btn-quiet !px-2 !py-2 text-xs text-danger hover:!bg-danger/10"
          >
            {deleting ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        )}
        {/* On the far side of the row from the account's identity, the same place the accounts panel
            puts it. Both surfaces write `PUT /v1/connections/:id/enabled` and both re-read what the
            gateway returns, so neither can hold a state the other does not. */}
        {connection && onToggleEnabled && (
          <EnabledSwitch
            enabled={connection.enabled}
            busy={Boolean(togglingEnabled)}
            onToggle={onToggleEnabled}
            label={connection.enabled ? `Disable ${connectionName}` : `Enable ${connectionName}`}
          />
        )}
      </div>
    </div>
  );
}

const concurrencyOptions = [1, 2, 4, 8, 16];

function omitKey(record: Record<string, string>, key: string) {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function omitNumberKey(record: Record<string, number>, key: string) {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function ModelRow({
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
}) {
  const input = priceLabel(facets.prices, 'input');
  const output = priceLabel(facets.prices, 'output');
  const context = contextLabel(facets.contextWindow);
  // Only badges the provider actually stated are shown. A missing price is not "Free",
  // and an unstated modality is not "Text".
  const badges: string[] = [];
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

function isValidResilience(value: GatewayResilience) {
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
const resultFilterOptions: ReadonlyArray<{ value: ModelFilterState['result']; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'untested', label: 'Untested' },
  { value: 'passed', label: 'Passed' },
  { value: 'failed', label: 'Failed' },
];

const modelSortOptions: ReadonlyArray<{ value: ModelFilterState['sort']; label: string }> = [
  { value: 'name', label: 'Name' },
  { value: 'cheapest', label: 'Cheapest first' },
  { value: 'fastest', label: 'Fastest first' },
  { value: 'slowest', label: 'Slowest first' },
  { value: 'widest', label: 'Widest context' },
];

/** The documented defaults, used when a record arrives without a resilience block. */
const DEFAULT_RESILIENCE: GatewayResilience = {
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
const oauthProvidersWithFlow = new Set([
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
const webCookieProviders = new Set(webSessionProviderIds());

/**
 * The OpenCode server, which `opencode-console`'s free models are served through.
 *
 * Every sentence here comes from the gateway's own answer: what is installed, where, and whether a
 * service answers. The card does not claim an install worked because the button was pressed — it
 * re-reads the status and shows what came back, and a failure shows the gateway's message (which names
 * the step that failed: the download, the unpack, or the binary refusing to start).
 */
function OpencodeRuntimeCard() {
  const [status, setStatus] = useState<GatewayOpencodeRuntime | null>(null);
  const [busy, setBusy] = useState<'install' | 'start' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await getOpencodeRuntime());
      setError(null);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not read the runtime status.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: 'install' | 'start') => {
    setBusy(action);
    setError(null);
    try {
      const next = action === 'install' ? await installOpencodeRuntime() : await startOpencodeRuntime();
      setStatus(next);
      /**
       * A start that lands nothing is reported, because it used to be invisible.
       *
       * The call returns the *current* status, so when nothing came up it set exactly the state the badge was
       * already showing — "installed, not running" before, the same words after — and a person clicking the
       * button saw nothing happen. A refusal is a fact and gets said.
       */
      if (action === 'start' && next.serviceRunning !== true) {
        setError(
          next.message ??
            'The gateway did not report a running service after the start. The gateway log will say what happened.',
        );
      }
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'The gateway refused the request.');
      await load();
    } finally {
      setBusy(null);
    }
  };

  const running = status?.serviceRunning === true;
  return (
    <section className="card mt-5 p-4 sm:p-5" aria-labelledby="opencode-runtime-title">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
        <div className="min-w-0">
          <h2 id="opencode-runtime-title" className="flex items-center gap-2 text-sm font-semibold">
            <Server className="h-4 w-4 text-gold-text" aria-hidden="true" />
            OpenCode runtime
            {status && (
              <span
                className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${running ? 'border-success/25 bg-success/10 text-success' : status.installed ? 'border-line bg-surface text-muted' : badgeTone.bad}`}
              >
                {running ? 'service running' : status.installed ? 'installed, not running' : 'not installed'}
              </span>
            )}
          </h2>
          <p className="muted mt-1 text-xs leading-relaxed">
            The Console serves its <strong>free</strong> models only through OpenCode&rsquo;s own server, so this
            provider needs it locally. Paid models work without it.
          </p>
          {status && (
            <p className="mt-2 break-all font-mono text-[10px] text-muted">
              {status.installed ? status.path : `installs to ${status.installPath}`}
              {status.serviceRunning && status.serviceUrl ? ` · ${status.serviceUrl}` : ''}
              {status.version ? ` · v${status.version}` : ''}
            </p>
          )}
          {status?.message && !error && (
            <p className="mt-2 text-[11px] leading-relaxed text-danger/90" role="alert">
              {status.message}
            </p>
          )}
          {error && (
            <p className="mt-2 text-[11px] leading-relaxed text-danger/90" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {!running && status?.installed && (
            <button
              type="button"
              onClick={() => void run('start')}
              disabled={busy !== null}
              aria-busy={busy === 'start'}
              className="btn-quiet !px-3 !py-2 text-[11px]"
            >
              {busy === 'start' ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Zap className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Start service
            </button>
          )}
          {!status?.installed && (
            <button
              type="button"
              onClick={() => void run('install')}
              disabled={busy !== null || status === null}
              aria-busy={busy === 'install'}
              className="btn-gold !px-3 !py-2 text-[11px]"
            >
              {busy === 'install' ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {busy === 'install' ? 'Downloading…' : 'Install runtime'}
            </button>
          )}
          <button
            type="button"
            onClick={() => void load()}
            disabled={busy !== null}
            aria-label="Re-read the runtime status"
            className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-surface hover:text-gold-text"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
      <p className="muted mt-3 text-[10px] leading-relaxed">
        The download is the official release for this platform (~200 MB). The gateway records the artifact&rsquo;s
        SHA-256 and runs the binary once to prove it starts; nothing is started automatically unless{' '}
        <code className="font-mono">OMNIHILBRAS_OPENCODE_SERVICE</code> says so.
      </p>
    </section>
  );
}

function ResiliencePanel({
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

function AddModelForm({ onAdd, providerId }: { onAdd: (model: string) => void | Promise<void>; providerId: string }) {
  const [model, setModel] = useState('');
  const [adding, setAdding] = useState(false);

  async function submit() {
    const value = model.trim();
    if (!value || adding) return;
    setAdding(true);
    try {
      await onAdd(value);
      setModel('');
    } catch {
      // The page-level callback presents the actionable error and keeps the input for retry.
    } finally {
      setAdding(false);
    }
  }

  const placeholder = providerId === 'openrouter' ? 'e.g. openai/gpt-4.1-mini' : 'e.g. gpt-4.1-mini';
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
      <label className="block flex-1">
        <span className="mono-label mb-2 block">Add custom model ID</span>
        <input
          value={model}
          onChange={(event) => setModel(event.target.value)}
          placeholder={placeholder}
          disabled={adding}
          className="input font-mono !text-xs disabled:cursor-not-allowed disabled:opacity-60"
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void submit();
            }
          }}
        />
      </label>
      <button
        type="button"
        onClick={() => {
          void submit();
        }}
        disabled={!model.trim() || adding}
        aria-busy={adding}
        className="btn-ghost !px-3 !py-2.5 !text-xs disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        {adding ? 'Adding' : 'Add model'}
      </button>
    </div>
  );
}

/**
 * A sign-in tab whose opener is already severed.
 *
 * The tab is opened blank inside the click (browsers allow nothing else), then navigated to the provider once
 * the gateway hands back a URL. Without this line the provider page keeps `window.opener` and can navigate the
 * dashboard tab to a page of its choosing — a phishing surface on an admin console. `rel="noreferrer"` on the
 * fallback links implies the same thing for anchors, but it does nothing for a `window.open`ed WindowProxy.
 */
function openSignInTab(): Window | null {
  const opened = window.open('about:blank', '_blank');
  if (opened) opened.opener = null;
  return opened;
}

export function ProviderDetailContent({
  provider,
  tab = 'overview',
}: {
  provider: ProviderRecord;
  tab?: 'overview' | 'usage';
}) {
  /**
   * The connect dialog's per-provider instructions. A web-session card with no descriptor
   * has no connect path at all, which is deliberate: it is better than a card whose button
   * opens a dialog that cannot describe its own credential.
   */
  const descriptor = webSessionDescriptor(provider.id);
  /**
   * Reads this provider's saved connection.
   *
   * Kept as a named callback because the gateway-restore hook has to be able to run it: a
   * page whose only fetch failed makes no further requests, so it would never learn the
   * gateway came back.
   */
  const loadConnection = useCallback(() => {
    let active = true;
    setConnectionState((current) => (current === 'failed' ? 'loading' : current));
    void listGatewayConnections(AbortSignal.timeout(CONNECTION_LOAD_TIMEOUT_MS), { meta: true })
      .then((connections) => {
        if (!active) return;
        // A provider's own connection wins. A card that deliberately shares another's account names its
        // owner via `connectionProviderId`; that is the fallback when no own account exists yet.
        const ownId = provider.catalogId ?? provider.id;
        const owner = provider.connectionProviderId ?? ownId;
        const own = connections.filter((item) => item.providerId === ownId && item.hasCredential);
        const saved =
          own.length > 0 ? own : connections.filter((item) => item.providerId === owner && item.hasCredential);
        setConnections(saved);
        const savedConnection = saved[0];
        setConnection(savedConnection);
        setConnectionAdded(Boolean(savedConnection));
        setConnectionState('ready');
      })
      .catch(() => {
        if (!active) return;
        // Deliberately *not* `setConnectionAdded(false)`. A read that timed out or was refused
        // says nothing about whether a connection exists, and rendering that as "No connection
        // yet" offered an Add connection button for a provider that was already connected —
        // inviting a second connection, and hiding a working one behind a wrong answer.
        setConnectionState('failed');
      });
    return () => {
      active = false;
    };
  }, [provider.id]);
  /**
   * A catalogued provider with no working connection offers no Connect action. The card says
   * why; repeating it here is what stops a shared page-level control from offering one anyway.
   */
  const planned = provider.status === 'planned';
  const [addOpen, setAddOpen] = useState(false);
  /**
   * The connect dialog opened from the accounts panel's **Add account** button rather than the page's
   * connect button: the sign-in this dialog starts saves a second connection beside the existing ones
   * instead of repairing the first. The gateway decides the target when the sign-in starts, so the
   * flag rides the start request and the ordinary connect path keeps repairing.
   */
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  /** The key dialog was chosen by name on a card that also has a sign-in, so it must not be gated off. */
  const [apiKeyMode, setApiKeyMode] = useState(false);
  /** The method chooser, for a card with two ways in. Neither flow starts until one is picked. */
  const [methodOpen, setMethodOpen] = useState(false);
  const [signInWindow, setSignInWindow] = useState<Window | null>(null);
  /**
   * The account an Edit is updating, if any. Both update paths carry its id: the connect dialog starts
   * the flow against this connection, and the save dialog sends `id` so the gateway rewrites that row
   * instead of minting a second one. Cleared whenever a dialog closes, so "Add connection" can never
   * inherit a stale target and silently overwrite the wrong account.
   */
  const [editingConnection, setEditingConnection] = useState<GatewayConnection | null>(null);
  const [testingConnection, setTestingConnection] = useState(false);
  /** Which row is being probed, so the spinner appears on the row that was clicked and nowhere else. */
  const [probingConnectionId, setProbingConnectionId] = useState<string | null>(null);
  /** Which row's enable/disable call is in flight, for the same reason. */
  const [togglingConnectionId, setTogglingConnectionId] = useState<string | null>(null);
  const [deletingConnectionId, setDeletingConnectionId] = useState<string | null>(null);
  /** Each probed row's own verdict and latency, keyed by connection id. */
  const [connectionProbeResults, setConnectionProbeResults] = useState<
    Record<string, { healthy: boolean; latencyMs?: number }>
  >({});
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [connection, setConnection] = useState<GatewayConnection | undefined>();
  /** Which account the Usage tab is filtered to; undefined means every account of the provider. */
  const [usageConnectionId, setUsageConnectionId] = useState<string | undefined>();
  /**
   * The save dialog's seed for that account, memoized: the dialog reseeds from `initialConnection` when
   * its identity changes, so a fresh object on every render would empty the fields being typed into.
   */
  const editSeed = useMemo(
    () =>
      editingConnection
        ? {
            id: editingConnection.id,
            name: editingConnection.name ?? provider.name,
            endpoint: editingConnection.endpoint ?? provider.endpoint,
            priority: editingConnection.priority ?? 1,
            modelPolicy: (editingConnection.modelPolicy ?? connection?.modelPolicy ?? 'all') as 'free' | 'all',
          }
        : undefined,
    [editingConnection, provider.name, provider.endpoint, connection?.modelPolicy],
  );
  const [connectionHealthy, setConnectionHealthy] = useState(false);
  /**
   * What the last health read established, and whether one has happened yet.
   *
   * `connectionHealthy` alone was a second, thinner copy of the providers page's health — and it was
   * only ever set by pressing **Test provider**. So the two pages described one fact differently
   * about the same provider at the same moment:
   *
   * ```
   * /providers            opencode   Credential check   100%
   * /providers/opencode   opencode   ROUTE HEALTH       Pending
   * ```
   *
   * Both were "correct" about their own state and the page was simply never told. `undefined` now
   * means *not read yet*, which is the answer the old code rendered as "Pending" — a word that claimed
   * a check was in progress when nothing had been asked.
   */
  const [connectionVerified, setConnectionVerified] = useState<'credential' | 'inference' | undefined>(undefined);
  const [connectionPingMs, setConnectionPingMs] = useState<number | undefined>();
  const [connectionAdded, setConnectionAdded] = useState(provider.status !== 'available');
  /** Every signed-in account for this provider, in gateway order. The first is also `connection`. */
  const [connections, setConnections] = useState<GatewayConnection[]>([]);
  /**
   * Start the Usage tab on the first account when one exists, so its allowance is visible without a
   * second click. "All accounts" remains selectable and still hides the per-account allowance.
   */
  useEffect(() => {
    setUsageConnectionId((current) => current ?? (connections[0]?.id as string | undefined));
  }, [connections]);
  /**
   * Whether the connection list has been read at all.
   *
   * `connectionAdded` alone cannot carry this. It is initialised to `false` for an unconnected
   * provider, so a read that is still in flight — or that hung and then failed — is
   * indistinguishable from a provider with no connection. On a loaded machine that request can
   * take a minute, and the page spent that minute saying "Not connected" about a connection
   * that existed. Three states, because the difference is the whole point.
   */
  const [connectionState, setConnectionState] = useState<'loading' | 'ready' | 'failed'>(
    provider.status !== 'available' ? 'ready' : 'loading',
  );
  const [testingModels, setTestingModels] = useState<string[]>([]);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | undefined>();
  const [concurrency, setConcurrency] = useState(4);
  const [modelTests, setModelTests] = useState<Record<string, ModelTestState>>({});
  const [modelTestErrors, setModelTestErrors] = useState<Record<string, string>>({});
  const [modelTestNotes, setModelTestNotes] = useState<Record<string, string>>({});
  const [modelTestLatencies, setModelTestLatencies] = useState<Record<string, number>>({});
  const modelTestAbortRef = useRef<AbortController | null>(null);
  const bulkAbortRef = useRef<AbortController | null>(null);
  const bulkRunRef = useRef(false);
  const scrollAnchorRef = useRef<number | null>(null);
  /**
   * The ids this gateway added by hand, read from the connection.
   *
   * This was `useState<string[]>([])` with **no setter** — permanently empty, so the union below was always
   * just the accounts' own lists and nothing on the page could tell an id the operator typed from one the
   * provider reported. Which is also what made an added id impossible to take back: no list to remove from.
   */
  const customModels = useMemo(() => connection?.customModelIds ?? [], [connection?.customModelIds]);
  const [removingModel, setRemovingModel] = useState<string | null>(null);
  const [filters, setFilters] = useState<ModelFilterState>(defaultModelFilters);
  const { notify } = useToast();
  const [copiedModel, setCopiedModel] = useState<string | null>(null);
  const [routingState, setRoutingState] = useState<GatewayRoutingState | undefined>();
  /**
   * Each account's measured round trip, from the gateway's routing state. A Map rather than a lookup
   * per row so the panel does not walk the whole state once per account.
   */
  const latencyByConnection = useMemo(() => {
    const map = new Map<string, { latencyMs: number; samples: number }>();
    for (const entry of routingState?.connections ?? []) {
      if (entry.latency)
        map.set(entry.connectionId, { latencyMs: entry.latency.latencyMs, samples: entry.latency.samples });
    }
    return map;
  }, [routingState]);
  // Before the read lands, the badge must not assert a credential state it has not checked.
  const meta =
    connectionState === 'ready'
      ? statusMeta(
          connectionAdded
            ? provider.id === 'openrouter' && !connectionHealthy
              ? 'attention'
              : provider.status === 'available'
                ? 'connected'
                : provider.status
            : 'available',
        )
      : unknownStatusMeta(connectionState);

  useEffect(() => {
    // Any provider can have a saved connection, not just the first one that
    // shipped with a flow. Gating this on one id made every other provider
    // report "No connection" on a fresh load, however it was added.
    void loadConnection();
  }, [provider.id]);

  useEffect(() => {
    setUsageConnectionId(connection?.id);
  }, [connection?.id]);

  // Reload when the gateway comes back, for the same reason as the list: a page that failed
  // to load makes no further requests, so nothing else would ever notice the change.
  useGatewayReload(loadConnection, [provider.id]);

  /**
   * Read this provider's health on load, which is what the providers page already does.
   *
   * It used to be read only when someone pressed **Test provider**, so a page opened cold reported
   * "ROUTE HEALTH: Pending" for a connection the providers page was simultaneously showing a live
   * health poll for. Two pages, one fact, two answers, and nothing to reconcile them.
   *
   * The single-provider read is used rather than `/health` for the reason the Test button gives: this
   * page asks about one provider, and waiting for every adapter to be probed made the button look
   * broken. Same reason applies to a page load, which is worse — nobody is watching a button.
   *
   * A failure is swallowed rather than surfaced. Health is already shown on the providers page, and a
   * detail page that replaced its content with an error because a *health* read failed would be worse
   * than one that simply does not know. The connection state, which is what the page is about, has its
   * own error path.
   */
  useEffect(() => {
    let active = true;
    void getGatewayProviderHealth(provider.id)
      .then((health) => {
        if (!active) return;
        if (health.accounts) {
          const readings = Object.fromEntries(
            health.accounts.map((account) => [
              account.connectionId,
              {
                healthy: account.healthy,
                ...(account.latencyMs === undefined ? {} : { latencyMs: account.latencyMs }),
              },
            ]),
          ) as Record<string, { healthy: boolean; latencyMs?: number }>;
          setConnectionProbeResults(readings);
          setConnectionHealthy(health.accounts.some((account) => account.healthy));
          const fastest = health.accounts
            .filter((account) => account.healthy)
            .map((account) => account.latencyMs)
            .filter((value): value is number => typeof value === 'number');
          setConnectionPingMs(fastest.length > 0 ? Math.min(...fastest) : undefined);
        } else {
          setConnectionHealthy(health.status === 'healthy');
          setConnectionPingMs(health.status === 'healthy' ? health.latencyMs : undefined);
        }
        setConnectionVerified(health.verified);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [provider.id]);
  useEffect(
    () => () => {
      modelTestAbortRef.current?.abort();
      bulkAbortRef.current?.abort();
    },
    [],
  );
  useEffect(() => {
    let active = true;
    void getGatewayRoutingState()
      .then((state) => {
        if (active) setRoutingState(state);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [provider.id]);
  useLayoutEffect(() => {
    // A bulk run updates state many times per second. Restoring the anchor on
    // every update would fight the user, so the browser anchors normally there.
    if (bulkRunRef.current) return;
    if (scrollAnchorRef.current !== null) window.scrollTo(0, scrollAnchorRef.current);
  }, [connectionPingMs, modelTestErrors, modelTestLatencies, modelTestNotes, modelTests, testingModels]);

  /**
   * Every model any account of this provider lists.
   *
   * It used to be `connection.modelIds` — one account's catalog, where `connection` is the *first*.
   * A provider that allows several accounts then showed a second account's models as absent, and every
   * model test was spent from the first account because that was the only account the page ever read.
   * The union is what the provider serves; `accountForModel` below decides whose quota pays for it.
   */
  const importedModels = useMemo(() => {
    const accounts = connections.filter((item) => item.hasCredential);
    if (accounts.length === 0) return connection?.modelIds ?? provider.modelList;
    return [...new Set(accounts.flatMap((account) => account.modelIds))];
  }, [connections, connection?.modelIds, provider.modelList]);
  const allModels = useMemo(() => [...new Set([...importedModels, ...customModels])], [customModels, importedModels]);

  /**
   * The account a model test should spend.
   *
   * Prefers an account that lists the model, so a model only account B serves is not tested against
   * account A and reported as broken. Falls back to the first account with a credential, which is the
   * old behaviour and still right when no catalog mentions the model.
   *
   * A **paused** account is never chosen. It cannot serve anything, and pinning it made the test answer
   * "that account is disabled" instead of asking an account that works — the pause is an instruction to
   * the gateway, not a reason for a test to fail.
   */
  function accountForModel(model: string): string | undefined {
    const accounts = connections.filter((item) => item.hasCredential && item.enabled !== false);
    return (
      (accounts.find((item) => item.modelIds.includes(model)) ?? accounts[0])?.id ??
      connections.find((item) => item.hasCredential && item.enabled !== false)?.id
    );
  }

  /**
   * Filters this provider's models. A query matches the whole ID and the part
   * after the vendor prefix, so `claude-sonnet` finds `anthropic/claude-sonnet-5`.
   * A provider can carry hundreds of models, so this is the only practical way
   * to find one.
   */
  const modelMeta: ModelMetaMap = useMemo(() => connection?.modelMeta ?? {}, [connection?.modelMeta]);

  /** Every model with the facets its catalog stated, whether or not a filter is active. */
  const filterableModels = useMemo(
    () =>
      allModels.map((model) => ({
        model,
        facets: modelFacets(modelMeta[model]),
        testState: modelTests[model] ?? 'idle',
        ...(modelTestLatencies[model] === undefined ? {} : { latencyMs: modelTestLatencies[model] }),
      })),
    [allModels, modelMeta, modelTestLatencies, modelTests],
  );

  const availability = useMemo(() => filterAvailability(filterableModels), [filterableModels]);

  /**
   * The result filter is suspended during a bulk run. Applying it would empty the list as
   * each model flipped to "testing", which would take the rows out from under the workers
   * and make progress unreadable.
   */
  const bulkRunning = bulkProgress !== undefined;
  const effectiveFilters = useMemo<ModelFilterState>(
    () => (bulkRunning ? { ...filters, result: 'all' as const } : filters),
    [bulkRunning, filters],
  );

  const visibleModels = useMemo(
    () => applyModelFilters(filterableModels, effectiveFilters),
    [effectiveFilters, filterableModels],
  );

  /** 24 rows per page: the serious catalogs are hundreds of models. */
  const modelPages = usePagedList(visibleModels, 24);

  /** Counts for the result chips, taken after every other filter so they add up. */
  const resultCounts = useMemo(() => {
    const base = applyModelFilters(filterableModels, { ...effectiveFilters, result: 'all' });
    const count = (result: ModelFilterState['result']) =>
      applyModelFilters(filterableModels, { ...effectiveFilters, result }).length;
    return {
      all: base.length,
      untested: count('untested'),
      passed: count('passed'),
      failed: count('failed'),
    };
  }, [effectiveFilters, filterableModels]);

  const testing = testingModels.length > 0;
  /**
   * What this card can actually do. `auth` is the label; `authModes` is the truth when a provider offers
   * more than one way in. Nous Research is the first: a portal device sign-in, and an API key.
   */
  const authModes = provider.authModes ?? (provider.auth === 'OAuth' ? (['oauth'] as const) : (['api-key'] as const));
  const isOauth = authModes.includes('oauth');
  const supportsApiKey = authModes.includes('api-key');
  /**
   * The provider whose sign-in this card uses.
   *
   * Usually the card's own id. For a card that shares another's connection — `clinepass` reads Cline's —
   * there is no sign-in route of its own: the account is the same, so the flow is Cline's, and the one
   * connection it saves is what both cards then read. Sending the dialog to the owner's id is what makes
   * "Add connection" work on the sibling card instead of calling a route that does not exist.
   */
  const signInProviderId = provider.connectionProviderId ?? provider.id;
  /**
   * Whether a sign-in can be *started* for this card.
   *
   * Two ways to be available: the gateway serves a start route for this card's own id, or the card
   * shares a connection with a card that does. A card that is neither is disabled and says so, rather
   * than opening a flow that would fail or, worse, borrow another provider's.
   */
  const oauthFlowAvailable =
    !isOauth || oauthProvidersWithFlow.has(provider.id) || oauthProvidersWithFlow.has(signInProviderId);

  // Browsers only allow window.open inside the click that granted the gesture,
  // so the tab is opened blank here and the dialog navigates it once the
  // gateway hands back the sign-in URL.
  /** The save dialog, for a card that has a key path — including one that also has a sign-in. */
  function openApiKeyConnection() {
    setEditingConnection(null);
    setAddAccountOpen(false);
    setSignInWindow(null);
    setMethodOpen(false);
    setApiKeyMode(true);
    setAddOpen(true);
  }

  /**
   * Starts the sign-in flow.
   *
   * Split out because two things reach it now — a card whose only path is a sign-in, and the chooser on a
   * card that has both. The tab is opened here, inside the click that chose it, because a browser only
   * allows `window.open` from a user gesture and that click is the gesture.
   */
  function beginOauthConnection() {
    setApiKeyMode(false);
    setMethodOpen(false);
    // "Add connection" does what it says: when the provider already holds an account, the sign-in saves a
    // second connection beside it. With none, it is a first connect and the two are the same. The gateway
    // decides the target when the sign-in starts, so the flag rides the start request — an empty body
    // still repairs, which is what old clients send.
    setAddAccountOpen(isOauth && connections.length > 0);
    if (!oauthFlowAvailable) {
      flash(`${provider.name} sign-in is not available yet.`, 'error');
      return;
    }
    // Kiro opens its own tab from the click that picks a method, which is closer to the gesture a popup
    // needs. A card carrying a caution opens none here: its flow waits for the warning to be accepted.
    const opensOnAcknowledge = Boolean(provider.riskNotice) && signInProviderId !== 'kiro';
    setSignInWindow(opensOnAcknowledge || signInProviderId === 'kiro' ? null : openSignInTab());
    setAddOpen(true);
  }

  function openAddConnection() {
    setApiKeyMode(false);
    if (webCookieProviders.has(provider.id)) {
      setSignInWindow(null);
      setAddOpen(true);
      return;
    }
    // Two ways in: ask which, once, before either flow starts. The previous two-button attempt could
    // open both dialogs at once, and picking differently after a device code is on screen is not possible.
    if (isOauth && supportsApiKey) {
      setMethodOpen(true);
      return;
    }
    if (isOauth) {
      beginOauthConnection();
      return;
    }
    openApiKeyConnection();
  }

  /**
   * Repairs the account the row is showing.
   *
   * This called `openAddConnection` — the *Add* path, which sets `addAccount` whenever the provider already
   * holds an account — so reconnecting an existing row signed in and saved a **second** connection beside it.
   * Reported from the field: *"when I click on the account reconnect and log in with the same email it adds a
   * new one"*, and there was no other way out: an OAuth row renders no Edit button, so Reconnect was the only
   * repair path a signed-in account had and it was wired to the one action that duplicates it.
   *
   * Reconnecting is repairing, and the row's id is what the sign-in has to target. `openEditConnection` is the
   * path that already does that — it sets `addAccount` off and passes the row's id to the start request. A web
   * session has no sign-in to target, so it keeps the paste flow it had.
   */
  function reconnectAccount(row: GatewayConnection) {
    if (webCookieProviders.has(provider.id)) {
      openAddConnection();
      return;
    }
    openEditConnection(row);
  }

  /**
   * Updates one account in place.
   *
   * A signed-in account has no credential the dashboard could show or patch, so editing it means
   * signing in again — into **that** connection, which the gateway honours via the id in the start
   * request. An API-key account opens the save dialog, which asks for the new key: the vault never
   * returns an old one, and offering a blank field that "keeps" it would leave a row nobody could
   * prove still works.
   */
  function openEditConnection(row: GatewayConnection) {
    setEditingConnection(row);
    setAddAccountOpen(false);
    // The credential the row actually holds decides how it is edited. The card's `isOauth` is true for
    // every dual-mode provider (`nous`, `opencode`), so branching on it sent an API-key account into a
    // sign-in flow and, with a target id, would replace its key with an OAuth credential.
    const rowIsOauth = row.credentialType === 'oauth';
    setApiKeyMode(!rowIsOauth);
    if (webCookieProviders.has(provider.id)) {
      flash(`${provider.name} accounts are edited by pasting a fresh session.`, 'error');
      setEditingConnection(null);
      return;
    }
    if (rowIsOauth) {
      if (!oauthFlowAvailable) {
        flash(`${provider.name} sign-in is not available yet.`, 'error');
        setEditingConnection(null);
        return;
      }
      // Same popup rule as Add connection: the dialog opens the tab from the click that needs it,
      // except for a card whose warning must be acknowledged first.
      const opensOnAcknowledge = Boolean(provider.riskNotice) && signInProviderId !== 'kiro';
      setSignInWindow(opensOnAcknowledge || signInProviderId === 'kiro' ? null : openSignInTab());
      setAddOpen(true);
      return;
    }
    setSignInWindow(null);
    setAddOpen(true);
  }

  const activeConnectionCount = useMemo(() => connections.filter((item) => item.enabled).length, [connections]);

  const testingSet = useMemo(() => new Set(testingModels), [testingModels]);

  /**
   * Every outcome of an action is a notification, not a strip in the page.
   *
   * Kept as a named function rather than replacing 20 call sites: the *shape* of the call is right —
   * message plus tone — and only the destination changed, from local state to the app's toast viewport.
   */
  function flash(message: string, tone: 'success' | 'error' = 'success') {
    notify(message, tone);
  }

  /**
   * Shared by every OAuth dialog.
   *
   * The gateway is the source of truth for a connection record, so the authoritative one
   * is read back rather than trusting whatever shape the sign-in handed over. A partial
   * record here used to reach the resilience panel and blank the page.
   */
  const handleOauthConnected = useCallback(
    async (saved: GatewayConnection) => {
      // Re-read the whole list, not a single find: an add-account sign-in just landed **beside** the
      // first connection, and the accounts panel only updates when the plural state does. The
      // singular state targets the connection that was just saved.
      const ownId = provider.catalogId ?? provider.id;
      const owner = provider.connectionProviderId ?? ownId;
      const list = await listGatewayConnections(undefined, { meta: true })
        .then((all) => {
          const own = all.filter((item) => item.providerId === ownId && item.hasCredential);
          return own.length > 0 ? own : all.filter((item) => item.providerId === owner && item.hasCredential);
        })
        .catch(() => undefined);
      if (list) setConnections(list);
      const next = list?.find((item) => item.id === saved.id) ?? saved;
      setConnection(next);
      setConnectionAdded(true);
      setConnectionHealthy(false);
      setConnectionVerified(undefined);
      flash(`Signed in to ${next.name} with ${next.modelIds.length} models.`);
      void getGatewayRoutingState()
        .then(setRoutingState)
        .catch(() => undefined);
    },
    [provider.connectionProviderId, provider.catalogId, provider.id],
  );

  async function testConnection(target?: GatewayConnection) {
    if (testingConnection || testing) return;
    scrollAnchorRef.current = window.scrollY;
    setTestingConnection(true);
    try {
      /**
       * A row tests **its own** connection. Without a target this is the page-level button and it asks
       * about the provider, which is the only sensible meaning for a card that may hold several
       * accounts; a row passes its connection and gets that account's credential checked.
       */
      if (target) {
        setProbingConnectionId(target.id);
        try {
          const probe = await probeGatewayConnection(target.id);
          // The reading belongs to the row that was probed: a provider-level number would be the
          // first account's, which is the bug this replaced.
          setConnectionProbeResults((current) => ({
            ...current,
            [target.id]: { healthy: probe.valid, latencyMs: probe.latencyMs },
          }));
          const timing = probe.latencyMs === undefined ? '' : ` in ${probe.latencyMs} ms`;
          const refusal = probe.valid
            ? ''
            : `: ${probe.message ?? probe.hint ?? probe.error ?? 'the provider gave no reason'}`;
          flash(
            `${target.name} ${probe.valid ? 'accepted its credential' : 'was refused'}${timing}${refusal}.`,
            probe.valid ? undefined : 'error',
          );
        } finally {
          setProbingConnectionId(null);
        }
        return;
      }
      /**
       * A provider page can hold more than one account. There is no single provider-level answer in
       * that case — the resolver picks the first — so testing "the provider" once only tested the
       * first connection. Probe every saved connection and keep each row's own result.
       */
      if (connections.length > 1) {
        setProbingConnectionId('all');
        const results = await Promise.all(
          connections.map(async (row) => {
            try {
              const probe = await probeGatewayConnection(row.id);
              return { row, valid: probe.valid, latencyMs: probe.latencyMs };
            } catch (error) {
              return {
                row,
                valid: false,
                latencyMs: undefined,
                message: error instanceof Error ? error.message : 'The connection could not be probed.',
              };
            }
          }),
        );
        setConnectionProbeResults((current) => {
          const next = { ...current };
          for (const result of results)
            next[result.row.id] = {
              healthy: result.valid,
              ...(result.latencyMs === undefined ? {} : { latencyMs: result.latencyMs }),
            };
          return next;
        });
        const failed = results.filter((result) => !result.valid);
        setConnectionHealthy(failed.length === 0);
        setProbingConnectionId(null);
        flash(
          failed.length === 0
            ? `Tested ${results.length} connections; all accepted their credentials.`
            : `${results.length - failed.length} of ${results.length} connections accepted their credentials. Failed: ${failed.map((result) => result.row.name).join(', ')}.`,
          failed.length === 0 ? 'success' : 'error',
        );
        return;
      }
      // This provider, not the whole registry. Reading `/health` here meant waiting for all
      // thirteen adapters to be probed before answering a question about one of them, which
      // on a loaded machine was long enough that the button looked broken.
      const providerHealth = await getGatewayProviderHealth(provider.id, undefined, true);
      const healthy = providerHealth.status === 'healthy';
      setConnectionHealthy(healthy);
      setConnectionVerified(providerHealth.verified);
      setConnectionPingMs(healthy ? providerHealth.latencyMs : undefined);
      if (!healthy) {
        // The provider's own reason, which distinguishes a dead credential from a provider
        // that is up and refusing us. "Not connected to the local gateway" claimed the first
        // when the truth was usually the second.
        throw new Error(providerHealth.message?.trim() || `${provider.name} did not report itself healthy.`);
      }
      const latency = providerHealth.latencyMs === undefined ? '' : ` in ${providerHealth.latencyMs} ms`;
      flash(`${provider.name} provider is healthy${latency}.`);
    } catch (error) {
      flash(error instanceof Error ? error.message : 'The local gateway could not verify this connection.', 'error');
    } finally {
      setTestingConnection(false);
    }
  }

  /**
   * Asks the provider what models it serves now, and saves what it says.
   *
   * A saved model list is a snapshot taken when the connection was made, so it goes stale whenever a
   * provider adds or retires a model. There is no local list to re-read — this is the only way to
   * find out, which is why it is a button rather than something done silently on page load.
   */
  async function refreshModels() {
    if (refreshingModels || !connection?.id) return;
    scrollAnchorRef.current = window.scrollY;
    setRefreshingModels(true);
    try {
      const updated = await refreshGatewayConnectionModels(connection.id);
      setConnection(updated);
      // The list this page renders is the union over **every** account of the provider (`importedModels`),
      // not this one connection's — so updating the singular alone left the page showing what it had before
      // the click. Measured in a browser: the toast read "Updated Coarena models — 20 available." while the
      // Models stat stayed at 19, which is a button the user rightly calls broken. `addModel` below re-reads
      // the list for the same reason, and this is the same step it takes.
      await loadConnection();
      const count = updated.modelIds.length;
      flash(`Updated ${provider.name} models — ${count} available.`);
    } catch (error) {
      flash(
        error instanceof Error ? error.message : `The local gateway could not read ${provider.name} models.`,
        'error',
      );
    } finally {
      setRefreshingModels(false);
    }
  }

  /**
   * Enables or disables one connection from the Connections card.
   *
   * The row is the same account the accounts panel lists, so this is the same route the panel's own
   * button calls — and both take the gateway's answer rather than flipping a local boolean, which is
   * what keeps the two surfaces from disagreeing after one of them is used.
   */
  async function toggleConnectionEnabled(row: GatewayConnection) {
    setTogglingConnectionId(row.id);
    try {
      const updated = await setGatewayConnectionEnabled(row.id, !row.enabled);
      await loadConnection();
      flash(
        updated.enabled
          ? `${updated.name} is enabled — routing can send requests to it again.`
          : `${updated.name} is disabled — it stays saved and takes no traffic.`,
      );
    } catch (error) {
      flash(error instanceof Error ? error.message : `${row.name} could not be changed.`, 'error');
    } finally {
      setTogglingConnectionId(null);
    }
  }

  /**
   * Forgets one account.
   *
   * The switch beside it is the reversible action and stays the obvious one; this is the irreversible
   * one, so it asks first and names the account it is about to forget. The gateway route has existed
   * since the start — what was missing was a way to reach it, which left a mistaken account (or a
   * second account on the wrong provider) removable only by editing the vault by hand.
   */
  async function deleteConnection(row: GatewayConnection) {
    const label = row.email ? `${row.name} (${row.email})` : row.name;
    if (
      !window.confirm(
        `Delete the ${label} account? Its credential is removed from this machine and cannot be recovered. Disable it instead if you only want it out of rotation.`,
      )
    )
      return;
    setDeletingConnectionId(row.id);
    try {
      await deleteGatewayConnection(row.id);
      await loadConnection();
      flash(`${label} was deleted.${connections.length <= 1 ? ' No account is left for this provider.' : ''}`);
    } catch (error) {
      flash(error instanceof Error ? error.message : `${label} could not be deleted.`, 'error');
    } finally {
      setDeletingConnectionId(null);
    }
  }

  async function handleAddConnection(newProvider: NewProvider, apiKey?: string) {
    /**
     * A keyless provider has no key to enter, and the dialog already knows that — it passes no key at all
     * for a card whose `auth` is `'No key'`. This used to be a flat `if (!apiKey) throw`, which is why
     * Ollama could not be connected from this page: the error told the user to *"Enter the Ollama API key"*,
     * an instruction that cannot be followed for a provider that has none.
     */
    const keyless = getProviderById(newProvider.providerId)?.auth === 'No key';
    if (!keyless && !apiKey) throw new Error(`Enter the ${newProvider.name} API key before saving.`);
    if (newProvider.providerId === 'openrouter') {
      if (!apiKey) throw new Error('Enter the OpenRouter API key before saving.');
      const savedConnection = await saveOpenRouterConnection({
        name: newProvider.name,
        apiKey,
        priority: newProvider.priority ?? 1,
        proxyPool: newProvider.proxyPool ?? 'none',
        modelPolicy: newProvider.modelPolicy ?? 'all',
      });
      setConnection(savedConnection);
      setConnectionAdded(true);
      // The page renders rows from `connections`, not from `connection`. Setting only the latter left
      // the Connections card empty after a successful OpenRouter save while the header said
      // "No connection".
      await loadConnection();
      setAddOpen(false);
      setConnectionHealthy(false);
      setConnectionVerified(undefined);
      flash(
        `OpenRouter saved with ${savedConnection.modelIds.length} models (${savedConnection.modelPolicy === 'free' ? 'free import' : 'all import'}).`,
      );
      return;
    }
    // Every other provider is saved through the generic route, which builds an
    // adapter for the endpoint on demand. This used to fall through and only
    // report success: the dialog said "connection added" while nothing was
    // written, so the card looked connected with no credential behind it.
    // "Custom endpoint" is a dashboard card; the gateway's generic wire is `openai-compatible`.
    const gatewayProviderId = newProvider.providerId === 'custom' ? 'openai-compatible' : newProvider.providerId;
    const { connection: savedConnection, duplicate } = await saveGatewayConnectionDetailed(gatewayProviderId, {
      // When the provider already holds a connection, "Add connection" means **add**: a fresh id saves
      // a second connection beside the first instead of overwriting it. An Edit names its own row, so
      // the gateway updates that account and mints nothing. With no connections yet the id is left
      // out and the gateway mints one. An API-key account has no sign-in session, so its rows are
      // managed here and in the accounts panel rather than through a flow.
      ...(newProvider.connectionId
        ? { id: newProvider.connectionId }
        : connections.length > 0
          ? { id: `${gatewayProviderId}-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}` }
          : {}),
      // `credential: 'none'` rather than an empty key: the gateway refuses `''`, so sending it made every
      // keyless save a 400 dressed as a connection.
      ...(keyless ? { credential: 'none' as const } : { apiKey: apiKey! }),
      endpoint: newProvider.endpoint,
      name: newProvider.name,
      priority: newProvider.priority ?? 1,
      proxyPool: newProvider.proxyPool ?? 'none',
      modelPolicy: newProvider.modelPolicy ?? 'all',
    });
    await loadConnection();
    setConnection((current) => (current?.id === savedConnection.id ? savedConnection : current));
    setAddOpen(false);
    setConnectionHealthy(false);
    setConnectionVerified(undefined);
    // The gateway compares a vault-local fingerprint of the key against every account of this provider.
    // A key already saved is not an error and not a second row: it is the same account, and the message
    // names which one instead of claiming it added something.
    flash(
      duplicate === 'identical'
        ? `${savedConnection.name} already holds this key — nothing was added. It is the same account, saved once.`
        : duplicate === 'updated'
          ? `${savedConnection.name} was already signed in; its credential was updated in place.`
          : newProvider.connectionId
            ? `${savedConnection.name} updated — its credential was replaced.`
            : `${savedConnection.name} saved with ${savedConnection.modelIds.length} models.`,
    );
  }

  /**
   * The batch, saved one at a time.
   *
   * This function used to be three lines — `setConnectionAdded(true)`, `setAddOpen(false)`, and a
   * `${newProviders.length} connections added.` notice — with **nothing saved**. It reported a batch of
   * connections from a single sentence, which is the same false success the single path's comment records
   * as fixed two releases earlier, in the same file, one function above.
   *
   * `tests/provider-card-honesty.test.js` exists to stop exactly this and could not see it: that guard reads
   * `ProvidersPage.tsx` only, and this handler lives in `ProviderDetailPage.tsx`. Its own header documents
   * the lesson — *"a guard scoped to the merge cannot see a defect in the non-merge path"* — and then scoped
   * itself to one page. It now reads both.
   */
  async function handleAddConnections(entries: Array<{ provider: NewProvider; key: string }>) {
    const saved: string[] = [];
    const failed: string[] = [];
    for (const { provider: entry, key } of entries) {
      try {
        await handleAddConnection(entry, key);
        saved.push(entry.name);
      } catch (error) {
        failed.push(`${entry.name}: ${error instanceof Error ? error.message : 'the gateway refused it'}`);
      }
    }
    if (failed.length > 0) {
      flash(`${saved.length} of ${entries.length} saved. Not saved — ${failed.join('; ')}`, 'error');
    } else if (saved.length > 0) {
      flash(`${saved.length} ${saved.length === 1 ? 'connection' : 'connections'} saved.`);
    }
  }

  async function addModel(model: string) {
    if (allModels.includes(model)) {
      flash('That model is already in the list.');
      return;
    }
    if (provider.id === 'openrouter' && !connection) {
      const message = 'Connect OpenRouter before adding a model to its saved catalog.';
      flash(message, 'error');
      throw new Error(message);
    }
    let persisted = false;
    // The route is generic (`POST /v1/connections/:id/models`); only OpenRouter used it, so for every
    // other provider the toast said "added to the provider catalog" and the model vanished on reload.
    if (connection) {
      try {
        const updated = await addGatewayConnectionModels(connection.id, [model]);
        setConnection(updated);
        await loadConnection();
        persisted = true;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'The model could not be saved.';
        flash(message, 'error');
        throw error instanceof Error ? error : new Error(message);
      }
    }
    if (!persisted) {
      flash(`No saved connection to attach ${model} to.`, 'error');
      throw new Error('No saved connection.');
    }
    flash(`${model} added to the provider catalog.`);
  }

  /**
   * Forgets a model id this gateway added.
   *
   * The other half of `addModel`, and the reason it was worth a route: an id typed by hand was permanent, so a
   * typo or a retired id stayed in the catalogue for good. The row only offers this for ids in
   * `connection.customModelIds` — a discovered model is the provider's answer, and removing it would be undone
   * by the next "Update models".
   *
   * The list is re-read for the same reason the refresh does it: what the page renders is the union over every
   * account, not this one connection's list.
   */
  async function removeModel(model: string) {
    if (!connection || removingModel) return;
    setRemovingModel(model);
    try {
      await removeGatewayConnectionModels(connection.id, [model]);
      await loadConnection();
      flash(`${model} is no longer in the catalog.`);
    } catch (error) {
      flash(error instanceof Error ? error.message : `${model} could not be removed.`, 'error');
    } finally {
      setRemovingModel(null);
    }
  }

  async function testModel(model: string) {
    if (testing || testingConnection) return;
    scrollAnchorRef.current = window.scrollY;
    const controller = new AbortController();
    modelTestAbortRef.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 30_000);
    setTestingModels([model]);
    try {
      // The account that actually lists this model, so the test spends the quota it is asking about.
      const outcome = await runModelTest(model, controller.signal, accountForModel(model));
      if (!outcome.ok) flash(outcome.message, 'error');
    } finally {
      window.clearTimeout(timeout);
      if (modelTestAbortRef.current === controller) modelTestAbortRef.current = null;
      setTestingModels([]);
    }
  }

  /**
   * One bounded real request, shared by the single-model button and the bulk
   * run so both produce identical results and per-model state.
   *
   * `processId` is the account to spend. It is threaded through rather than read from a shared
   * variable because a bulk run tests several accounts at once, and the result must be filed against
   * the account that produced it.
   */
  async function runModelTest(model: string, signal: AbortSignal, processId?: string) {
    setModelTests((current) => ({ ...current, [model]: 'testing' }));
    setModelTestErrors((current) => omitKey(current, model));
    setModelTestNotes((current) => omitKey(current, model));
    setModelTestLatencies((current) => omitNumberKey(current, model));
    try {
      const result = await testGatewayModel(provider.id, model, {
        signal,
        ...(processId ? { connectionId: processId } : {}),
      });
      setModelTests((current) => ({ ...current, [model]: 'ok' }));
      setModelTestNotes((current) => ({ ...current, [model]: result.note ?? '' }));
      setModelTestLatencies((current) => ({ ...current, [model]: result.latencyMs }));
      // This proves the model answered, not that the credential was accepted. Marking the connection
      // healthy here painted "credential accepted" from an inference test while the credential badge
      // still read "not read yet" — two claims about one thing.
      return { ok: true as const, latencyMs: result.latencyMs, message: '' };
    } catch (error) {
      const message = signal.aborted
        ? 'Model test timed out or was cancelled.'
        : error instanceof Error
          ? error.message
          : 'The model test failed.';
      setModelTests((current) => ({ ...current, [model]: 'error' }));
      setModelTestErrors((current) => ({ ...current, [model]: message }));
      return { ok: false as const, latencyMs: 0, message };
    }
  }

  /**
   * Sends one real request per model through a bounded worker pool, so several
   * models are in flight at once without tripping the provider rate limit.
   * Every model gets the same result a single test would produce.
   */
  async function testAllModels() {
    // Queues what the list shows, so filtering to three models tests three.
    if (testing || testingConnection || visibleModels.length === 0) return;
    scrollAnchorRef.current = window.scrollY;
    bulkRunRef.current = true;
    const controller = new AbortController();
    bulkAbortRef.current = controller;
    // The bulk runner works on ids; the filter list carries facets alongside them.
    const queue = visibleModels.map((entry) => entry.model);
    const total = queue.length;
    const latencies: number[] = [];
    const failures: string[] = [];
    let done = 0;
    setTestingModels(queue);
    setBulkProgress({ done, total });

    const worker = async () => {
      while (queue.length > 0 && !controller.signal.aborted) {
        const model = queue.shift();
        if (model === undefined) return;
        const outcome = await runModelTest(model, controller.signal, accountForModel(model));
        done += 1;
        if (outcome.ok) latencies.push(outcome.latencyMs);
        else failures.push(model);
        setBulkProgress({ done, total });
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()));
      if (controller.signal.aborted) {
        flash(`Stopped after ${done} of ${total} models.`, 'error');
        return;
      }
      const median =
        latencies.length > 0
          ? [...latencies].sort((left, right) => left - right)[Math.floor(latencies.length / 2)]!
          : undefined;
      const latencyText = median === undefined ? '' : ` · median ${median} ms`;
      const failureText = failures.length > 0 ? ` · ${failures.length} failed` : '';
      flash(
        `${latencies.length} of ${total} models healthy${latencyText}${failureText}.`,
        failures.length > 0 ? 'error' : 'success',
      );
    } finally {
      bulkRunRef.current = false;
      if (bulkAbortRef.current === controller) bulkAbortRef.current = null;
      setTestingModels([]);
      setBulkProgress(undefined);
    }
  }

  function stopTesting() {
    modelTestAbortRef.current?.abort();
    bulkAbortRef.current?.abort();
  }

  async function saveStrategy(providerId: string, strategy: GatewayProviderStrategy) {
    try {
      await updateGatewayProviderStrategy(providerId, strategy);
      setRoutingState(await getGatewayRoutingState().catch(() => routingState));
      flash(
        strategy === 'round-robin'
          ? 'Equal-priority accounts now take turns.'
          : strategy === 'fastest'
            ? 'Equal-priority accounts now follow measured speed.'
            : 'Connections now follow priority.',
      );
    } catch (error) {
      flash(error instanceof Error ? error.message : 'The strategy could not be saved.', 'error');
    }
  }

  async function saveResilience(next: GatewayResilience) {
    if (!connection) return;
    try {
      const updated = await updateGatewayConnectionResilience(connection.id, next);
      setConnection(updated);
      setRoutingState(await getGatewayRoutingState().catch(() => routingState));
      flash('Reliability settings saved.');
    } catch (error) {
      flash(error instanceof Error ? error.message : 'The reliability settings could not be saved.', 'error');
    }
  }

  async function copyModel(model: string) {
    if (!(await copyText(model))) return;
    setCopiedModel(model);
    window.setTimeout(() => setCopiedModel(null), 1600);
  }

  return (
    <>
      <div className="mb-6">
        <Link to={dashboardRoutes.providers} className="btn-quiet -ml-2 mb-4 !px-2 !py-1.5 text-xs">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to providers
        </Link>
        <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-start">
          <div className="flex min-w-0 items-start gap-3.5 sm:gap-4">
            <ProviderMark
              logo={provider.logo}
              initial={provider.initial}
              color={provider.color}
              className="h-12 w-12 rounded-xl text-sm"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="truncate text-2xl font-semibold tracking-tight sm:text-3xl">{provider.name}</h2>
                {provider.apiKeysUrl && (
                  <a
                    href={provider.apiKeysUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-0.5 text-xs font-medium text-gold-text hover:underline"
                    title={`Open ${provider.name}’s key page`}
                  >
                    <KeyRound className="h-3 w-3" aria-hidden="true" />
                    API keys
                    <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 font-mono text-[9px] ${meta.className}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                  {meta.label}
                </span>
              </div>
              <p className="muted mt-1 text-sm">{provider.description}</p>
              {provider.freeTier && (
                <p className="mt-2 text-sm text-gold-text">
                  <span className="font-semibold">Free tier: </span>
                  {provider.freeTier}
                </p>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={refreshModels}
              disabled={!connection || refreshingModels}
              title={connection ? 'Ask the provider which models it serves right now' : 'Connect this provider first'}
              className="btn-ghost !px-3 !py-2.5 !text-xs disabled:cursor-not-allowed disabled:opacity-40"
            >
              {refreshingModels ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <ListRestart className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {refreshingModels ? 'Updating' : 'Update models'}
            </button>
            <button
              type="button"
              onClick={() => void testConnection()}
              disabled={testingConnection || testing}
              className="btn-ghost !px-3 !py-2.5 !text-xs"
            >
              {testingConnection ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {testingConnection ? 'Testing' : connections.length > 1 ? 'Test all accounts' : 'Test account'}
            </button>
            <button
              type="button"
              onClick={openAddConnection}
              disabled={!oauthFlowAvailable || planned}
              title={
                planned
                  ? provider.unavailableReason
                  : !oauthFlowAvailable
                    ? `${provider.name} sign-in is not available yet.`
                    : undefined
              }
              className="btn-gold !px-3 !py-2.5 !text-xs disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add account
            </button>
          </div>
        </div>
      </div>
      {provider.riskNotice && (
        <div
          role="note"
          className="mb-5 flex items-start gap-2 rounded-xl border border-[warning]/30 bg-[warning]/10 px-3.5 py-3 text-xs leading-relaxed text-[warning]"
        >
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {provider.riskNotice}
        </div>
      )}
      {/*
        The tab strip. Both tabs are real routes, so the Usage tab can be linked to and survives a reload;
        the active one is marked with `aria-current` and both read their path from `routes.ts`.
      */}
      <div
        className="mb-5 flex w-fit items-center gap-0.5 rounded-lg border border-line bg-bg-soft p-0.5"
        role="tablist"
        aria-label={`${provider.name} sections`}
      >
        <Link
          to={providerRoute(provider.id)}
          role="tab"
          aria-selected={tab === 'overview'}
          aria-current={tab === 'overview' ? 'page' : undefined}
          className={`tab-pill rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${tab === 'overview' ? 'bg-surface text-gold-text shadow-sm' : 'text-muted hover:text-text'}`}
        >
          Overview
        </Link>
        <Link
          to={providerUsageRoute(provider.id)}
          role="tab"
          aria-selected={tab === 'usage'}
          aria-current={tab === 'usage' ? 'page' : undefined}
          className={`tab-pill rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${tab === 'usage' ? 'bg-surface text-gold-text shadow-sm' : 'text-muted hover:text-text'}`}
        >
          Usage
        </Link>
      </div>
      {tab === 'usage' ? (
        /*
          The filter follows the **connection**, not the card. For an ordinary card those are the same id; for
          a card that deliberately shares another account (`connectionProviderId`) the gateway records usage
          under the owner, and filtering by the card would show an empty tab. ClinePass no longer shares —
          it has its own connection — so this is the general rule rather than a workaround for one card.
        */
        <div>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <label htmlFor="usage-account" className="mono-label">
              Account
            </label>
            <select
              id="usage-account"
              value={usageConnectionId ?? ''}
              onChange={(event) => setUsageConnectionId(event.target.value || undefined)}
              className="input !w-auto !py-2 !text-xs"
            >
              <option value="">All accounts</option>
              {connections.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                  {item.email ? ` · ${item.email}` : ''}
                </option>
              ))}
            </select>
          </div>
          <UsageContent
            providerId={connection?.providerId ?? provider.connectionProviderId ?? provider.id}
            connectionId={usageConnectionId}
          />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
            <DetailStat
              label="Accounts"
              value={
                connectionState !== 'ready'
                  ? '—'
                  : // The count, not a hard-coded 1. A provider may hold several accounts since the
                    // `addAccount` sign-in, and this card said "1 active" while the accounts panel below
                    // listed three — the same page disagreeing with itself.
                    //
                    // And "active" means active: once an account can be switched off, counting every row as
                    // active made a paused account indistinguishable from a working one in the first number
                    // a reader sees. Disabled accounts are named separately rather than folded in.
                    activeConnectionCount === 0
                    ? `0 active · ${connections.length} disabled`
                    : activeConnectionCount === connections.length
                      ? `${activeConnectionCount} active`
                      : `${activeConnectionCount} active · ${connections.length - activeConnectionCount} disabled`
              }
              icon={KeyRound}
              tone={connectionAdded && connectionState === 'ready' ? 'green' : 'muted'}
            />
            <DetailStat
              label="Models"
              value={allModels.length > 0 ? String(allModels.length) : '—'}
              icon={Cpu}
              tone="blue"
            />
            <DetailStat
              label="Latency"
              value={
                connectionPingMs === undefined
                  ? connectionHealthy
                    ? 'Checked just now'
                    : provider.latency
                  : `${connectionPingMs} ms`
              }
              icon={Clock3}
              tone="gold"
            />
            {/*
          "Route health" claimed a question about traffic and answered it with a credential poll.
          The label now follows what was actually established, exactly as the providers card does —
          same fact, same wording, two places.
        */}
            <DetailStat
              label={connectionVerified === 'inference' ? 'Route health' : 'Credential check'}
              value={
                connectionVerified === undefined
                  ? connectionAdded
                    ? 'Not read yet'
                    : '—'
                  : connectionHealthy
                    ? '100%'
                    : 'Failed'
              }
              icon={Activity}
              tone={connectionVerified === undefined ? 'muted' : connectionHealthy ? 'green' : 'gold'}
            />
          </div>

          {provider.id === 'opencode-console' && <OpencodeRuntimeCard />}

          <section className="card mt-5 overflow-hidden" aria-labelledby="connections-title">
            <div className="flex flex-col justify-between gap-3 border-b border-line p-4 sm:flex-row sm:items-center sm:p-5">
              <div>
                <h2 id="connections-title" className="text-sm font-semibold">
                  Accounts
                </h2>
                <p className="muted mt-1 text-xs">
                  One row per account. Credentials, endpoint and limits are isolated by account.
                </p>
              </div>
              <span className="rounded-full border border-line bg-bg-soft px-2.5 py-1 font-mono text-[10px] text-muted">
                {connectionState !== 'ready'
                  ? 'Unknown'
                  : connections.length === 0
                    ? 'No account'
                    : connections.length === 1
                      ? '1 account'
                      : `${connections.length} accounts`}
              </span>
            </div>
            <div className="p-4 sm:p-5">
              {connectionAdded ? (
                <div
                  className={`flex flex-col gap-3${connections.length > 5 ? ' max-h-[34rem] overflow-y-auto pr-1' : ''}`}
                  data-account-scroll={connections.length > 5 ? 'true' : undefined}
                >
                  {/* Every connection, not just the first: a provider can hold several accounts, and this
                  card used to render one row while its own header counted two. The first is the one the
                  page's single-connection panels describe; the rest are listed here so nothing is
                  invisible. */}
                  {connections.map((item, index) => (
                    <ConnectionRow
                      key={item.id}
                      provider={provider}
                      connection={item}
                      healthy={connectionProbeResults[item.id]?.healthy ?? (index === 0 ? connectionHealthy : false)}
                      pingMs={
                        connectionProbeResults[item.id]?.latencyMs ?? (index === 0 ? connectionPingMs : undefined)
                      }
                      testing={probingConnectionId === item.id || testing}
                      onTest={() => void testConnection(item)}
                      // Edit targets this row, not "add one": the row a person clicks is the account they
                      // mean, and it used to open the add-a-connection dialog instead.
                      onEdit={
                        isOauth || webCookieProviders.has(provider.id) ? undefined : () => openEditConnection(item)
                      }
                      // A web session is an auth provider too: its credential is a signed-in session, so the
                      // action is "connect again", never "edit". Without this, removing Edit would leave such a
                      // card with no way to repair a credential at all.
                      onReconnect={
                        (isOauth && oauthFlowAvailable) || webCookieProviders.has(provider.id)
                          ? () => reconnectAccount(item)
                          : undefined
                      }
                      onToggleEnabled={() => void toggleConnectionEnabled(item)}
                      togglingEnabled={togglingConnectionId === item.id}
                      onDelete={() => void deleteConnection(item)}
                      deleting={deletingConnectionId === item.id}
                    />
                  ))}
                </div>
              ) : connectionState === 'ready' ? (
                <div className="flex flex-col items-center justify-between gap-4 rounded-xl border border-dashed border-line-strong p-6 text-center sm:flex-row sm:text-left">
                  <div className="flex items-start gap-3">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-gold/25 bg-gold-soft text-gold-text">
                      <Server className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div>
                      <p className="text-sm font-semibold">No account yet</p>
                      <p className="muted mt-1 text-xs">
                        {planned
                          ? provider.unavailableReason
                          : isOauth
                            ? oauthFlowAvailable
                              ? supportsApiKey
                                ? 'Sign in, or use an API key — both connect this provider.'
                                : 'Sign in to finish connecting this provider.'
                              : 'Sign-in for this provider is not available yet.'
                            : 'Add an API key or point OmniHilbras at a local endpoint.'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={openAddConnection}
                    disabled={!oauthFlowAvailable || planned}
                    title={
                      planned
                        ? provider.unavailableReason
                        : !oauthFlowAvailable
                          ? `${provider.name} sign-in is not available yet.`
                          : undefined
                    }
                    className="btn-gold !px-3 !py-2 !text-xs disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Add account <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-between gap-4 rounded-xl border border-dashed border-line-strong p-6 text-center sm:flex-row sm:text-left">
                  <div className="flex items-start gap-3">
                    <span
                      className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-gold/25 bg-gold-soft text-gold-text ${connectionState === 'loading' ? 'animate-pulse' : ''}`}
                    >
                      <Server className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div>
                      <p className="text-sm font-semibold">
                        {connectionState === 'loading' ? 'Checking the gateway' : "Couldn't read the gateway"}
                      </p>
                      <p className="muted mt-1 text-xs">
                        {connectionState === 'loading'
                          ? 'Asking which accounts are saved. This is usually instant.'
                          : `OmniHilbras asked the local gateway which accounts are saved and did not get an answer, so it does not yet know whether ${provider.name} is connected. Nothing has been changed.`}
                      </p>
                    </div>
                  </div>
                  {connectionState === 'failed' && (
                    <button type="button" onClick={loadConnection} className="btn-gold !px-3 !py-2 !text-xs">
                      Try again <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>

          <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.25fr)_minmax(300px,0.75fr)]">
            <section className="card flex min-w-0 flex-col p-4 sm:p-5" aria-labelledby="models-title">
              {/*
            The controls are a toolbar on the right, not a sibling of the title.
            They were `sm:items-start` inside the same flex row as the heading and its two-line
            description, so the group was top-aligned against the first line of text and shrank to its
            content — which put "Test all" wherever the text happened to end rather than at the card's
            edge. `sm:items-end` aligns the group to the baseline of the block, and `sm:shrink-0` stops it
            being squeezed by a long description at intermediate widths.
          */}
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div className="min-w-0">
                  <h2 id="models-title" className="text-sm font-semibold">
                    Available models
                  </h2>
                  <p className="muted mt-1 text-xs">
                    Models currently exposed by this provider route. Test sends one real minimal request.
                    {visibleModels.length !== allModels.length && (
                      <>
                        {' '}
                        Showing {visibleModels.length} of {allModels.length}.
                      </>
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-3 sm:justify-end">
                  {bulkProgress && (
                    <span
                      className="flex items-center gap-1.5 rounded-full border border-gold/25 bg-gold-soft px-2.5 py-1 font-mono text-[10px] text-gold-text"
                      role="status"
                    >
                      <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />
                      {bulkProgress.done}/{bulkProgress.total}
                    </span>
                  )}
                  <label className="flex items-center gap-1.5">
                    <span className="sr-only">Concurrent model tests</span>
                    <select
                      value={concurrency}
                      onChange={(event) => setConcurrency(Number(event.target.value))}
                      disabled={testing}
                      className="input !h-8 !w-auto min-w-[7.25rem] !py-1 !text-[11px]"
                    >
                      {concurrencyOptions.map((option) => (
                        <option key={option} value={option}>
                          {option} at a time
                        </option>
                      ))}
                    </select>
                  </label>
                  {testing ? (
                    <button type="button" onClick={stopTesting} className="btn-ghost !px-3 !py-2 !text-xs">
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                      Stop
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void testAllModels()}
                      disabled={testingConnection || visibleModels.length === 0}
                      className="btn-gold !px-3 !py-2 !text-xs"
                    >
                      <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                      {visibleModels.length !== allModels.length ? `Test ${visibleModels.length} shown` : 'Test all'}
                    </button>
                  )}
                </div>
              </div>
              {/*
            The filter bar. Search on its own row, filters on the next — they were one flex row, so at
            any middling width the five selects wrapped into a ragged column beside the search box and the
            whole block read as broken. A rule separates the controls from the table they filter.
          */}
              <div className="mt-4 rounded-xl border border-line bg-bg-soft/40 p-2.5 sm:p-3">
                <label className="relative block">
                  <span className="sr-only">Search {provider.name} models</span>
                  <Search
                    className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted"
                    aria-hidden="true"
                  />
                  <input
                    value={filters.query}
                    onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value }))}
                    placeholder={`Search ${provider.name} models`}
                    aria-label={`Search ${provider.name} models`}
                    className="input !h-9 !w-full !py-2 !pl-9 !pr-8 !text-xs"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {filters.query && (
                    <button
                      type="button"
                      onClick={() => setFilters((current) => ({ ...current, query: '' }))}
                      aria-label="Clear model search"
                      title="Clear search"
                      className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted transition-colors hover:text-text"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </label>
                <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-line pt-2.5">
                  <span className="muted mr-0.5 hidden shrink-0 text-[10px] font-medium uppercase tracking-wide sm:inline">
                    Filter
                  </span>
                  {/* A filter is only offered when the provider published the field it
                  filters on. Offering one that can never match reads as a broken page. */}
                  {availability.pricing && (
                    <label className="shrink-0">
                      <span className="sr-only">Filter by price</span>
                      <select
                        value={filters.free}
                        onChange={(event) =>
                          setFilters((current) => ({
                            ...current,
                            free: event.target.value as ModelFilterState['free'],
                          }))
                        }
                        aria-label="Filter models by price"
                        className="input !h-9 !py-1.5 !pr-7 !text-[10px]"
                      >
                        <option value="any">Any price</option>
                        <option value="free">Free only</option>
                        <option value="priced">Paid only</option>
                        <option value="unpriced">No price listed</option>
                      </select>
                    </label>
                  )}
                  {availability.modalities && (
                    <label className="shrink-0">
                      <span className="sr-only">Filter by modality</span>
                      <select
                        value={filters.modality}
                        onChange={(event) =>
                          setFilters((current) => ({
                            ...current,
                            modality: event.target.value as ModelFilterState['modality'],
                          }))
                        }
                        aria-label="Filter models by modality"
                        className="input !h-9 !py-1.5 !pr-7 !text-[10px]"
                      >
                        <option value="any">Any modality</option>
                        <option value="image">Accepts image</option>
                        <option value="text">Text only</option>
                      </select>
                    </label>
                  )}
                  {availability.context && (
                    <label className="shrink-0">
                      <span className="sr-only">Filter by context window</span>
                      <select
                        value={filters.minContext}
                        onChange={(event) =>
                          setFilters((current) => ({ ...current, minContext: Number(event.target.value) }))
                        }
                        aria-label="Filter models by minimum context window"
                        className="input !h-9 !py-1.5 !pr-7 !text-[10px]"
                      >
                        {contextOptions.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.value === 0 ? 'Any context' : `${option.label} context`}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <div
                    className="flex shrink-0 overflow-x-auto rounded-lg border border-line bg-bg-soft p-0.5"
                    role="tablist"
                    aria-label="Filter models by test result"
                  >
                    {resultFilterOptions.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        role="tab"
                        aria-selected={filters.result === option.value}
                        onClick={() => setFilters((current) => ({ ...current, result: option.value }))}
                        className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-[10px] font-medium transition-colors ${filters.result === option.value ? 'bg-surface text-gold-text shadow-sm' : 'text-muted hover:text-text'}`}
                      >
                        {option.label}
                        {resultCounts[option.value] > 0 && (
                          <span className="ml-1 font-mono opacity-70">{resultCounts[option.value]}</span>
                        )}
                      </button>
                    ))}
                  </div>
                  <label className="shrink-0">
                    <span className="sr-only">Sort models</span>
                    <select
                      value={filters.sort}
                      onChange={(event) =>
                        setFilters((current) => ({ ...current, sort: event.target.value as ModelFilterState['sort'] }))
                      }
                      aria-label="Sort models"
                      className="input !h-9 !py-1.5 !pr-7 !text-[10px]"
                    >
                      {modelSortOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
              {/*
            Bounded on purpose. `cline` serves 479 models and `kilocode` 381; rendered as one unbounded
            column the card became thousands of pixels tall, so the heading and "Test all" sat far above
            the list you were reading and the page jump-scrolled on every test. A fixed-height scroll
            region keeps the controls in place and the section a predictable size.
          */}
              <div
                key={modelPages.page}
                className="page-swap mt-3 max-h-[min(60vh,32rem)] space-y-2 overflow-y-auto overscroll-contain pr-1 [scrollbar-gutter:stable]"
              >
                {modelPages.visible.length > 0 ? (
                  modelPages.visible.map((entry) => (
                    <ModelRow
                      key={entry.model}
                      model={entry.model}
                      prefix={providerSlug(provider.id)}
                      facets={entry.facets}
                      providerTools={provider.tools}
                      onCopy={() => void copyModel(`${providerSlug(provider.id)}/${entry.model}`)}
                      onTest={() => void testModel(entry.model)}
                      {...(customModels.includes(entry.model)
                        ? { onRemove: () => void removeModel(entry.model), removing: removingModel === entry.model }
                        : {})}
                      testing={testingSet.has(entry.model)}
                      disabled={testing || testingConnection}
                      testState={modelTests[entry.model] ?? 'idle'}
                      testError={modelTestErrors[entry.model]}
                      testLatencyMs={modelTestLatencies[entry.model]}
                      testNote={modelTestNotes[entry.model]}
                    />
                  ))
                ) : (
                  <div className="rounded-xl border border-dashed border-line-strong px-5 py-9 text-center">
                    <Cpu className="mx-auto h-6 w-6 text-muted" aria-hidden="true" />
                    <p className="mt-3 text-sm font-semibold">
                      {filters.query ? 'No matching models' : 'No models discovered'}
                    </p>
                    <p className="muted mt-1 text-xs">
                      {filters.query ? (
                        <>
                          Nothing in {allModels.length} models matches &ldquo;{filters.query.trim()}&rdquo;.
                        </>
                      ) : (
                        'Connect the provider or add a custom model ID below.'
                      )}
                    </p>
                  </div>
                )}
              </div>
              <PaginationBar
                page={modelPages.page}
                totalPages={modelPages.totalPages}
                total={modelPages.total}
                pageSize={modelPages.pageSize}
                onChange={modelPages.setPage}
                label="models"
              />
              <div className="mt-4 border-t border-line pt-5">
                <AddModelForm onAdd={addModel} providerId={provider.id} />
              </div>
              {copiedModel && (
                <p role="status" className="mt-3 flex items-center gap-1.5 text-[11px] text-success">
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  Copied {copiedModel}
                </p>
              )}
            </section>

            <section className="card min-w-0 p-4 sm:p-5" aria-labelledby="policy-title">
              <div className="flex items-center gap-2">
                <span className="grid h-8 w-8 place-items-center rounded-lg border border-gold/25 bg-gold-soft text-gold-text">
                  <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <h2 id="policy-title" className="text-sm font-semibold">
                    Routing policy
                  </h2>
                  <p className="muted mt-0.5 text-xs">How this provider participates.</p>
                </div>
              </div>
              {/*
  Removed 1.46.0: a "Strategy" select offering Balanced/Fastest/Lowest cost/Prefer private, which set
  local state and flashed "Policy changed to X". `strategy` was never sent to the gateway and nothing
  read it — the gateway has no policy, no strategy setting and no rules store, exactly as
  `RoutingPage.tsx` states in its own header comment. So the control did nothing while appearing to
  configure routing, which is the same defect as the 1.37.0 "Live request traces" panel: a plausible
  surface for a capability that does not exist.

  What routing actually does is set the priority on a connection, and that control exists and works.
  */}
              <div className="mt-5 space-y-3 border-t border-line pt-5">
                <div className="flex flex-col gap-0.5 text-xs sm:flex-row sm:items-center sm:justify-between">
                  <span className="muted">Endpoint</span>
                  <button
                    type="button"
                    onClick={() => document.getElementById('endpoint')?.scrollIntoView({ behavior: 'smooth' })}
                    className="min-w-0 max-w-full truncate text-left font-mono text-[10px] text-gold-text hover:underline sm:max-w-[180px]"
                  >
                    {connection?.endpoint ?? provider.endpoint}
                  </button>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="muted">Priority</span>
                  <span className="font-mono text-[10px]">#{connection?.priority ?? 1}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="muted">Catalog</span>
                  <span className="font-mono text-[10px]">
                    {connection?.catalogRefreshedAt
                      ? `refreshed ${formatLastUsed(connection.catalogRefreshedAt)}`
                      : 'not read yet'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="muted">Credentials</span>
                  <span className="flex items-center gap-1.5 font-mono text-[10px] text-success">
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    local only
                  </span>
                </div>
              </div>
              {connection && (
                <ResiliencePanel
                  connection={connection}
                  routingState={routingState}
                  onSave={saveResilience}
                  strategy={routingState?.strategies?.[connection.providerId] ?? 'priority'}
                  onStrategy={(next) => saveStrategy(connection.providerId, next)}
                />
              )}
              <div className="mt-5 rounded-lg border border-gold/20 bg-gold-soft/45 p-3 text-[11px] leading-relaxed text-muted">
                <Sparkles className="mr-1 inline h-3.5 w-3.5 text-gold-text" aria-hidden="true" />
                {provider.id === 'openrouter'
                  ? 'OpenRouter credentials are managed by the local gateway.'
                  : 'Priority, resilience, enabled state and strategy are saved to the local gateway.'}
              </div>
            </section>
          </div>

          <ProviderAccountsPanel
            connections={connections}
            providerName={provider.name}
            onSaved={loadConnection}
            // Not offered for a web-cookie provider: its connection is an exported session, so an "edit"
            // would have to re-paste one — which the connect dialog next to the row already does.
            {...(webCookieProviders.has(provider.id) ? {} : { onEdit: openEditConnection })}
            latencyByConnection={latencyByConnection}
            // Offered only where the connect dialog can carry it: an OAuth flow with a served start route.
            {...(isOauth && oauthFlowAvailable
              ? {
                  onAddAccount: () => {
                    setAddAccountOpen(true);
                    openAddConnection();
                  },
                }
              : {})}
          />

          <section id="endpoint" className="card mt-4 p-3.5 sm:mt-5 sm:p-5">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <div>
                <h2 className="text-sm font-semibold">Endpoint details</h2>
                <p className="muted mt-1 text-xs">The base URL OmniHilbras will use for this provider.</p>
              </div>
              <code className="max-w-full overflow-x-auto rounded-lg border border-line bg-bg-soft px-3 py-2 font-mono text-[11px] text-muted sm:max-w-[420px]">
                {connection?.endpoint ?? provider.endpoint}
              </code>
            </div>
          </section>
        </>
      )}
      {/* Last on the page, after everything that establishes the connection. The point of this
          one is to be reached *after* connecting, so it explains rather than offering a control
          that can only fail — and when a provider is not connected the chat is exactly the
          thing a person wants to be able to skip. */}
      <ProviderPlayground provider={provider} connection={connection} />
      {/* Not for a web-cookie provider: that one connects by pasting an exported session,
          so the API-key modal would open underneath the right one and be the one on top. */}
      {methodOpen && (
        <ConnectionMethodDialog
          providerName={provider.name}
          onSignIn={beginOauthConnection}
          onApiKey={openApiKeyConnection}
          onClose={() => setMethodOpen(false)}
        />
      )}
      <AddProviderModal
        open={addOpen && (!isOauth || apiKeyMode) && !webCookieProviders.has(provider.id)}
        initialProviderId={provider.id}
        initialModelPolicy={connection?.modelPolicy}
        {...(editSeed ? { initialConnection: editSeed } : {})}
        onClose={() => {
          setAddOpen(false);
          setEditingConnection(null);
          setApiKeyMode(false);
          setMethodOpen(false);
        }}
        onSave={handleAddConnection}
        onSaveMany={handleAddConnections}
      />
      {descriptor && addOpen && (
        <WebCookieConnectDialog
          provider={descriptor}
          {...(provider.riskNotice ? { riskNotice: provider.riskNotice } : {})}
          {...(provider.riskSeverity ? { riskSeverity: provider.riskSeverity } : {})}
          onClose={() => {
            setAddOpen(false);
            setAddAccountOpen(false);
            setSignInWindow(null);
            setEditingConnection(null);
            setApiKeyMode(false);
            setMethodOpen(false);
          }}
          onConnected={handleOauthConnected}
          addAccount={addAccountOpen}
        />
      )}{' '}
      {isOauth && oauthFlowAvailable && addOpen && !apiKeyMode && signInProviderId === 'kiro' && (
        <KiroConnectDialog
          providerName={provider.name}
          signInWindow={signInWindow}
          {...(provider.riskNotice ? { riskNotice: provider.riskNotice } : {})}
          onClose={() => {
            setAddOpen(false);
            setAddAccountOpen(false);
            setSignInWindow(null);
            setEditingConnection(null);
            setApiKeyMode(false);
            setMethodOpen(false);
          }}
          onConnected={handleOauthConnected}
          addAccount={addAccountOpen}
          {...(editingConnection ? { targetConnectionId: editingConnection.id } : {})}
        />
      )}
      {isOauth && oauthFlowAvailable && addOpen && !apiKeyMode && signInProviderId !== 'kiro' && (
        <OauthConnectDialog
          // The card's own id unless it deliberately shares an account (`connectionProviderId`). Cline
          // and ClinePass share neither a connection nor a route now, so each starts its own flow.
          providerId={signInProviderId}
          providerName={provider.name}
          {...(provider.riskNotice ? { riskNotice: provider.riskNotice } : {})}
          signInWindow={signInWindow}
          onAcknowledged={() => setSignInWindow(openSignInTab())}
          onClose={() => {
            setAddOpen(false);
            setAddAccountOpen(false);
            setSignInWindow(null);
            setEditingConnection(null);
            setApiKeyMode(false);
            setMethodOpen(false);
          }}
          onConnected={handleOauthConnected}
          addAccount={addAccountOpen}
          {...(editingConnection ? { targetConnectionId: editingConnection.id } : {})}
        />
      )}
    </>
  );
}
