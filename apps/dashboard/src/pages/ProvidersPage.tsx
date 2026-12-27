import type { CSSProperties } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AddProviderModal, isWebSessionProvider, type NewProvider } from '../components/AddProviderModal';
import {
  ProviderCard,
  type ProviderCardMode,
  type ProviderRecord,
  providerGroupOrder,
} from '../components/ProviderCard';
import { useToast } from '../components/Toast';
import { providerCatalog } from '../data/providers';
import {
  type GatewayConnection,
  type GatewayHealth,
  getGatewayHealth,
  listGatewayConnections,
  probeAllGatewayConnections,
  putGatewayConnection,
  saveOpenRouterConnection,
  setGatewayConnectionEnabled,
} from '../lib/gatewayClient';
import { mergeGatewayConnections } from '../lib/providerCards';
import { providerRoute } from '../lib/routes';
import { useGatewayReload } from '../lib/useGatewayStatus';
import { webSessionProviderIds } from '../lib/webSessionProviders';
import { LocalCredentialsNote } from './providers-page/local-credentials-note';
import { ModelSearchResults } from './providers-page/model-search-results';
import { NoticeBanner } from './providers-page/notice-banner';
import { ProvidersPageHeader } from './providers-page/page-header';
import { ProviderGrid } from './providers-page/provider-grid';
import { ProviderToolbar } from './providers-page/provider-toolbar';
import { type Filter, matchesStatus, recordForUnsavedProvider } from './providers-page/providers-page-helpers';
import { ProviderSummaryCards } from './providers-page/summary-cards';

