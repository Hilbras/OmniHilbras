import { Check, CircleAlert, KeyRound, Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ClientSetupCard } from '../components/keys/ClientSetupCard';
import { CreatedKeyDialog } from '../components/keys/CreatedKeyDialog';
import { CreateKeyDialog } from '../components/keys/CreateKeyDialog';
import { EnforcementCard } from '../components/keys/EnforcementCard';
import { KeyRow } from '../components/keys/KeyRow';
import { KeysHeader } from '../components/keys/KeysHeader';
import { LimitsDialog } from '../components/keys/LimitsDialog';
import { SecretsNotice } from '../components/keys/SecretsNotice';
import type { KeyRole, KeySpend } from '../components/keys/types';
import {
  createGatewayApiKey,
  type GatewayApiKey,
  getGatewaySpend,
  listGatewayApiKeys,
  removeGatewayApiKey,
  renameGatewayApiKey,
  setGatewayApiKeyEnabled,
  setGatewayApiKeyLimits,
  setGatewayApiKeyRole,
  setGatewayRequireApiKey,
} from '../lib/gatewayClient';
import { useGatewayReload } from '../lib/useGatewayStatus';
import { badgeTone } from '../ui/primitives';
import { TableSkeleton } from '../ui/Skeleton';

export function ApiKeysContent() {
  const [keys, setKeys] = useState<GatewayApiKey[]>([]);
  // `null` is "the gateway has not said", and it is not the same as `false`.
  // It used to start at `true`, so the switch claimed enforcement was on before anything had been read — and,
  // because the switch was only disabled while saving, an operator could flip a setting the page had guessed at.
  // On a gateway where enforcement was actually off, that turned "off" into a no-op that reported success.
  const [requireApiKey, setRequireApiKey] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [noticeError, setNoticeError] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createdKey, setCreatedKey] = useState<{ name: string; key: string } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  // Renaming is inline because it changes one field: a dialog for it would be a form over a string the row already
  // shows, and the row is where the operator is looking when the name turns out to be wrong.
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  // A key with no limit is the case a leaked key makes expensive, so the control to set one sits on the row rather
  // than behind a settings page.
  const [limitsFor, setLimitsFor] = useState<GatewayApiKey | null>(null);
  const [rpmDraft, setRpmDraft] = useState('');
  const [expiryDraft, setExpiryDraft] = useState('');
  const [tpmDraft, setTpmDraft] = useState('');
  const [budgetDraft, setBudgetDraft] = useState('');
  const [budgetPeriodDraft, setBudgetPeriodDraft] = useState<'day' | 'week' | 'month' | 'total'>('month');
  const [modelsDraft, setModelsDraft] = useState('');
  const [spends, setSpends] = useState<Record<string, KeySpend>>({});
  const [savingLimits, setSavingLimits] = useState(false);
  const [busyKeyId, setBusyKeyId] = useState<string | null>(null);
  /** Whether the key list has been read. `keys: []` before a read is not "there are no keys". */
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const result = await listGatewayApiKeys(signal);
      setKeys(result.keys);
      setRequireApiKey(result.requireApiKey);
      setLoaded(true);
      // Spend is read from the ledger rather than derived from the bounded usage list; one request per
      // key is honest about that difference, and a failure leaves the badge absent rather than zero.
      const spendEntries = await Promise.all(
        result.keys.map(async (key) => {
          try {
            const spend = await getGatewaySpend(key.id, 'month', signal);
            return [
              key.id,
              {
                usd: spend.spend?.usd ?? 0,
                ...(spend.status?.remainingUsd === undefined ? {} : { remainingUsd: spend.status.remainingUsd }),
                requests: spend.spend?.requests ?? 0,
              },
            ] as const;
          } catch {
            return undefined;
          }
        }),
      );
      setSpends(
        Object.fromEntries(spendEntries.filter((entry): entry is readonly [string, KeySpend] => entry !== undefined)),
      );
    } catch (error) {
      if (signal?.aborted) return;
      setNoticeError(true);
      setNotice(error instanceof Error ? error.message : 'The gateway could not be reached.');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  useGatewayReload(load);

  const noticeTimer = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current);
    },
    [],
  );

  /**
   * Show a notice for a moment, and never longer than its own moment.
   *
   * The timer used to be left running. Two notices within 3.2 s meant the first one's timer cleared the second one
   * early, and a notice set just before a navigation cleared state on an unmounted page.
   */
  function flash(message: string, tone: 'success' | 'error' = 'success') {
    setNotice(message);
    setNoticeError(tone === 'error');
    if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 3200);
  }

  async function toggleEnforcement(next: boolean) {
    if (saving || requireApiKey === null) return;
    setSaving(true);
    const previous = requireApiKey;
    setRequireApiKey(next);
    try {
      await setGatewayRequireApiKey(next);
      flash(next ? 'API keys are now required for gateway clients.' : 'API key enforcement is off.');
    } catch (error) {
      setRequireApiKey(previous);
      flash(error instanceof Error ? error.message : 'The enforcement setting could not be saved.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function createKey() {
    if (creating) return;
    setCreating(true);
    try {
      const result = await createGatewayApiKey(newKeyName.trim());
      setCreateOpen(false);
      setNewKeyName('');
      setCreatedKey({ name: result.apiKey.name, key: result.key });
      await load();
    } catch (error) {
      flash(error instanceof Error ? error.message : 'The API key could not be created.', 'error');
    } finally {
      setCreating(false);
    }
  }

  async function toggleKey(apiKey: GatewayApiKey, enabled: boolean) {
    if (busyKeyId) return;
    setBusyKeyId(apiKey.id);
    try {
      const updated = await setGatewayApiKeyEnabled(apiKey.id, enabled);
      setKeys((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      flash(`${apiKey.name} ${enabled ? 'resumed' : 'paused'}.`);
    } catch (error) {
      flash(error instanceof Error ? error.message : 'The API key could not be updated.', 'error');
    } finally {
      setBusyKeyId(null);
    }
  }

  async function changeRole(apiKey: GatewayApiKey, role: KeyRole) {
    if (busyKeyId || (apiKey.role ?? 'operator') === role) return;
    setBusyKeyId(apiKey.id);
    try {
      const updated = await setGatewayApiKeyRole(apiKey.id, role);
      setKeys((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      flash(
        role === 'owner'
          ? `${apiKey.name} is now an owner key (full control).`
          : role === 'viewer'
            ? `${apiKey.name} is now a read-only viewer.`
            : `${apiKey.name} is now an operator key (inference).`,
      );
    } catch (error) {
      flash(error instanceof Error ? error.message : 'The key role could not be changed.', 'error');
    } finally {
      setBusyKeyId(null);
    }
  }

  async function deleteKey(apiKey: GatewayApiKey) {
    if (busyKeyId) return;
    setBusyKeyId(apiKey.id);
    try {
      await removeGatewayApiKey(apiKey.id);
      setKeys((current) => current.filter((item) => item.id !== apiKey.id));
      setPendingDelete(null);
      flash(`${apiKey.name} deleted.`);
    } catch (error) {
      flash(error instanceof Error ? error.message : 'The API key could not be deleted.', 'error');
    } finally {
      setBusyKeyId(null);
    }
  }

  async function renameKey(apiKey: GatewayApiKey) {
    const name = renameDraft.trim();
    if (busyKeyId || !name || name === apiKey.name) {
      setRenamingId(null);
      return;
    }
    setBusyKeyId(apiKey.id);
    try {
      const updated = await renameGatewayApiKey(apiKey.id, name);
      setKeys((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setRenamingId(null);
      flash(`${apiKey.name} is now “${updated.name}”.`);
    } catch (error) {
      flash(error instanceof Error ? error.message : 'The API key could not be renamed.', 'error');
    } finally {
      setBusyKeyId(null);
    }
  }

  function openLimits(apiKey: GatewayApiKey) {
    setLimitsFor(apiKey);
    setRpmDraft(apiKey.rpm === undefined ? '' : String(apiKey.rpm));
    // `datetime-local` wants `YYYY-MM-DDTHH:mm`; the stored value is an ISO instant.
    setExpiryDraft(apiKey.expiresAt === undefined ? '' : new Date(apiKey.expiresAt).toISOString().slice(0, 16));
    setTpmDraft(apiKey.tpm === undefined ? '' : String(apiKey.tpm));
    setBudgetDraft(apiKey.budget?.usd === undefined ? '' : String(apiKey.budget.usd));
    setBudgetPeriodDraft(apiKey.budget?.period ?? 'month');
    setModelsDraft(apiKey.allowedModels?.join(', ') ?? '');
  }

  async function saveLimits() {
    if (!limitsFor || savingLimits) return;
    setSavingLimits(true);
    try {
      // Two PATCHes because the gateway accepts one intent per request, and clear-the-limit is `null`, not empty.
      const rpm = rpmDraft.trim() === '' ? null : Number(rpmDraft);
      await setGatewayApiKeyLimits(limitsFor.id, {
        rpm: rpm !== null && Number.isFinite(rpm) && rpm > 0 ? Math.floor(rpm) : null,
      });
      const expiresAt = expiryDraft.trim() === '' ? null : new Date(expiryDraft).toISOString();
      await setGatewayApiKeyLimits(limitsFor.id, { expiresAt });
      const tpm = tpmDraft.trim() === '' ? null : Number(tpmDraft);
      await setGatewayApiKeyLimits(limitsFor.id, {
        tpm: tpm !== null && Number.isFinite(tpm) && tpm > 0 ? Math.floor(tpm) : null,
      });
      const usd = budgetDraft.trim() === '' ? null : Number(budgetDraft);
      await setGatewayApiKeyLimits(limitsFor.id, {
        budget: usd !== null && Number.isFinite(usd) && usd > 0 ? { usd, period: budgetPeriodDraft } : null,
      });
      const models = modelsDraft
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
      const final = await setGatewayApiKeyLimits(limitsFor.id, { allowedModels: models.length > 0 ? models : null });
      setKeys((current) => current.map((item) => (item.id === final.id ? final : item)));
      setLimitsFor(null);
      flash(`Limits saved for ${final.name}.`);
    } catch (error) {
      flash(error instanceof Error ? error.message : 'The limits could not be saved.', 'error');
    } finally {
      setSavingLimits(false);
    }
  }

  const activeCount = keys.filter((key) => key.enabled).length;

  return (
    <div>
      <KeysHeader loading={loading} onRefresh={() => void load()} onCreate={() => setCreateOpen(true)} />

      <div className="mb-5 min-h-[3.25rem]" aria-live="polite">
        {notice && (
          <div
            role={noticeError ? 'alert' : 'status'}
            className={`flex items-center gap-2 rounded-xl border px-3.5 py-3 text-xs ${noticeError ? badgeTone.bad : 'border-success/25 bg-success/10 text-success'}`}
          >
            {noticeError ? (
              <CircleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            {notice}
          </div>
        )}
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section className="card overflow-hidden" aria-labelledby="keys-title">
          <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
            <div>
              <h2 id="keys-title" className="flex items-center gap-2 text-sm font-semibold">
                <KeyRound className="h-4 w-4 text-gold-text" aria-hidden="true" />
                API keys
              </h2>
              <p className="muted mt-1 text-xs">
                {loading
                  ? 'Loading keys…'
                  : `${activeCount} active of ${keys.length} ${keys.length === 1 ? 'key' : 'keys'}`}
              </p>
              <p className="muted mt-1 text-xs">
                Owner controls the workspace; operator runs inference; viewer is read-only.
              </p>
            </div>
          </div>

          {loading && !loaded ? (
            <TableSkeleton rows={5} />
          ) : !loaded ? (
            <div className="px-5 py-12 text-center" role="status">
              <KeyRound className="mx-auto h-6 w-6 text-muted" aria-hidden="true" />
              <p className="mt-4 text-sm font-semibold">Keys could not be read</p>
              <p className="muted mt-1 text-xs">Nothing is claimed about enforcement until the gateway answers.</p>
            </div>
          ) : keys.length === 0 ? (
            <div className="px-5 py-12 text-center">
              <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl border border-gold/25 bg-gold-soft text-gold-text">
                <KeyRound className="h-6 w-6" aria-hidden="true" />
              </span>
              <p className="mt-4 text-sm font-semibold">No API keys yet</p>
              <p className="muted mt-1 text-xs">
                Create your first key so CLI tools and IDE extensions can call the gateway.
              </p>
              <button type="button" onClick={() => setCreateOpen(true)} className="btn-gold mt-4 !px-3 !py-2 !text-xs">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Create key
              </button>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {keys.map((apiKey) => (
                <KeyRow
                  key={apiKey.id}
                  apiKey={apiKey}
                  spend={spends[apiKey.id]}
                  busyKeyId={busyKeyId}
                  renaming={renamingId === apiKey.id}
                  renameDraft={renameDraft}
                  pendingDelete={pendingDelete === apiKey.id}
                  onRenameDraftChange={setRenameDraft}
                  onRenameStart={() => {
                    setRenamingId(apiKey.id);
                    setRenameDraft(apiKey.name);
                  }}
                  onRenameCancel={() => setRenamingId(null)}
                  onRenameSave={() => void renameKey(apiKey)}
                  onChangeRole={(role) => void changeRole(apiKey, role)}
                  onOpenLimits={() => openLimits(apiKey)}
                  onToggle={(next) => void toggleKey(apiKey, next)}
                  onDeleteRequest={() => setPendingDelete(apiKey.id)}
                  onDeleteCancel={() => setPendingDelete(null)}
                  onDeleteConfirm={() => void deleteKey(apiKey)}
                />
              ))}
            </ul>
          )}
        </section>

        <div className="space-y-5">
          <EnforcementCard
            requireApiKey={requireApiKey}
            loading={loading}
            saving={saving}
            loaded={loaded}
            activeCount={activeCount}
            keyCount={keys.length}
            onToggle={toggleEnforcement}
          />

          <ClientSetupCard />
        </div>
      </div>

      <SecretsNotice />

      {createOpen && (
        <CreateKeyDialog
          name={newKeyName}
          creating={creating}
          onNameChange={setNewKeyName}
          onCreate={() => void createKey()}
          onClose={() => {
            setCreateOpen(false);
            setNewKeyName('');
          }}
        />
      )}

      {limitsFor && (
        <LimitsDialog
          apiKeyName={limitsFor.name}
          rpmDraft={rpmDraft}
          expiryDraft={expiryDraft}
          tpmDraft={tpmDraft}
          budgetDraft={budgetDraft}
          budgetPeriodDraft={budgetPeriodDraft}
          modelsDraft={modelsDraft}
          savingLimits={savingLimits}
          onRpmChange={setRpmDraft}
          onExpiryChange={setExpiryDraft}
          onTpmChange={setTpmDraft}
          onBudgetChange={setBudgetDraft}
          onBudgetPeriodChange={setBudgetPeriodDraft}
          onModelsChange={setModelsDraft}
          onSave={() => void saveLimits()}
          onClose={() => setLimitsFor(null)}
        />
      )}

      {createdKey && <CreatedKeyDialog createdKey={createdKey} onClose={() => setCreatedKey(null)} />}
    </div>
  );
}
