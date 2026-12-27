import { FileSearch, Upload } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { BackupSection, GatewayBackupImportResult, GatewayBackupPreview } from '../../lib/gateway/backup';
import { importGatewayBackup, previewGatewayBackupImport, verifyGatewayBackup } from '../../lib/gatewayClient';
import { DiffPanel } from './DiffPanel';
import {
  addedEntries,
  formatBackupDate,
  formatBytes,
  passphraseHint,
  readBackupFile,
  type SelectedBackup,
  sectionEntries,
} from './helpers';
import { Notice, type NoticeTone } from './Notice';
import { PassphraseField } from './PassphraseField';
import { SectionPicker } from './SectionPicker';
import { BACKUP_SECTION_KEYS } from './sections';
import { WarningsPanel } from './WarningsPanel';

type ImportNotice = { tone: NoticeTone; text: string; hint?: string };

export function ImportSection() {
  const navigate = useNavigate();
  const [file, setFile] = useState<SelectedBackup>();
  const [dragging, setDragging] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<GatewayBackupPreview>();
  const [trustKeys, setTrustKeys] = useState(false);
  const [trustMcp, setTrustMcp] = useState(false);
  const [sections, setSections] = useState<BackupSection[]>([]);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<ImportNotice>();
  const [result, setResult] = useState<GatewayBackupImportResult>();

  async function chooseFile(candidate: File | undefined) {
    if (!candidate) return;
    setPreview(undefined);
    setResult(undefined);
    setNotice(undefined);
    setPassphrase('');
    setSections([]);
    try {
      const selected = await readBackupFile(candidate);
      setFile(selected);
    } catch (error) {
      setFile(undefined);
      setNotice({
        tone: 'error',
        text: error instanceof Error ? error.message : 'That file is not a readable backup.',
      });
    }
  }

  function changePassphrase(value: string) {
    setPassphrase(value);
    setPreview(undefined);
    if (!result) setNotice(undefined);
  }

  function errorNotice(error: unknown, fallback: string): ImportNotice {
    const text = error instanceof Error ? error.message : fallback;
    const hint = passphraseHint(text);
    return { tone: 'error', text, ...(hint ? { hint } : {}) };
  }

  /** Which sections the import will apply: the chosen subset, or every section the file carries. */
  function selectedSections(): BackupSection[] | undefined {
    if (!preview) return undefined;
    const carried = preview.includedSections ?? BACKUP_SECTION_KEYS;
    if (sections.length === 0) return undefined;
    const chosen = carried.filter((section) => sections.includes(section));
    return chosen.length === carried.length ? undefined : chosen;
  }

  const carried = preview?.includedSections ?? BACKUP_SECTION_KEYS;
  /** After a preview the picker edits the real selection; before it, every section is shown as chosen. */
  const displayedSections = preview ? sections : ([...BACKUP_SECTION_KEYS] as BackupSection[]);
  const emptySelection = preview !== undefined && sections.length === 0;

  async function checkBackup() {
    if (!file || !passphrase || verifying || importing || previewing) return;
    setVerifying(true);
    setNotice(undefined);
    setPreview(undefined);
    try {
      const next = await verifyGatewayBackup(passphrase, file.envelope);
      setPreview(next);
      if (sections.length === 0 && next.includedSections) setSections([...next.includedSections]);
      setNotice({ tone: 'ok', text: 'The backup opens with that passphrase. Review what it contains, then import.' });
    } catch (error) {
      setNotice(errorNotice(error, 'The backup could not be checked.'));
    } finally {
      setVerifying(false);
    }
  }

  async function checkDiff() {
    if (!file || !passphrase || verifying || importing || previewing) return;
    setPreviewing(true);
    setNotice(undefined);
    try {
      const next = await previewGatewayBackupImport(passphrase, file.envelope, {
        trustKeys,
        trustMcp,
        ...(selectedSections() ? { sections: selectedSections() } : {}),
      });
      setPreview(next);
      if (sections.length === 0 && next.includedSections) setSections([...next.includedSections]);
      setNotice({
        tone: 'ok',
        text: next.diff?.isNoop
          ? 'Checked against this workspace: nothing new to add.'
          : 'Checked against this workspace. Nothing has been written yet.',
      });
    } catch (error) {
      setNotice(errorNotice(error, 'The backup could not be checked against this workspace.'));
    } finally {
      setPreviewing(false);
    }
  }

  async function importBackup() {
    if (!file || !passphrase || importing || verifying || previewing || emptySelection) return;
    setImporting(true);
    setNotice(undefined);
    try {
      const next = await importGatewayBackup(passphrase, file.envelope, {
        trustKeys,
        trustMcp,
        ...(selectedSections() ? { sections: selectedSections() } : {}),
      });
      setResult(next);
      setPreview(undefined);
    } catch (error) {
      setNotice(errorNotice(error, 'The backup could not be imported.'));
    } finally {
      setImporting(false);
    }
  }

  function resetImport() {
    setFile(undefined);
    setDragging(false);
    setPassphrase('');
    setPreview(undefined);
    setResult(undefined);
    setNotice(undefined);
    setTrustKeys(false);
    setTrustMcp(false);
    setSections([]);
  }

  const busy = importing || verifying || previewing;
  const ready = Boolean(file && passphrase) && !busy;
  const apiKeysAdded = result?.merged?.apiKeys?.added ?? result?.sections?.apiKeys ?? 0;
  const mcpAdded = result?.merged?.mcpServers?.added ?? result?.sections?.mcpServers ?? 0;
  const partialImport = preview !== undefined && sections.length > 0 && sections.length < carried.length;

  return (
    <section className="card p-5" aria-labelledby="backup-import-title">
      <h2 id="backup-import-title" className="flex items-center gap-2 text-sm font-semibold">
        <Upload className="h-4 w-4 text-gold-text" aria-hidden="true" />
        Import and merge a backup
      </h2>
      <p className="muted mt-2 text-xs leading-relaxed">
        Import merges: every existing connection, key, setting and history row stays, and the file only adds what is
        missing. Importing the same file twice changes nothing the second time. If the file cannot be decrypted, nothing
        is written at all. <strong>Check backup</strong> reads it without writing; <strong>Preview changes</strong>{' '}
        shows exactly what an import would add, refresh or leave alone.
      </p>

      {result ? (
        <ImportResult
          result={result}
          apiKeysAdded={apiKeysAdded}
          mcpAdded={mcpAdded}
          onViewProviders={() => navigate('/providers')}
          onImportAnother={resetImport}
        />
      ) : (
        <>
          <label
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              void chooseFile(event.dataTransfer.files?.[0]);
            }}
            className={`mt-4 flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border border-dashed px-4 py-5 text-center transition-colors focus-within:border-gold-text focus-within:ring-1 focus-within:ring-gold/40 ${
              dragging ? 'border-gold-text bg-gold-soft' : 'border-line-strong bg-bg-soft/60 hover:border-gold-text/60'
            }`}
          >
            <input
              type="file"
              accept="application/json,.json"
              aria-label="Backup file to import"
              className="sr-only"
              disabled={busy}
              onChange={(event) => {
                const picked = event.target.files?.[0];
                event.target.value = '';
                void chooseFile(picked);
              }}
            />
            <Upload className="h-4 w-4 text-gold-text" aria-hidden="true" />
            <span className="text-xs font-semibold">{file ? file.name : 'Choose a backup file or drop it here'}</span>
            <span className="muted text-[11px]">
              {file
                ? [
                    formatBytes(file.size),
                    file.createdAt ? `created ${formatBackupDate(file.createdAt)}` : '',
                    file.version ? `format ${file.version}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : 'The encrypted .json file exported by OmniHilbras'}
            </span>
          </label>

          <div className="mt-4">
            <PassphraseField
              label="Backup passphrase"
              value={passphrase}
              onChange={changePassphrase}
              placeholder="The passphrase used when this backup was exported"
              disabled={busy}
              hint="The passphrase is never stored. If it is lost, the file cannot be opened."
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void checkBackup()}
              disabled={!ready}
              className="btn-ghost !px-3 !py-2 !text-xs disabled:opacity-40"
            >
              {verifying ? 'Checking…' : 'Check backup'}
            </button>
            <button
              type="button"
              onClick={() => void checkDiff()}
              disabled={!ready}
              className="btn-ghost !px-3 !py-2 !text-xs disabled:opacity-40"
            >
              <FileSearch className="h-3.5 w-3.5" aria-hidden="true" />
              {previewing ? 'Comparing…' : 'Preview changes'}
            </button>
            <button
              type="button"
              onClick={() => void importBackup()}
              disabled={!ready || emptySelection}
              className="btn-gold !px-3 !py-2 !text-xs disabled:opacity-40"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              {importing ? 'Merging…' : partialImport ? 'Import selected sections' : 'Import and merge'}
            </button>
            {(!file || !passphrase) && !busy && (
              <span className="muted text-[11px]">
                {!file ? 'Choose a backup file first.' : 'Enter the backup passphrase first.'}
              </span>
            )}
            {importing && (
              <span className="muted text-[11px]">Large backups can take a few seconds. Keep this page open.</span>
            )}
          </div>

          {notice && (
            <div className="mt-3">
              <Notice tone={notice.tone} hint={notice.hint}>
                {notice.text}
              </Notice>
            </div>
          )}

          {preview && (
            <>
              <BackupPreview preview={preview} />
              <WarningsPanel integrity={preview.integrity} warnings={preview.warnings} />
              {preview.diff && <DiffPanel diff={preview.diff} />}
            </>
          )}

          {file && (
            <div className="mt-3 space-y-2.5 rounded-lg border border-line bg-bg-soft/60 p-3 text-[11px]">
              <p className="font-semibold text-text">Import options</p>
              <SectionPicker
                selected={displayedSections}
                onChange={setSections}
                disabled={busy || preview === undefined}
                available={preview ? carried : undefined}
                title="Sections to import"
                hint={
                  preview
                    ? "Leave a section unchecked to leave the workspace's rows for it exactly as they are."
                    : 'Run "Check backup" or "Preview changes" first to see which sections this file carries and choose between them.'
                }
              />
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={trustKeys}
                  onChange={(event) => setTrustKeys(event.target.checked)}
                  disabled={busy}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-medium text-text">Restore API key roles from the backup</span>
                  <span className="muted mt-0.5 block leading-relaxed">
                    Off: imported API keys are stored read-only (viewer). On: the backup's owner / operator / viewer
                    roles are kept.
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={trustMcp}
                  onChange={(event) => setTrustMcp(event.target.checked)}
                  disabled={busy}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-medium text-text">Enable imported MCP servers</span>
                  <span className="muted mt-0.5 block leading-relaxed">
                    Off: imported MCP servers arrive disabled because they can run local commands. On: they stay enabled
                    as exported.
                  </span>
                </span>
              </label>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function BackupPreview({ preview }: { preview: GatewayBackupPreview }) {
  const counts = preview.sections;
  const entries = sectionEntries(Object.fromEntries(Object.entries(counts).filter(([key]) => key !== 'credentials')));
  const carried = preview.includedSections;
  return (
    <div className="mt-3 rounded-lg border border-line bg-bg-soft/60 p-3 text-[11px]">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-semibold">This file is readable</p>
        <p className="muted font-mono text-[10px]">
          {[
            preview.version ? `format ${preview.version}` : '',
            preview.createdAt ? formatBackupDate(preview.createdAt) : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
      {preview.source?.dataDir && (
        <p className="muted mt-0.5 break-all font-mono text-[10px]">
          Exported from {preview.source.dataDir}
          {preview.source.version ? ` · gateway ${preview.source.version}` : ''}
        </p>
      )}
      {carried && (
        <p className="muted mt-1 text-[10px]">
          Carries {carried.length} section{carried.length === 1 ? '' : 's'}
          {carried.length < BACKUP_SECTION_KEYS.length ? ` (a partial export)` : ''}.
        </p>
      )}
      {entries.length > 0 && (
        <ul className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-0.5 font-mono text-[10px]">
          {entries.map((entry) => (
            <li key={entry.key}>
              {entry.label}: {entry.count.toLocaleString()}
            </li>
          ))}
        </ul>
      )}
      {(preview.notCarried?.length ?? 0) > 0 && (
        <p className="muted mt-1">Not carried: {preview.notCarried.join(', ')}.</p>
      )}
    </div>
  );
}

function ImportResult({
  result,
  apiKeysAdded,
  mcpAdded,
  onViewProviders,
  onImportAnother,
}: {
  result: GatewayBackupImportResult;
  apiKeysAdded: number;
  mcpAdded: number;
  onViewProviders: () => void;
  onImportAnother: () => void;
}) {
  const entries = addedEntries(result);
  const kept = result.skipped ?? 0;
  const updated = result.updated ?? 0;
  return (
    <div className="mt-4 rounded-lg border border-line bg-bg-soft/60 p-3 text-[11px]" aria-live="polite">
      <p className="font-semibold">
        {result.applied > 0
          ? `Imported ${result.applied.toLocaleString()} new record${result.applied === 1 ? '' : 's'} into this workspace`
          : 'Nothing new to add — every record in this file is already in this workspace'}
      </p>
      {entries.length > 0 && (
        <ul className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-0.5 font-mono text-[10px]">
          {entries.map((entry) => (
            <li key={entry.key}>
              {entry.label}: +{entry.count.toLocaleString()}
            </li>
          ))}
        </ul>
      )}
      {(kept > 0 || updated > 0) && (
        <p className="muted mt-1.5">
          {[
            updated > 0
              ? `${updated.toLocaleString()} matching account${updated === 1 ? '' : 's'} had missing details filled in`
              : '',
            kept > 0
              ? `${kept.toLocaleString()} record${kept === 1 ? ' was' : 's were'} already here and kept unchanged`
              : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
      {result.source?.dataDir && (
        <p className="muted mt-1 break-all font-mono text-[10px]">Imported from {result.source.dataDir}</p>
      )}
      {apiKeysAdded > 0 && result.safety?.importedKeysAreViewers && (
        <p className="muted mt-1.5">
          {apiKeysAdded} imported API key{apiKeysAdded === 1 ? ' was' : 's were'} saved read-only (viewer). Change a
          key's role on the Keys page if it needs to run inference.
        </p>
      )}
      {apiKeysAdded > 0 && result.safety && !result.safety.importedKeysAreViewers && (
        <p className="muted mt-1.5">API key roles were restored from the backup.</p>
      )}
      {mcpAdded > 0 && result.safety?.importedMcpDisabled && (
        <p className="muted mt-1.5">
          {mcpAdded} imported MCP server{mcpAdded === 1 ? ' is' : 's are'} disabled; enable them on the MCP page.
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={onViewProviders} className="btn-ghost !px-3 !py-1.5 !text-[11px]">
          View providers
        </button>
        <button type="button" onClick={onImportAnother} className="btn-ghost !px-3 !py-1.5 !text-[11px]">
          Import another file
        </button>
      </div>
    </div>
  );
}
