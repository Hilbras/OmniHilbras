import { Check, CheckCircle2, ChevronDown, CircleAlert, LoaderCircle, LockKeyhole, ShieldCheck, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { bulkEntryName, parseBulkEntries } from '../lib/bulkEntries';
import { checkConnectionCredential, listGatewayProxyPools } from '../lib/gatewayClient';

// The provider list, the fallback, and the two guards around them live in `lib/providerOptions`.
//
// They were in this file, and that is why the guarantees could only be checked by scraping text out of
// a `.tsx`: the logic was trapped inside a view that imports React and renders a portal, so nothing
// could load it. Nothing here needs a DOM, so it moved, and `tests/provider-options.test.js` now calls
// it — which is how the "never substitute a different vendor" rule is checked as behaviour rather than
// inferred from source.
import {
  customOption,
  isWebSessionProvider,
  type ProviderOption,
  providerOptions,
  resolveProviderOption,
} from '../lib/providerOptions';
import { Dialog } from '../ui/Dialog';
import { Switch } from '../ui/Switch';

export type { ProviderOption };
export { customOption, isWebSessionProvider, providerOptions, resolveProviderOption };

export type NewProvider = {
  providerId: string;
  name: string;
  endpoint: string;
  hasKey: boolean;
  /**
   * The connection this save updates. Present when the dialog was opened by an account row's Edit —
   * the same save then replaces that account's credential instead of adding a new one.
   */
  connectionId?: string;
  priority?: number;
  proxyPool?: string;
  modelPolicy?: 'free' | 'all';
};

type AddMode = 'single' | 'bulk';
type TestState = 'idle' | 'success' | 'error';

type AddProviderModalProps = {
  open: boolean;
  initialProviderId?: string;
  /** The account being edited: its endpoint, name and priority seed the form, and the save targets it. */
  initialConnection?: { id: string; name: string; endpoint: string; priority: number; modelPolicy: 'free' | 'all' };
  initialModelPolicy?: 'free' | 'all';
  onClose: () => void;
  /**
   * Save one connection. The Single tab's path.
   */
  onSave: (provider: NewProvider, apiKey?: string) => void | Promise<void>;
  /**
   * Save a batch. Each entry carries the key from its own line, because `NewProvider` has no field a key
   * could live in — and that is how the bulk path spent its whole life reporting connections it could not
   * make: the key was parsed and dropped, so every save had nothing to send.
   */
  onSaveMany?: (entries: Array<{ provider: NewProvider; key: string }>) => void | Promise<void>;
};

export function AddProviderModal({
  open,
  initialProviderId,
  initialModelPolicy,
  initialConnection,
  onClose,
  onSave,
  onSaveMany,
}: AddProviderModalProps) {
  const checkAbortRef = useRef<AbortController | null>(null);
  const editing = initialConnection !== undefined;
  const [selectedId, setSelectedId] = useState(initialProviderId ?? 'openai');
  const [mode, setMode] = useState<AddMode>('single');
  const [name, setName] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [bulkText, setBulkText] = useState('');
  const [endpoint, setEndpoint] = useState(resolveProviderOption(initialProviderId).defaultEndpoint ?? '');
  const [priority, setPriority] = useState('1');
  const [proxyPool, setProxyPool] = useState('none');
  const [proxyPools, setProxyPools] = useState<Array<{ id: string; name: string; enabled: boolean }>>([]);
  const [importFreeModels, setImportFreeModels] = useState(true);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testState, setTestState] = useState<TestState>('idle');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const option = resolveProviderOption(initialProviderId);
    setSelectedId(option.id);
    setMode('single');
    setName(initialConnection?.name ?? '');
    setApiKey('');
    setBulkText('');
    setEndpoint(initialConnection?.endpoint ?? option.defaultEndpoint ?? '');
    setPriority(String(initialConnection?.priority ?? 1));
    setProxyPool('none');
    setTesting(false);
    setSaving(false);
    setTestState('idle');
    setError('');
  }, [open, initialProviderId, initialConnection]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    // The pool selector was a dead control: it only ever offered "None". Listing the stored pools is
    // what makes the field meaningful now that HTTP(S) pools are applied to provider egress.
    void listGatewayProxyPools()
      .then((records) => {
        if (!active) return;
        setProxyPools(
          records
            .filter((record): record is typeof record & { id: string } => typeof record.id === 'string')
            .map((record) => ({
              id: record.id,
              name: typeof record.name === 'string' && record.name ? record.name : record.id,
              enabled: record.enabled !== false,
            })),
        );
      })
      .catch(() => {
        if (active) setProxyPools([]);
      });
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // Dialog owns focus, scroll lock and Escape; this effect only releases an in-flight check.
    return () => cancelPendingCheck();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setImportFreeModels(initialModelPolicy !== 'all');
  }, [open, initialModelPolicy]);

  if (!open) return null;

  const selected = resolveProviderOption(selectedId);
  const requiresKey = selected.auth !== 'No key';
  const showsProviderSelect = !initialProviderId;
  const showsEndpoint = selected.id === 'custom' || selected.id === 'ollama';
  const hasSingleConnection = Boolean(
    name.trim() && (!requiresKey || apiKey.trim()) && (!showsEndpoint || endpoint.trim()),
  );
  const canSave = mode === 'single' ? hasSingleConnection : Boolean(bulkText.trim());
  // An edit says so: the same form, but the key it asks for replaces one already saved.
  const title = editing
    ? `Update ${selected.name} account`
    : `Add ${selected.name} ${requiresKey ? 'API Key' : 'Connection'}`;

  /**
   * Abandons an in-flight check.
   *
   * It used to clear a timer as well, because there used to be a timer: the 850 ms wait that reported
   * success without asking anyone. With the real request in place, aborting the controller is the whole
   * job — there is nothing pending locally to cancel, and a ref that only ever held a fake delay is a
   * ref that invites the fake delay back.
   */
  function cancelPendingCheck() {
    const controller = checkAbortRef.current;
    checkAbortRef.current = null;
    controller?.abort();
  }

  function selectProvider(id: string) {
    cancelPendingCheck();
    const option = resolveProviderOption(id);
    setSelectedId(option.id);
    if (option.id === 'openrouter') setMode('single');
    setApiKey('');
    setEndpoint(option.defaultEndpoint ?? '');
    setTestState('idle');
    setError('');
  }

  /**
   * Checks the pasted key against the provider, for real.
   *
   * This used to branch: OpenRouter got a real request to the gateway, and **every other provider got
   * an 850 ms timer whose callback called `setTestState('success')`**. No request was made, nothing was
   * verified, and the dialog reported "Key looks valid" for a key that could have been any string at
   * all. It was a mockup's loading animation that outlived the mockup, and it sat in the one place the
   * product promises a credential was checked.
   *
   * The gateway has served `POST /v1/connections/:providerId/check` for every provider since the
   * duplicated OpenRouter-only route was deleted, so there is a real answer to ask for. The endpoint
   * rides along when the card has one, so a self-hosted or proxied provider is checked against the
   * address it will be saved with.
   *
   * The unreachable `mode === 'bulk'` guards are gone with it. The Check button only renders in single
   * mode, so those branches could not run — and leaving a fake-success path in a function called
   * `testConnection` is precisely the hazard being removed.
   */
  async function testConnection() {
    if (requiresKey && !apiKey.trim()) {
      setError('Add an API key before checking this connection.');
      return;
    }
    setError('');
    setTesting(true);
    setTestState('idle');
    const controller = new AbortController();
    checkAbortRef.current = controller;
    try {
      if (requiresKey) {
        await checkConnectionCredential(
          selected.id,
          { apiKey: apiKey.trim(), ...(showsEndpoint && endpoint.trim() ? { endpoint: endpoint.trim() } : {}) },
          controller.signal,
        );
        setTestState('success');
      } else {
        // No key to check — a local runtime such as Ollama has no credential to verify, and the
        // button is not rendered for it. Said plainly rather than reported as a pass.
        setTestState('idle');
        setError(
          'This provider needs no key, so there is nothing to check. Save it and the gateway will confirm the address.',
        );
      }
    } catch (testError) {
      if (!controller.signal.aborted) {
        setTestState('error');
        setError(
          testError instanceof Error ? testError.message : 'The local gateway could not verify this connection.',
        );
      }
    } finally {
      if (checkAbortRef.current === controller) checkAbortRef.current = null;
      setTesting(false);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setError('');
    setSaving(true);
    try {
      if (mode === 'bulk') {
        if (selected.id === 'openrouter')
          throw new Error('OpenRouter connections are saved one at a time. Use Single Add for this provider.');
        if (!requiresKey)
          throw new Error(`${selected.name} needs no key, so there is nothing to add in bulk. Use Single Add.`);
        const entries = parseBulkEntries(bulkText);
        if (entries.length === 0) throw new Error('Add at least one key before saving the batch.');
        /**
         * Each entry carries **its own key**, which is the whole fix here.
         *
         * The entries used to be built with `hasKey: true` and no key at all — the line was parsed for a
         * name and the rest of it was discarded — so the batch could not save anything, in either page. A
         * boolean claiming a key is not a key, and no guard could see the difference because both save
         * handlers took `NewProvider[]` and `NewProvider` has no field a key could live in.
         */
        const batch = entries.map((entry, index) => ({
          provider: {
            providerId: selected.id,
            name: bulkEntryName(entry, name, selected.name, index),
            endpoint: endpoint.trim(),
            hasKey: true,
            priority: Number(priority) || 1,
            proxyPool,
          },
          key: entry.key,
        }));
        if (onSaveMany) await onSaveMany(batch);
        else await onSave(batch[0].provider, batch[0].key);
        return;
      }

      if (!name.trim()) throw new Error('Give this connection a name so you can recognize it later.');
      if (requiresKey && !apiKey.trim()) {
        throw new Error(
          editing
            ? 'Paste the new API key — a saved key is never read back, so an update cannot reuse it.'
            : 'Add an API key before saving this connection.',
        );
      }
      if (showsEndpoint && !endpoint.trim()) throw new Error('Add the local endpoint before saving this connection.');
      await onSave(
        {
          providerId: selected.id,
          name: name.trim(),
          endpoint: endpoint.trim(),
          hasKey: Boolean(apiKey.trim()),
          // Editing an account updates that connection; adding leaves it out and the page mints an id.
          ...(initialConnection ? { connectionId: initialConnection.id } : {}),
          priority: Number(priority) || 1,
          proxyPool,
          ...(selected.id === 'openrouter'
            ? { modelPolicy: importFreeModels ? ('free' as const) : ('all' as const) }
            : {}),
          // The key is handed over for any provider that asks for one. It used to
          // be passed for OpenRouter alone, which is why every other provider
          // reached the page with no key and could not be saved at all.
        },
        requiresKey ? apiKey.trim() : undefined,
      );
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'The connection could not be saved.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy="add-provider-title"
      busy={saving}
      className="!p-0 flex max-h-[calc(100dvh-1.5rem)] max-w-[430px] flex-col overflow-hidden"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-3">
        <h2 id="add-provider-title" className="min-w-0 flex-1 truncate text-sm font-semibold tracking-[-0.01em]">
          {title}
        </h2>
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          aria-label="Close add connection dialog"
          className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted hover:bg-bg-soft hover:text-text disabled:opacity-40"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <form onSubmit={submit} autoComplete="off" className="flex min-h-0 flex-1 flex-col">
        <div className="dashboard-scroll min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <p id="add-provider-description" className="sr-only">
            Add a local provider connection and choose its routing settings.
          </p>
          <div className="mb-5 flex gap-2" role="tablist" aria-label="Connection add mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'single'}
              onClick={() => {
                setMode('single');
                setTestState('idle');
                setError('');
              }}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${mode === 'single' ? 'bg-gold-soft text-gold-text ring-1 ring-gold/30' : 'text-muted hover:bg-bg-soft hover:text-text'}`}
            >
              Single
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'bulk'}
              disabled={editing || selected.id === 'openrouter' || !requiresKey}
              title={!requiresKey ? `${selected.name} needs no key, so there is nothing to add in bulk` : undefined}
              onClick={() => {
                setMode('bulk');
                setTestState('idle');
                setError('');
              }}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${mode === 'bulk' ? 'bg-gold-soft text-gold-text ring-1 ring-gold/30' : 'text-muted hover:bg-bg-soft hover:text-text'}`}
            >
              Bulk Add
            </button>
          </div>

          {mode === 'single' ? (
            <>
              {showsProviderSelect && (
                <label className="mb-4 block">
                  <span className="mb-2 block text-xs font-semibold">Provider</span>
                  <span className="relative block">
                    <select
                      value={selected.id}
                      onChange={(event) => selectProvider(event.target.value)}
                      className="input !h-11 !w-full !appearance-none !rounded-lg !border-line !bg-surface-2 !px-3 !pr-9 !text-sm"
                    >
                      {providerOptions.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.name}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-muted"
                      aria-hidden="true"
                    />
                  </span>
                </label>
              )}

              <label className="block">
                <span className="mb-2 block text-xs font-semibold">Name</span>
                <input
                  id="connection-name"
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                    setError('');
                  }}
                  placeholder="Production Key"
                  autoComplete="off"
                  spellCheck={false}
                  className="input !h-11 !w-full !rounded-lg !border-line !bg-surface-2 !px-3 !text-sm"
                />
              </label>

              {requiresKey && (
                <div className="mt-4">
                  <label className="mb-2 block text-xs font-semibold" htmlFor="connection-api-key">
                    API Key
                  </label>
                  <div className="flex gap-2">
                    <div className="relative min-w-0 flex-1">
                      <LockKeyhole
                        className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted"
                        aria-hidden="true"
                      />
                      <input
                        id="connection-api-key"
                        type="password"
                        value={apiKey}
                        onChange={(event) => {
                          cancelPendingCheck();
                          setApiKey(event.target.value);
                          setTestState('idle');
                          setError('');
                        }}
                        placeholder="Paste a provider key"
                        className="input !h-11 !w-full !rounded-lg !border-line !bg-surface-2 !pl-10 !pr-3 !text-sm"
                        autoComplete="new-password"
                        spellCheck={false}
                        data-1p-ignore="true"
                        data-lpignore="true"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={testConnection}
                      disabled={testing || saving || !apiKey.trim()}
                      className="btn-ghost !h-11 !w-[78px] !rounded-lg !px-2 !text-xs disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {testing ? (
                        <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {testing ? 'Checking' : 'Check'}
                    </button>
                  </div>
                  {testState === 'success' && (
                    <p role="status" className="mt-2 flex items-center gap-1.5 text-[11px] text-success">
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Key verified by the local gateway
                    </p>
                  )}
                </div>
              )}

              {selected.id === 'openrouter' && (
                <div className="mt-4 flex items-center justify-between gap-4 rounded-lg border border-line bg-bg-soft/55 px-3.5 py-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold">Import free models</p>
                    <p className="muted mt-1 text-[11px] leading-relaxed">
                      {importFreeModels
                        ? 'Save will import models with zero prompt and completion pricing.'
                        : 'Save will import all text models available from OpenRouter.'}
                    </p>
                  </div>
                  <Switch
                    checked={importFreeModels}
                    onChange={(next) => setImportFreeModels(next)}
                    label="Import free OpenRouter models"
                    disabled={saving || testing}
                  />
                </div>
              )}

              {showsEndpoint && (
                <label className="mt-4 block">
                  <span className="mb-2 block text-xs font-semibold">Endpoint</span>
                  <input
                    value={endpoint}
                    onChange={(event) => {
                      cancelPendingCheck();
                      setEndpoint(event.target.value);
                      setTestState('idle');
                    }}
                    placeholder="http://localhost:8000/v1"
                    autoComplete="off"
                    spellCheck={false}
                    className="input !h-11 !w-full !rounded-lg !border-line !bg-surface-2 !px-3 !font-mono !text-xs"
                  />
                </label>
              )}

              <div className="mt-4 space-y-4">
                <div>
                  <label className="mb-2 block text-xs font-semibold" htmlFor="connection-priority">
                    Priority
                  </label>
                  <input
                    id="connection-priority"
                    type="number"
                    min={1}
                    step={1}
                    value={priority}
                    onChange={(event) => setPriority(event.target.value)}
                    className="input !h-11 !w-full !rounded-lg !border-line !bg-surface-2 !px-3 !text-sm"
                  />
                </div>
                <div>
                  <label className="mb-2 block text-xs font-semibold" htmlFor="connection-proxy-pool">
                    Proxy Pool
                  </label>
                  <span className="relative block">
                    <select
                      id="connection-proxy-pool"
                      value={proxyPool}
                      onChange={(event) => setProxyPool(event.target.value)}
                      className="input !h-11 !w-full !appearance-none !rounded-lg !border-line !bg-surface-2 !px-3 !pr-9 !text-sm"
                    >
                      <option value="none">None (direct)</option>
                      {proxyPools.map((pool) => (
                        <option key={pool.id} value={pool.id} disabled={!pool.enabled}>
                          {pool.name}
                          {pool.enabled ? '' : ' · disabled'}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-muted"
                      aria-hidden="true"
                    />
                  </span>
                </div>
              </div>

              <p className="mt-3 text-[11px] leading-relaxed text-muted">
                No active proxy pools available. Create one in Proxy Pools first.
              </p>
              <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-muted">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold-text" aria-hidden="true" />
                {requiresKey
                  ? `Where ${selected.name} can prove a candidate key, Check asks the loopback gateway before anything is stored; where it cannot, the gateway says so rather than guessing. Stored keys are encrypted on this machine and never reach browser storage.`
                  : 'This provider needs no key, so nothing is stored for it.'}
              </p>
            </>
          ) : (
            <div>
              {showsProviderSelect && (
                <label className="mb-4 block">
                  <span className="mb-2 block text-xs font-semibold">Provider</span>
                  <span className="relative block">
                    <select
                      value={selected.id}
                      onChange={(event) => selectProvider(event.target.value)}
                      className="input !h-11 !w-full !appearance-none !rounded-lg !border-line !bg-surface-2 !px-3 !pr-9 !text-sm"
                    >
                      {providerOptions.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.name}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-muted"
                      aria-hidden="true"
                    />
                  </span>
                </label>
              )}
              <p className="mt-5 text-xs leading-relaxed text-muted">
                One key per line. Format: <code className="font-mono text-gold-text">name|apiKey</code> or just{' '}
                <code className="font-mono text-gold-text">apiKey</code> (auto-named by index).
              </p>
              <textarea
                id="bulk-api-keys"
                aria-label="API Keys"
                autoComplete="off"
                spellCheck={false}
                value={bulkText}
                onChange={(event) => {
                  setBulkText(event.target.value);
                  setError('');
                }}
                placeholder={'name1|sk-key1\nname2|sk-key2\nsk-key-only-auto-named'}
                rows={8}
                className="input !mt-3 !min-h-[160px] !w-full !resize-y !rounded-lg !border-gold/35 !bg-surface-2 !p-3 !font-mono !text-xs focus:!border-gold/70"
              />
              {showsEndpoint && (
                <label className="mt-4 block">
                  <span className="mb-2 block text-xs font-semibold">Endpoint</span>
                  <input
                    value={endpoint}
                    onChange={(event) => setEndpoint(event.target.value)}
                    placeholder="http://localhost:8000/v1"
                    autoComplete="off"
                    spellCheck={false}
                    className="input !h-11 !w-full !rounded-lg !border-line !bg-surface-2 !px-3 !font-mono !text-xs"
                  />
                  <span className="muted mt-1 block text-[11px]">
                    Every key in the batch is saved against this endpoint.
                  </span>
                </label>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="mt-3 flex items-center gap-1.5 text-[11px] text-danger">
              <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {error}
            </p>
          )}
        </div>

        <div className="flex shrink-0 gap-2 border-t border-line bg-surface px-4 py-3">
          <button
            type="submit"
            disabled={!canSave || testing || saving}
            className="btn-gold !h-10 !flex-1 !rounded-lg !px-3 !text-xs disabled:cursor-not-allowed disabled:opacity-40"
          >
            {saving ? 'Saving' : mode === 'bulk' ? 'Add All Keys' : 'Save'}
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="btn-ghost !h-10 !flex-1 !rounded-lg !px-3 !text-xs disabled:cursor-not-allowed disabled:opacity-40"
          >
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}
