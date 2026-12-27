import { Check, LoaderCircle, Pencil, Trash2, X } from 'lucide-react';
import type { GatewayApiKey } from '../../lib/gatewayClient';
import { badgeTone } from '../../ui/primitives';
import { Switch } from '../../ui/Switch';
import { formatDate, maskPrefix, relativeTime } from './format';
import type { KeyRole, KeySpend } from './types';

export function KeyRow({
  apiKey,
  spend,
  busyKeyId,
  renaming,
  renameDraft,
  pendingDelete,
  onRenameDraftChange,
  onRenameStart,
  onRenameCancel,
  onRenameSave,
  onChangeRole,
  onOpenLimits,
  onToggle,
  onDeleteRequest,
  onDeleteCancel,
  onDeleteConfirm,
}: {
  apiKey: GatewayApiKey;
  spend: KeySpend | undefined;
  busyKeyId: string | null;
  renaming: boolean;
  renameDraft: string;
  pendingDelete: boolean;
  onRenameDraftChange: (value: string) => void;
  onRenameStart: () => void;
  onRenameCancel: () => void;
  onRenameSave: () => void;
  onChangeRole: (role: KeyRole) => void;
  onOpenLimits: () => void;
  onToggle: (enabled: boolean) => void;
  onDeleteRequest: () => void;
  onDeleteCancel: () => void;
  onDeleteConfirm: () => void;
}) {
  const busy = busyKeyId !== null;
  const busyThis = busyKeyId === apiKey.id;

  return (
    <li className={`p-4 sm:p-5 ${apiKey.enabled ? '' : 'opacity-70'}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {renaming ? (
              <span className="flex items-center gap-1.5">
                <input
                  value={renameDraft}
                  maxLength={80}
                  autoFocus
                  aria-label={`New name for ${apiKey.name}`}
                  onChange={(event) => onRenameDraftChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      onRenameSave();
                    }
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      onRenameCancel();
                    }
                  }}
                  className="input !h-8 !w-48 !rounded-lg !border !border-line !bg-surface-2 !px-2 !text-sm"
                />
                <button
                  type="button"
                  onClick={onRenameSave}
                  disabled={busy || !renameDraft.trim()}
                  aria-label={`Save name for ${apiKey.name}`}
                  className="grid h-8 w-8 place-items-center rounded-lg text-success hover:bg-success/10 disabled:opacity-50"
                >
                  {busyThis ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={onRenameCancel}
                  aria-label={`Cancel renaming ${apiKey.name}`}
                  className="muted grid h-8 w-8 place-items-center rounded-lg hover:bg-surface-2 hover:text-text"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </span>
            ) : (
              <>
                <p className="truncate text-sm font-semibold">{apiKey.name}</p>
                <button
                  type="button"
                  onClick={onRenameStart}
                  disabled={busy}
                  aria-label={`Rename ${apiKey.name}`}
                  className="muted grid h-6 w-6 place-items-center rounded-md hover:bg-surface-2 hover:text-gold-text disabled:opacity-50"
                >
                  <Pencil className="h-3 w-3" aria-hidden="true" />
                </button>
              </>
            )}
            <span
              className={`rounded-full border px-2 py-0.5 font-mono text-[9px] uppercase tracking-wide ${apiKey.enabled ? 'border-success/25 bg-success/10 text-success' : 'border-line-strong bg-surface-2 text-muted'}`}
            >
              {apiKey.enabled ? 'active' : 'paused'}
            </span>
            <span className="inline-flex items-center gap-1">
              <select
                aria-label={`Role for ${apiKey.name}`}
                value={apiKey.role ?? 'operator'}
                onChange={(event) => onChangeRole(event.target.value as KeyRole)}
                disabled={busy}
                title={
                  apiKey.role === 'owner'
                    ? 'Owner: full control plane, keys, connections, settings and inference.'
                    : apiKey.role === 'viewer'
                      ? 'Viewer: read-only observation and token counting.'
                      : 'Operator: inference (chat, messages, responses) and the model list.'
                }
                className={`rounded-full border px-2 py-0.5 font-mono text-[9px] uppercase tracking-wide disabled:opacity-50 ${
                  apiKey.role === 'owner' ? badgeTone.warn : 'border-line-strong bg-surface text-muted'
                }`}
              >
                <option value="owner">owner</option>
                <option value="operator">operator</option>
                <option value="viewer">viewer</option>
              </select>
            </span>
          </div>
          <p className="mt-1.5 flex items-center gap-1.5 font-mono text-[11px] text-muted">
            <code>{maskPrefix(apiKey.prefix)}</code>
          </p>
          <p className="muted mt-1.5 text-[11px]">
            Created {formatDate(apiKey.createdAt)} · Last used {relativeTime(apiKey.lastUsedAt)} ·{' '}
            {(apiKey.requests ?? 0).toLocaleString()} {(apiKey.requests ?? 0) === 1 ? 'request' : 'requests'}
          </p>
          <p className="muted mt-1 flex flex-wrap items-center gap-2 text-[11px]">
            <span
              className={`rounded-full border px-2 py-0.5 font-mono text-[9px] ${apiKey.rpm === undefined ? 'border-line-strong bg-surface-2 text-muted' : badgeTone.warn}`}
            >
              {apiKey.rpm === undefined ? 'no rate limit' : `${apiKey.rpm} rpm`}
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 font-mono text-[9px] ${apiKey.expiresAt === undefined ? 'border-line-strong bg-surface-2 text-muted' : Date.parse(apiKey.expiresAt) <= Date.now() ? badgeTone.bad : badgeTone.neutral}`}
            >
              {apiKey.expiresAt === undefined ? 'no expiry' : `expires ${formatDate(apiKey.expiresAt)}`}
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 font-mono text-[9px] ${apiKey.tpm === undefined ? 'border-line-strong bg-surface-2 text-muted' : badgeTone.warn}`}
            >
              {apiKey.tpm === undefined ? 'no token limit' : `${apiKey.tpm} tpm`}
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 font-mono text-[9px] ${apiKey.budget === undefined ? 'border-line-strong bg-surface-2 text-muted' : badgeTone.warn}`}
            >
              {apiKey.budget === undefined
                ? 'no budget'
                : `$${spend?.usd.toFixed(2) ?? '—'} spent · $${apiKey.budget.usd ?? '—'} / ${apiKey.budget.period}`}
            </span>
            <button
              type="button"
              onClick={onOpenLimits}
              disabled={busy}
              aria-label={`Set limits for ${apiKey.name}`}
              className="rounded-md px-1.5 py-0.5 font-mono text-[9px] text-gold-text hover:bg-gold-soft disabled:opacity-50"
            >
              change
            </button>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Switch
            checked={apiKey.enabled}
            disabled={busy}
            onChange={onToggle}
            label={`${apiKey.enabled ? 'Pause' : 'Resume'} ${apiKey.name}`}
          />
          {pendingDelete ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onDeleteConfirm}
                disabled={busy}
                className="rounded-lg border border-danger/30 bg-danger/10 px-2.5 py-1.5 text-[11px] font-semibold text-danger disabled:opacity-60"
              >
                {busyThis ? 'Deleting' : 'Confirm'}
              </button>
              <button
                type="button"
                onClick={onDeleteCancel}
                className="muted rounded-lg px-2 py-1.5 text-[11px] font-semibold hover:bg-surface-2 hover:text-text"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onDeleteRequest}
              aria-label={`Delete ${apiKey.name}`}
              className="muted grid h-8 w-8 place-items-center rounded-lg hover:bg-danger/10 hover:text-danger"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </li>
  );
}
