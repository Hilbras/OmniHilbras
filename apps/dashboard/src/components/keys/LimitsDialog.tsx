import { Check, LoaderCircle } from 'lucide-react';
import { Modal } from './Modal';

export function LimitsDialog({
  apiKeyName,
  rpmDraft,
  expiryDraft,
  tpmDraft,
  budgetDraft,
  budgetPeriodDraft,
  modelsDraft,
  savingLimits,
  onRpmChange,
  onExpiryChange,
  onTpmChange,
  onBudgetChange,
  onBudgetPeriodChange,
  onModelsChange,
  onSave,
  onClose,
}: {
  apiKeyName: string;
  rpmDraft: string;
  expiryDraft: string;
  tpmDraft: string;
  budgetDraft: string;
  budgetPeriodDraft: 'day' | 'week' | 'month' | 'total';
  modelsDraft: string;
  savingLimits: boolean;
  onRpmChange: (value: string) => void;
  onExpiryChange: (value: string) => void;
  onTpmChange: (value: string) => void;
  onBudgetChange: (value: string) => void;
  onBudgetPeriodChange: (value: 'day' | 'week' | 'month' | 'total') => void;
  onModelsChange: (value: string) => void;
  onSave: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      title="Key limits"
      description={`What ${apiKeyName} may do, and for how long. Leave a field empty to remove that limit.`}
      onClose={onClose}
    >
      <div className="mt-4 space-y-3">
        <label className="block">
          <span className="mb-1 block text-xs font-semibold">Requests per minute</span>
          <input
            type="number"
            min={1}
            max={100000}
            value={rpmDraft}
            onChange={(event) => onRpmChange(event.target.value)}
            placeholder="unlimited"
            className="input !h-10 !w-full !rounded-lg !border !border-line !bg-surface-2 !px-3 !text-sm"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold">Expires at</span>
          <input
            type="datetime-local"
            value={expiryDraft}
            onChange={(event) => onExpiryChange(event.target.value)}
            className="input !h-10 !w-full !rounded-lg !border !border-line !bg-surface-2 !px-3 !text-sm"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold">Tokens per minute</span>
          <input
            type="number"
            min={1}
            value={tpmDraft}
            onChange={(event) => onTpmChange(event.target.value)}
            placeholder="unlimited"
            className="input !h-10 !w-full !rounded-lg !border !border-line !bg-surface-2 !px-3 !text-sm"
          />
        </label>
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold">Dollar budget</span>
            <input
              type="number"
              min={0.01}
              step={0.01}
              value={budgetDraft}
              onChange={(event) => onBudgetChange(event.target.value)}
              placeholder="none"
              className="input !h-10 !w-full !rounded-lg !border !border-line !bg-surface-2 !px-3 !text-sm"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold">Period</span>
            <select
              value={budgetPeriodDraft}
              onChange={(event) => onBudgetPeriodChange(event.target.value as 'day' | 'week' | 'month' | 'total')}
              className="input !h-10 !rounded-lg !border !border-line !bg-surface-2 !px-3 !text-sm"
            >
              <option value="day">day</option>
              <option value="week">week</option>
              <option value="month">month</option>
              <option value="total">total</option>
            </select>
          </label>
        </div>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold">Allowed models</span>
          <input
            value={modelsDraft}
            onChange={(event) => onModelsChange(event.target.value)}
            placeholder="empty means every model; globs like gpt-*"
            className="input !h-10 !w-full !rounded-lg !border !border-line !bg-surface-2 !px-3 !text-sm"
          />
        </label>
        <p className="muted text-[11px] leading-relaxed">
          A key past its expiry is refused and has to be replaced. A rate limit refuses with 429 and works again a
          minute later. A budget is checked before dispatch and reported in dollars from the spend ledger.
        </p>
      </div>
      <div className="mt-5 flex gap-2">
        <button
          type="button"
          onClick={() => onSave()}
          disabled={savingLimits}
          className="btn-gold flex-1 !py-2.5 !text-xs disabled:opacity-60"
        >
          {savingLimits ? (
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {savingLimits ? 'Saving' : 'Save limits'}
        </button>
        <button type="button" onClick={() => onClose()} className="btn-ghost flex-1 !py-2.5 !text-xs">
          Cancel
        </button>
      </div>
    </Modal>
  );
}
