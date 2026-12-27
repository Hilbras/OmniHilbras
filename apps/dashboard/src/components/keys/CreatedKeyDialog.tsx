import { CopyButton } from './CopyButton';
import { Modal } from './Modal';

export function CreatedKeyDialog({
  createdKey,
  onClose,
}: {
  createdKey: { name: string; key: string };
  onClose: () => void;
}) {
  return (
    <Modal title="API key created" onClose={onClose} width="max-w-xl">
      <div className="mt-4 rounded-xl border border-gold/35 bg-gold-soft/60 p-3.5">
        <p className="text-xs font-semibold text-gold-text">Save this key now</p>
        <p className="muted mt-1 text-[11px] leading-relaxed">
          This is the only time the secret is shown. OmniHilbras keeps a hash, so a lost key must be replaced.
        </p>
      </div>
      <div className="mt-3 flex items-center gap-2 rounded-lg border border-line bg-bg-soft/70 px-3 py-2.5">
        <code className="min-w-0 flex-1 break-all font-mono text-[11px]">{createdKey.key}</code>
        <CopyButton value={createdKey.key} label="API key" />
      </div>
      <button type="button" onClick={onClose} className="btn-ghost mt-4 w-full !py-2.5 !text-xs">
        Done
      </button>
    </Modal>
  );
}
