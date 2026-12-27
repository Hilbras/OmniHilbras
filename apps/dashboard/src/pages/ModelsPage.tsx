import { Activity, Plus, RefreshCw, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  type GatewayConnection,
  type GatewayRoutingState,
  type GatewayVirtualModel,
  getGatewayRoutingState,
  listGatewayConnections,
  listGatewayVirtualModels,
  removeGatewayVirtualModel,
  saveGatewayVirtualModel,
  testGatewayVirtualModel,
  updateGatewayVirtualModel,
} from '../lib/gatewayClient';
import { useGatewayReload } from '../lib/useGatewayStatus';
import { ModelEditorDialog } from './models/model-editor-dialog';
import { buildVirtualModelInput, validateDraft } from './models/model-payload';
import { ModelsList } from './models/models-list';
import { type Draft, emptyDraft, strategies, toDraft } from './models-draft';

export function ModelsContent() {
  const [models, setModels] = useState<GatewayVirtualModel[]>([]);
  const [connections, setConnections] = useState<GatewayConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string>();
  /**
   * The live routing state, per account: measured latency, failures, ejection and rate-limit waits.
   *
   * It is what makes "why would this target be skipped" answerable before a request fails — the same data the
   * Routing page shows, read here per target. Absent fields stay absent: an unmeasured account says so rather
   * than showing a zero.
   */
  const [routing, setRouting] = useState<GatewayRoutingState>();
  const [testingId, setTestingId] = useState<string>();
  const [probes, setProbes] = useState<Record<string, { ok: boolean; text: string }>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [nextModels, nextConnections, nextRouting] = await Promise.all([
        listGatewayVirtualModels(),
        listGatewayConnections(),
        // A routing read that fails must not take the model list with it: the page still lists and edits
        // combos, it just cannot say how each account is doing.
        getGatewayRoutingState().catch(() => undefined),
      ]);
      setModels(nextModels);
      setConnections(nextConnections);
      setRouting(nextRouting);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The model catalog could not be read.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  useGatewayReload(load, [load]);

  const connectionById = useMemo(
    () => new Map(connections.map((connection) => [connection.id, connection])),
    [connections],
  );

  const openCreate = () => setDraft(emptyDraft(connections));
  const openEdit = (model: GatewayVirtualModel) => setDraft(toDraft(model));

  const save = async () => {
    if (!draft) return;
    const validation = validateDraft(draft);
    if (validation) {
      setError(validation);
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const input = buildVirtualModelInput(draft);
      if (models.some((model) => model.id === draft.id)) await updateGatewayVirtualModel(draft.id, input);
      else await saveGatewayVirtualModel({ id: draft.id, ...input });
      setDraft(null);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The virtual model could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  /**
   * Sends one real turn through the combo and reports which member answered.
   *
   * The page cannot know that itself: the whole point of a combo is that the gateway decides. So this reads
   * the gateway's own `provider`/`connection`/`model` from the reply, and on a refusal shows the refusal
   * instead of a member it guessed.
   */
  const testModel = async (model: GatewayVirtualModel) => {
    setTestingId(model.id);
    setError(undefined);
    setProbes((current) => ({ ...current, [model.id]: { ok: true, text: 'Sending one turn through this combo...' } }));
    try {
      const result = await testGatewayVirtualModel(model.id);
      const account = result.connection
        ? (connectionById.get(result.connection)?.name ?? result.connection)
        : undefined;
      const served = [
        result.provider || 'unknown provider',
        account,
        result.model,
        result.role ? `role ${result.role}` : undefined,
        result.phase ? `phase ${result.phase}` : undefined,
        result.virtualModel ? `via ${result.virtualModel}` : undefined,
      ]
        .filter(Boolean)
        .join(' · ');
      setProbes((current) => ({
        ...current,
        [model.id]: {
          ok: result.ok,
          text: result.ok
            ? `Answered by ${served} in ${result.latencyMs} ms.${result.note ? ` ${result.note}` : ''}`
            : `${served} answered with nothing in ${result.latencyMs} ms. ${result.note ?? ''}`.trim(),
        },
      }));
      // The probe just spent a request: health and the latency ledger have moved.
      await load();
    } catch (cause) {
      setProbes((current) => ({
        ...current,
        [model.id]: { ok: false, text: cause instanceof Error ? cause.message : 'The test failed.' },
      }));
    } finally {
      setTestingId(undefined);
    }
  };

  const toggle = async (model: GatewayVirtualModel) => {
    setBusyId(model.id);
    setError(undefined);
    try {
      await updateGatewayVirtualModel(model.id, {
        enabled: !model.enabled,
        strategy: model.strategy,
        name: model.name,
        targets: model.targets,
      });
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The virtual model could not be changed.');
    } finally {
      setBusyId(undefined);
    }
  };

  const remove = async (model: GatewayVirtualModel) => {
    if (!window.confirm(`Delete ${model.id}?`)) return;
    setBusyId(model.id);
    setError(undefined);
    try {
      await removeGatewayVirtualModel(model.id);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The virtual model could not be deleted.');
    } finally {
      setBusyId(undefined);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:py-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" /> Virtual models
          </p>
          <h1 className="mt-2 text-xl font-semibold tracking-[-0.03em] sm:text-2xl">One id, many accounts.</h1>
          <p className="muted mt-1.5 max-w-2xl text-sm">
            A virtual model starts with <code className="font-mono text-gold-text">oh/</code> and routes to the targets
            below. Disable it to stop using the alias without deleting its targets.
          </p>
          {/* The three strategies, in the page rather than only in a select: which one is set decides what the
              order below means, and the reference project put the same legend above its list. */}
          <dl className="muted mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
            {strategies.map((strategy) => (
              <div key={strategy.value} className="flex items-baseline gap-1.5">
                <dt className="font-semibold text-gold-text">{strategy.label}</dt>
                <dd>{strategy.hint}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void load()} className="btn-ghost !px-3 !py-2 !text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
          <span
            className="muted hidden items-center gap-1 text-[11px] sm:flex"
            title="Test sends one real turn and reports which member answered"
          >
            <Activity className="h-3.5 w-3.5 text-gold-text" aria-hidden="true" />
            {routing
              ? `${routing.connections.filter((entry) => entry.hasCredential && entry.enabled).length} accounts routable`
              : ''}
          </span>
          <button
            type="button"
            onClick={openCreate}
            disabled={connections.length === 0}
            className="btn-gold !px-3 !py-2 !text-xs disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Create model
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs text-danger"
        >
          {error}
        </div>
      )}

      <ModelsList
        loading={loading}
        models={models}
        connections={connections}
        connectionById={connectionById}
        routing={routing}
        busyId={busyId}
        testingId={testingId}
        probes={probes}
        onCreate={openCreate}
        onToggle={(model) => void toggle(model)}
        onTest={(model) => void testModel(model)}
        onEdit={openEdit}
        onRemove={(model) => void remove(model)}
      />

      {draft && (
        <ModelEditorDialog
          draft={draft}
          connections={connections}
          editing={models.some((model) => model.id === draft.id)}
          saving={saving}
          setDraft={setDraft}
          onSave={() => void save()}
        />
      )}
    </div>
  );
}
