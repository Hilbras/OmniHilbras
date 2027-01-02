import {
  applyModelFilters,
  defaultModelFilters,
  filterAvailability,
  type ModelFilterState,
  type ModelMetaMap,
  modelFacets,
} from '@omnihilbras/kernel-api/public';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ProviderRecord } from '../../components/ProviderCard';
import { copyText } from '../../lib/copyText';
import {
  addGatewayConnectionModels,
  type GatewayConnection,
  type GatewayModelCooling,
  getModelAvailability,
  removeGatewayConnectionModels,
  testGatewayModel,
} from '../../lib/gatewayClient';
import { usePagedList } from '../../lib/usePagedList';
import { omitKey, omitNumberKey } from './model-row';
import type { ModelTestState } from './primitives';
import type { ProviderConnectionsState } from './use-provider-connections';

export function useProviderModels({
  provider,
  connection,
  connections,
  setConnection,
  loadConnection,
  testingConnection,
  flash,
  scrollAnchorRef,
  connectionPingMs,
}: {
  provider: ProviderRecord;
  connection: GatewayConnection | undefined;
  connections: GatewayConnection[];
  setConnection: ProviderConnectionsState['setConnection'];
  loadConnection: ProviderConnectionsState['loadConnection'];
  testingConnection: boolean;
  flash: (message: string, tone?: 'success' | 'error') => void;
  scrollAnchorRef: { current: number | null };
  connectionPingMs: number | undefined;
}) {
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
  const [copiedModel, setCopiedModel] = useState<string | null>(null);

  useEffect(
    () => () => {
      modelTestAbortRef.current?.abort();
      bulkAbortRef.current?.abort();
    },
    [],
  );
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
   * Models cooling down on the gateway (a degraded cluster or an account cooldown). Fetched once
   * when the page opens, so a row can show why a turn would skip it instead of the user
   * discovering it on the next request.
   */
  const [coolingModels, setCoolingModels] = useState<Record<string, GatewayModelCooling>>({});
  useEffect(() => {
    let cancelled = false;
    void getModelAvailability()
      .then((rows) => {
        if (cancelled) return;
        setCoolingModels(Object.fromEntries(rows.map((row) => [row.model, row])));
      })
      .catch(() => {
        // Availability is advisory; a failed read leaves the badges off.
      });
    return () => {
      cancelled = true;
    };
  }, []);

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

  const testingSet = useMemo(() => new Set(testingModels), [testingModels]);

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
    // Slow reasoning models (qwen on NVIDIA ~55 s) need more than a fixed 30 s; scale with the
    // model's last measured latency when we have one, with a 60 s floor.
    const lastLatency = modelTestLatencies[model];
    const timeoutMs = Math.max(60_000, (lastLatency ?? 0) * 2);
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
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

  async function copyModel(model: string) {
    if (!(await copyText(model))) return;
    setCopiedModel(model);
    window.setTimeout(() => setCopiedModel(null), 1600);
  }

  return {
    testingModels,
    testingSet,
    testing,
    bulkProgress,
    concurrency,
    setConcurrency,
    modelTests,
    modelTestErrors,
    modelTestNotes,
    modelTestLatencies,
    customModels,
    removingModel,
    filters,
    setFilters,
    copiedModel,
    allModels,
    visibleModels,
    modelPages,
    availability,
    coolingModels,
    resultCounts,
    addModel,
    removeModel,
    testModel,
    testAllModels,
    stopTesting,
    copyModel,
  };
}

export type ProviderModelsState = ReturnType<typeof useProviderModels>;
