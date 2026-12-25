import { Plus } from 'lucide-react';
import { useState } from 'react';

export function AddModelForm({
  onAdd,
  providerId,
}: {
  onAdd: (model: string) => void | Promise<void>;
  providerId: string;
}) {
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