export function ProvidersContent() {
  const navigate = useNavigate();
  const { notify } = useToast();
  const [providers, setProviders] = useState(providerCatalog);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [cardMode, setCardMode] = useState<ProviderCardMode>('simple');
  const [addOpen, setAddOpen] = useState(false);
  const [initialProviderId, setInitialProviderId] = useState<string | undefined>();
  const [initialModelPolicy, setInitialModelPolicy] = useState<'free' | 'all'>();
  const [testingAll, setTestingAll] = useState(false);
  const [gatewayConnections, setGatewayConnections] = useState<GatewayConnection[]>([]);
  /**
   * The last health report, kept so the summary can count from it.
   *
   * `getGatewayHealth()` was already called here on every load and on Test all. Its result went into
   * `mergeGatewayConnections` and was then discarded — so the summary card beside the provider list had
   * no report to read and used the literal `92%`. Held now, and `undefined` until one has been read,
   * which the card renders as `—` rather than a number nobody measured.
   */
  const [healthReport, setHealthReport] = useState<GatewayHealth | undefined>();
  /** False when the gateway answered `/health` without a per-provider list; the summary says so rather than `0 of 0`. */
  const [healthReportComplete, setHealthReportComplete] = useState(true);
  const [notice, setNotice] = useState('');
  const [noticeError, setNoticeError] = useState(false);
  /**
   * One timer for every notice on this page.
   *
   * Seven bare `setTimeout(() => setNotice(''))` calls used to race: the aggregate "N saved" notice from a bulk
   * save was cleared by the child's four-second timer before its own five-second timer had elapsed, and a notice
   * could set state after unmount. `ApiKeysPage` already has this pattern; this page now shares it.
   */
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const showNotice = useCallback((message: string, error = false, ms = 3500) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice(message);
    setNoticeError(error);
    noticeTimer.current = setTimeout(() => {
      setNotice('');
      noticeTimer.current = undefined;
    }, ms);
  }, []);
  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    [],
  );

  /**
   * Connections first, health second.
   *
   * These were awaited together, in the wrong order: `/health` probes every provider and
   * takes around 24 seconds, so the list sat empty for 24 seconds on every load even though
   * `/v1/connections` answers in five milliseconds. The connections are what the page is
   * actually about, so they are set first and the health pass refines them when it lands.
   */
  const load = useCallback(() => {
    let active = true;
    void listGatewayConnections()
      .then((connections) => {
        if (!active) return;
        setGatewayConnections(connections);
        // Rendered against no health data, which merges to connected-or-attention from the
        // credential and enabled flags alone — a truthful intermediate, not a blank page.
        setProviders((current) => mergeGatewayConnections(current, connections));
        return getGatewayHealth()
          .then((health) => {
            if (!active) return;
            // Retained as well as merged, so the summary card counts from the same report the cards
            // were built from. Dropping it here is what left that card showing `—` on every load and
            // only filling in after someone pressed **Test all**.
            /**
             * A health payload without `providers` is *incomplete*, not fatal.
             *
             * The sweep found the whole dashboard unmounting when `/health` answered without that field: every count
             * below reads `healthReport.providers`, and the first `.filter` threw — taking the page, the shell and the
             * navigation with it, because there is one error boundary and it is above all of them. A report whose
             * card list cannot be read is a report about nothing, so it is normalised here and the summary cards say
             * so instead of claiming a measurement.
             */
            const complete = Array.isArray(health.providers);
            const normalized = complete ? health : { ...health, providers: [] };
            setHealthReport(normalized);
            setHealthReportComplete(complete);
            setProviders((current) => mergeGatewayConnections(current, connections, normalized));
          })
          .catch(() => {
            if (!active) return;
            // The connections came back; only the health pass failed. The cards still show the
            // connected-or-attention intermediate, and the operator is told the second half is
            // missing rather than left to read placeholders as measurements.
            notify('Provider health could not be read from the local gateway.', 'error');
          });
      })
      .catch(() => {
        if (!active) return;
        // Every card below renders catalog state when the gateway is unreachable — correct, but
        // silent. The notification is what says the placeholders are placeholders.
        notify('The local gateway did not answer. Cards show catalog state until it does.', 'error');
      });
    return () => {
      active = false;
    };
  }, [notify]);

  useEffect(() => load(), [load]);

  /**
   * Reload when the gateway comes back.
   *
   * A page whose load already failed makes no further requests, so without this the offline
   * message is the last thing the tab ever says — and the only way out is a manual reload,
   * which is the wrong instinct when the fix is "nothing, it already recovered".
   */
  useGatewayReload(load);

  /**
   * Whether a connection is actually saved, kept apart from the merged display
   * status. A saved connection whose health check is failing is still saved, and
   * reporting that as "not connected" hides the credential the operator has.
   */
  const savedProviderIds = useMemo(
    () =>
      new Set(
        gatewayConnections.filter((connection) => connection.hasCredential).map((connection) => connection.providerId),
      ),
    [gatewayConnections],
  );

  const connectedCount = providers.filter((provider) => provider.status === 'connected').length;
  const attentionCount = providers.filter((provider) => provider.status === 'attention').length;
  const availableCount = providers.filter((provider) => provider.status === 'available').length;
  /** Connections whose credential the gateway accepted on the last poll. */
  const credentialCheckedCount =
    healthReport?.providers.filter((provider) => provider.status === 'healthy').length ?? 0;
  const normalizedQuery = query.trim().toLowerCase();

  /**
   * Models are matched on the whole ID and on the part after the vendor prefix,
   * so both `anthropic/claude-sonnet-4.6` and `claude-sonnet` find it. A model
   * only counts for a provider that is actually serving it, which is why this
   * reads the merged catalog rather than a hard-coded list.
   */
  const modelMatches = useMemo(() => {
    if (!normalizedQuery) return new Map<string, { provider: ProviderRecord; models: string[] }>();
    const byProvider = new Map<string, { provider: ProviderRecord; models: string[] }>();
    for (const provider of providers) {
      const models = (provider.modelList ?? []).filter((model) => {
        const id = model.toLowerCase();
        const leaf = id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id;
        return id.includes(normalizedQuery) || leaf.includes(normalizedQuery);
      });
      if (models.length > 0) byProvider.set(provider.id, { provider, models });
    }
    return byProvider;
  }, [normalizedQuery, providers]);

  const totalModelMatches = useMemo(
    () => [...modelMatches.values()].reduce((sum, entry) => sum + entry.models.length, 0),
    [modelMatches],
  );

  const filteredProviders = useMemo(() => {
    return providers.filter((provider) => {
      const matchesQuery =
        !normalizedQuery ||
        `${provider.name} ${provider.description} ${provider.category}`.toLowerCase().includes(normalizedQuery) ||
        // A model hit keeps the provider visible, so the result is actionable.
        modelMatches.has(provider.id);
      return matchesQuery && matchesStatus(provider.status, filter);
    });
  }, [filter, modelMatches, normalizedQuery, providers]);

  /**
   * The two web-session sections are hidden by request; the **group system stays**.
   *
   * This is deliberately a filter over the shared group order, not a rewrite of it: OAuth,
   * Free Tier, API Key and the rest render exactly as before, and the hidden groups' cards are
   * omitted with their headings. Removing the headings alone would have left those cards nowhere
   * to render; deleting the group metadata would have removed a system the user asked to keep.
   */
  /*
   * Every matching card is on this page. Pagination split the catalogue into pages of 24, which meant
   * the provider a person was looking for could be hidden behind a page control; the grid is grouped
   * by category and the page is the overview, so all of it renders.
   */
  const visibleGroups = useMemo(
    () => providerGroupOrder.filter((group) => group !== 'web-cookie' && group !== 'v2-web'),
    [],
  );
  const groupedProviders = useMemo(
    () =>
      visibleGroups
        .map((group) => ({ group, providers: filteredProviders.filter((provider) => provider.group === group) }))
        .filter((entry) => entry.providers.length > 0)
        .filter((group) => group.providers.length > 0),
    [filteredProviders, visibleGroups],
  );

  function openAdd(providerId?: string) {
    // This modal collects an API key. A web-session provider is signed into instead, and an OAuth-only
    // card is *signed into* rather than keyed — the dialog's own provider list says so. Sending either
    // here asked for a credential the provider does not use. Guarded at the function rather than at the
    // one caller, because every path into this modal goes through it.
    if (providerId) {
      const card = providerCatalog.find((item) => item.id === providerId);
      if (isWebSessionProvider(providerId) || card?.auth === 'OAuth' || card?.authModes?.includes('oauth')) {
        navigate(providerRoute(providerId));
        return;
      }
    }
    setInitialProviderId(providerId);
    setInitialModelPolicy(
      providerId
        ? gatewayConnections.find((connection) => connection.providerId === providerId)?.modelPolicy
        : undefined,
    );
    setAddOpen(true);
  }

  async function toggleProvider(provider: ProviderRecord, enabled: boolean) {
    const owner = provider.connectionProviderId ?? provider.catalogId ?? provider.id;
    const connection = gatewayConnections.find((item) => item.providerId === owner);
    if (!connection) {
      showNotice(`${provider.name} has no saved connection to turn ${enabled ? 'on' : 'off'}.`, true, 3000);
      return;
    }
    try {
      const saved = await setGatewayConnectionEnabled(connection.id, enabled);
      setGatewayConnections((current) => current.map((item) => (item.id === saved.id ? saved : item)));
      setProviders((current) => mergeGatewayConnections(current, [saved]));
      showNotice(`${provider.name} ${enabled ? 'enabled' : 'disabled'}.`, false, 2500);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : 'The gateway did not answer.', true, 2500);
    }
  }

  /**
   * Add cards to the local list only, and say they are not connected.
   *
   * This used to be the *whole* save path for every provider except OpenRouter, which is why
   * `recordForNewProvider` claimed `status: 'connected'`, `health: 100` and `lastUsed: 'just now'` for a
   * credential that had never been sent anywhere. That is the 1.34.5 Ollama defect and the 1.36.1
   * `lastUsed` defect, reproduced in a third place, and it survived because both earlier fixes were made
   * in `mergeGatewayConnections` — the function that folds a *reported* connection in. Nothing looked at
   * the path that never had one.
   *
   * It is still used, for the two cases where a card genuinely has no gateway connection yet: a bulk
   * entry the user has not saved, and a provider whose save failed. So the fields must be honest rather
   * than removed: an unsaved card is `available`, not connected, and has never been used.
   */
  function finishAddLocally(added: NewProvider[]) {
    setProviders((current) => [
      ...added.map((provider, index) => recordForUnsavedProvider(provider, index)),
      ...current,
    ]);
    setAddOpen(false);
    setInitialProviderId(undefined);
    setInitialModelPolicy(undefined);
    showNotice(
      `${added.length} ${added.length === 1 ? 'connection was' : 'connections were'} added to the local list. Not saved to the gateway yet.`,
      false,
      4000,
    );
  }

  async function handleSave(newProvider: NewProvider, apiKey?: string) {
    if (newProvider.providerId === 'openrouter') {
      if (!apiKey) throw new Error('Enter the OpenRouter API key before saving.');
      const connection = await saveOpenRouterConnection({
        name: newProvider.name,
        apiKey,
        priority: newProvider.priority ?? 1,
        proxyPool: newProvider.proxyPool ?? 'none',
        modelPolicy: newProvider.modelPolicy ?? 'all',
      });
      // Reload rather than splicing one record in: the page's list, the accounts panel and the
      // provider cards all read the same gateway state, and a local append left the connections card
      // empty after a successful save.
      await load();
      setAddOpen(false);
      setInitialProviderId(undefined);
      setInitialModelPolicy(undefined);
      showNotice(
        `OpenRouter connection saved with ${connection.modelIds.length} models (${connection.modelPolicy === 'free' ? 'free import' : 'all import'}).`,
      );
      return;
    }

    // Every other provider takes the generic route. It used to skip this entirely and call `finishAdd`,
    // which put a card on screen claiming `connected` / `100%` / `just now` and threw the pasted key away.
    // `putGatewayConnection` was already implemented in `gatewayClient.ts` and had no caller: a working
    // save path, unreachable. The card is now built from the connection the gateway *reports back*, which
    // is the only thing that can honestly say whether the credential works.
    // **`credential: 'none'` is the decision this line used to answer with `''`**, which the gateway
    // refuses — so a keyless provider could not be saved from this page either, and the comment that stood
    // here asserted the opposite ("the gateway stores nothing secret for it"). Measured, before the fix:
    // `parseApiKey({ apiKey: '' })` → `apiKey must be a non-empty safe string.` The union in
    // `GatewayConnectionInput` now makes the choice explicit instead of leaving it to be guessed from a
    // comment about what the gateway does with an empty string.
    if (!newProvider.endpoint) throw new Error('Enter the provider endpoint before saving.');
    const card = providerCatalog.find((item) => item.id === newProvider.providerId);
    const keyless = card?.auth === 'No key';
    if (!keyless && !apiKey) throw new Error(`Enter the ${newProvider.name} API key before saving.`);
    // "Custom endpoint" is a dashboard card; the gateway's generic wire is `openai-compatible`.
    const gatewayProviderId = newProvider.providerId === 'custom' ? 'openai-compatible' : newProvider.providerId;
    const connection = await putGatewayConnection(gatewayProviderId, {
      // An explicit id is what makes the Nth entry a new account instead of overwriting the first:
      // omitting it makes the gateway reuse the provider's existing connection. Edit carries its own.
      ...(newProvider.connectionId ? { id: newProvider.connectionId } : {}),
      name: newProvider.name,
      endpoint: newProvider.endpoint,
      ...(keyless ? { credential: 'none' as const } : { apiKey: apiKey! }),
      ...(newProvider.priority ? { priority: newProvider.priority } : {}),
      ...(newProvider.modelPolicy ? { modelPolicy: newProvider.modelPolicy } : {}),
    });
    // Read the gateway back instead of splicing the response into local state. Splicing a `{...base}`
    // card beside an unsaved placeholder produced two nodes with the same React key, and the filter
    // meant to drop the placeholder matched an id shape the placeholder does not use.
    await load();
    setAddOpen(false);
    setInitialProviderId(undefined);
    setInitialModelPolicy(undefined);
    showNotice(`${newProvider.name} connection saved. ${connection.modelIds.length} models available.`, false, 4000);
  }

  async function handleSaveMany(entries: Array<{ provider: NewProvider; key: string }>) {
    // Saved one at a time, and reported honestly. The bulk path used to add every card to the local list
    // at once, so one rejected credential still produced a green card for it.
    //
    // Each entry now brings **its own key**. This loop was already honest, and it still could not save
    // anything: the modal built its entries with `hasKey: true` and no key, so every iteration reached
    // `handleSave` with nothing to send. `tests/bulk-entries.test.js` calls the parser that used to drop it.
    const saved: string[] = [];
    const failed: string[] = [];
    const notSaved: NewProvider[] = [];
    for (const { provider, key } of entries) {
      try {
        // Every entry is its own connection, and each names the id it is creating. Without one the
        // gateway would mint an id per save — correct, but this loop reports the id it believes it
        // saved, so the explicit value keeps the report tied to a row.
        const connectionId =
          provider.connectionId ??
          `${provider.providerId.slice(0, 40)}-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
        await handleSave({ ...provider, connectionId }, key);
        saved.push(provider.name);
      } catch (error) {
        failed.push(`${provider.name}: ${error instanceof Error ? error.message : 'the gateway refused it'}`);
        notSaved.push(provider);
      }
    }
    if (failed.length > 0) {
      finishAddLocally(notSaved);
      showNotice(`${saved.length} saved. ${failed.length} not saved — ${failed.join('; ')}`, true, 5000);
    } else if (saved.length > 0) {
      showNotice(`${saved.length} ${saved.length === 1 ? 'connection was' : 'connections were'} saved.`, false, 5000);
    }
  }

  async function testAll() {
    setTestingAll(true);
    try {
      const { results } = await probeAllGatewayConnections();
      const checkedAt = new Date().toISOString();
      const health: GatewayHealth = {
        service: 'omnihilbras-gateway',
        status: results.every((result) => result.valid) ? 'ok' : 'degraded',
        checkedAt,
        providers: results.map((result) => ({
          providerId: result.providerId,
          status: result.valid ? 'healthy' : 'degraded',
          verified: 'credential' as const,
          latencyMs: result.latencyMs,
          message: result.valid
            ? `Credential accepted · ${result.models ?? 0} models`
            : (result.message ?? result.error ?? 'The credential was refused.'),
          checkedAt: result.checkedAt,
        })),
      };
      setProviders((current) => mergeGatewayConnections(current, gatewayConnections, health));
      setHealthReport(health);
      if (results.length === 0) {
        showNotice('There are no saved connections to test.', false, 4000);
        return;
      }
      const failed = results.filter((result) => !result.valid);
      const healthyCount = results.length - failed.length;
      const names = new Map(providers.map((provider) => [provider.id, provider.name]));
      const failedNames = [...new Set(failed.map((result) => names.get(result.providerId) ?? result.providerId))];
      showNotice(
        failed.length === 0
          ? `${healthyCount} of ${results.length} saved connections accepted their credentials.`
          : `${healthyCount} of ${results.length} accepted; refused: ${failedNames.slice(0, 4).join(', ')}${failedNames.length > 4 ? ` +${failedNames.length - 4}` : ''}.`,
        failed.length > 0,
        7000,
      );
    } catch {
      showNotice('Local gateway unavailable. Start it with pnpm dev:gateway.', true);
    } finally {
      setTestingAll(false);
    }
  }

  function renderProviderCard(provider: ProviderRecord, index = 0) {
    const detailTo = providerRoute(provider.catalogId ?? provider.id);
    const simpleEnabled =
      provider.status === 'connected' &&
      (gatewayConnections.find((connection) => connection.providerId === (provider.connectionProviderId ?? provider.id))
        ?.enabled ??
        true);
    /**
     * A web-session provider is connected on its own page, not from here.
     *
     * `AddProviderModal` collects an API key, and a web-session provider has none — opening
     * it for one asked for a credential the provider does not use, which is how clicking
     * "Connect" on DeepSeek produced a dialog for a different provider entirely. The dialog
     * that knows how to sign in lives on the detail page, so that is where the click goes.
     */
    const onConnect = webSessionProviderIds().includes(provider.catalogId ?? provider.id)
      ? () => navigate(detailTo)
      : () => openAdd(provider.catalogId ?? provider.id);
    // The grid arrives as a wave: the wrapper carries the stagger index, and the card inside fills it.
    return (
      <div key={provider.id} className="rise-in h-full" style={{ '--i': index } as CSSProperties}>
        <ProviderCard
          provider={provider}
          detailTo={detailTo}
          mode={cardMode}
          simpleEnabled={simpleEnabled}
          onToggle={(enabled) => toggleProvider(provider, enabled)}
          onManage={() => navigate(detailTo)}
          onConnect={onConnect}
          testing={testingAll && (provider.status === 'connected' || provider.status === 'attention')}
        />
      </div>
    );
  }

  return (
    <>
      <div id="providers">
        <ProvidersPageHeader testingAll={testingAll} onTestAll={testAll} onAdd={() => openAdd()} />

        <NoticeBanner notice={notice} noticeError={noticeError} />

        {cardMode === 'advanced' && (
          <ProviderSummaryCards
            connectedCount={connectedCount}
            attentionCount={attentionCount}
            availableCount={availableCount}
            healthReport={healthReport}
            healthReportComplete={healthReportComplete}
            credentialCheckedCount={credentialCheckedCount}
          />
        )}

        <section className="mt-5" aria-labelledby="provider-list-title">
          <div className="card overflow-hidden">
            <ProviderToolbar
              query={query}
              normalizedQuery={normalizedQuery}
              filter={filter}
              cardMode={cardMode}
              onQueryChange={setQuery}
              onFilterChange={setFilter}
              onCardModeChange={setCardMode}
            />

            {normalizedQuery && (
              <ModelSearchResults
                query={query}
                totalModelMatches={totalModelMatches}
                modelMatches={modelMatches}
                savedProviderIds={savedProviderIds}
                onOpenProvider={(providerId) => navigate(providerRoute(providerId))}
              />
            )}

            <ProviderGrid
              groupedProviders={groupedProviders}
              cardMode={cardMode}
              normalizedQuery={normalizedQuery}
              query={query}
              renderProviderCard={renderProviderCard}
            />
          </div>
        </section>

        <LocalCredentialsNote />
      </div>

      <AddProviderModal
        open={addOpen}
        initialProviderId={initialProviderId}
        initialModelPolicy={initialModelPolicy}
        onClose={() => {
          setAddOpen(false);
          setInitialProviderId(undefined);
          setInitialModelPolicy(undefined);
        }}
        onSave={handleSave}
        onSaveMany={handleSaveMany}
      />
    </>
  );
}
