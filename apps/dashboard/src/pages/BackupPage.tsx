import { BackupPanel } from '../components/BackupPanel';

export function BackupContent() {
  return (
    <div>
      <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <span className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            Encrypted backup
          </span>
          <h1 className="mt-2 text-xl font-semibold tracking-[-0.03em] sm:text-2xl">Move this workspace safely.</h1>
          <p className="muted mt-2 max-w-2xl text-xs leading-relaxed sm:text-sm">
            One passphrase-encrypted file carries your connections, credentials, keys, settings, prompts, usage history
            and operator stores. It is the only export that contains credentials, and it is written for this workspace
            rather than for this machine.
          </p>
        </div>
      </div>
      <BackupPanel />
    </div>
  );
}
