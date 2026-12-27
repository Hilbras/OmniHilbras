import { BackupPanel } from '../components/BackupPanel';

export function BackupContent() {
  return (
    <div>
      <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <span className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            Portable backup
          </span>
          <h1 className="mt-2 text-xl font-semibold tracking-[-0.03em] sm:text-2xl">Move this workspace safely.</h1>
          <p className="muted mt-2 max-w-2xl text-xs leading-relaxed sm:text-sm">
            One passphrase-encrypted file carries your connections, credentials, keys, settings, prompts, usage history
            and operator stores. Choose which sections travel, preview exactly what an import would change before it
            writes anything, and schedule encrypted local backups that the gateway writes on its own. Export it from any
            build and import it into any other — web, Windows, .deb or snap — and the import merges: your existing data
            stays and the file only adds what is missing. OmniHilbras never stores the passphrase, so keep it somewhere
            safe.
          </p>
        </div>
      </div>
      <BackupPanel />
    </div>
  );
}
