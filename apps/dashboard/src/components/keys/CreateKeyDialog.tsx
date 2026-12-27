import { LoaderCircle, Plus } from 'lucide-react';
import { Modal } from './Modal';

export function CreateKeyDialog({
  name,
  creating,
  onNameChange,
  onCreate,
  onClose,
}: {
  name: string;
  creating: boolean;
  onNameChange: (value: string) => void;
  onCreate: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      title="Create API key"
      description="Name the client that will use this key, for example “Cline” or “CLI tools”."
      onClose={onClose}
    >
      <div className="mt-4">
        <label htmlFor="api-key-name" className="mb-2 block text-xs font-semibold">
          Key name
        </label>
        <input
          id="api-key-name"
          value={name}
          maxLength={80}
          onChange={(event) => onNameChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') onCreate();
          }}
          placeholder="Production Key"
          autoComplete="off"
          spellCheck={false}
          className="input !h-11 !w-full !rounded-lg !border !border-line !bg-surface-2 !px-3 !text-sm"
        />
        <p className="muted mt-2 text-[11px]">1–80 characters. The secret is displayed once after creation.</p>
      </div>
      <div className="mt-5 flex gap-2">
        <button
          type="button"
          onClick={() => onCreate()}
          disabled={creating || !name.trim()}
          className="btn-gold flex-1 !py-2.5 !text-xs disabled:opacity-60"
        >
          {creating ? (
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {creating ? 'Creating' : 'Create'}
        </button>
        <button type="button" onClick={() => onClose()} className="btn-ghost flex-1 !py-2.5 !text-xs">
          Cancel
        </button>
      </div>
    </Modal>
  );
}
