import { Download, FileKey2, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { desktopBridge } from '../lib/electronBridge';
import {
  exportGatewayBackup,
  type GatewayBackupPreview,
  getGatewaySystemInfo,
  importGatewayBackup,
  verifyGatewayBackup,
} from '../lib/gatewayClient';
import { badgeTone } from '../ui/primitives';

export function BackupPanel() {
  const bridge = desktopBridge();
  const [passphrase, setPassphrase] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState<'export' | 'import' | undefined>();
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [file, setFile] = useState<{ name: string; envelope: unknown } | undefined>();
  const [confirmed, setConfirmed] = useState(false);
  const [preview, setPreview] = useState<GatewayBackupPreview | undefined>();
  const [verifying, setVerifying] = useState(false);
  const [workspace, setWorkspace] = useState<{ version: string; dataDir: string | null } | undefined>();

  useEffect(() => {
    let active = true;
    void getGatewaySystemInfo()
      .then((info) => {
        if (active) setWorkspace(info);
      })
      .catch(() => {
        // The target line is diagnostic; an older gateway simply does not have it.
      });
    return () => {
      active = false;
    };
  }, []);

  const passphraseProblem =
    passphrase.length > 0 && passphrase.length < 12
      ? 'Use at least 12 characters.'
      : passphrase !== repeat && repeat.length > 0
        ? 'The passphrases do not match.'
        : undefined;

  async function exportBackup() {
    if (passphraseProblem || passphrase.length < 12) return;
    setBusy('export');
    setFailed(false);
    setMessage('');
    try {
      const backup = await exportGatewayBackup(passphrase);
      const content = JSON.stringify(backup, null, 2);
      const filename = `omnihilbras-backup-${new Date().toISOString().slice(0, 10)}.json`;
      if (bridge) {
        const saved = await bridge.backup.save(content, filename);
        if (!saved.saved) {
          setMessage('Export cancelled.');
          return;
        }
        setMessage(`Encrypted backup saved to ${saved.path}. Keep the passphrase separately; it cannot be recovered.`);
        return;
      }
      const blob = new Blob([content], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      // Revoking immediately after `click()` can abort the download before it starts, leaving an empty
      // file that later fails import. Let the browser take the blob first.
      window.setTimeout(() => URL.revokeObjectURL(url), 1_500);
      setMessage('Encrypted backup downloaded. Keep the passphrase separately; it cannot be recovered.');
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof Error ? error.message : 'The backup could not be exported.');
    } finally {
      setBusy(undefined);
    }
  }

  async function verifyBackup() {
    if (!file || passphrase.length < 12) return;
    setVerifying(true);
    setFailed(false);
    try {
      const next = await verifyGatewayBackup(passphrase, file.envelope);
      setPreview(next);
      const source = next.source?.dataDir ? ` Exported from ${next.source.dataDir}.` : '';
      setMessage(
        `This file is readable: ${Object.entries(next.sections)
          .map(([name, count]) => `${name} ${count}`)
          .join(', ')}.${source}`,
      );
    } catch (error) {
      setPreview(undefined);
      setFailed(true);
      setMessage(error instanceof Error ? error.message : 'The backup could not be verified.');
    } finally {
      setVerifying(false);
    }
  }

  async function importBackup() {
    if (!file || passphrase.length < 12 || !confirmed) return;
    setBusy('import');
    setFailed(false);
    setMessage('');
    try {
      const result = await importGatewayBackup(passphrase, file.envelope);
      // Named per section rather than summarised: a merge that silently skipped a store is the
      // failure this whole file exists to make visible, and "imported" alone is what hid it before.
      const carried = Object.entries(result.sections ?? {})
        .filter(([, count]) => count > 0)
        .map(([name, count]) => `${name} +${count}`)
        .join(', ');
      const refreshed =
        result.updated > 0
          ? ` ${result.updated} matching account${result.updated === 1 ? '' : 's'} had missing details filled in.`
          : '';
      const kept =
        result.skipped > 0
          ? ` ${result.skipped} record${result.skipped === 1 ? '' : 's'} were already here and kept unchanged.`
          : '';
      const untouched =
        (result.notCarried ?? []).length > 0
          ? ` The file carried no ${result.notCarried.join(', ')}, so those stores were left as they were.`
          : '';
      const from = result.source?.dataDir ? ` Imported from ${result.source.dataDir}.` : '';
      setMessage(
        carried
          ? `Merged ${result.applied} new record${result.applied === 1 ? '' : 's'} into this workspace (${carried}).${refreshed}${kept}${untouched}${from} Reloading.`
          : `Nothing new to add: every record in this file is already in this workspace.${refreshed}${kept}${untouched}${from} Reloading.`,
      );
      setFile(undefined);
      setConfirmed(false);
      window.setTimeout(() => window.location.reload(), 1_200);
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof Error ? error.message : 'The backup could not be imported.');
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <section className="card p-5" aria-labelledby="backup-title">
      <h2 id="backup-title" className="flex items-center gap-2 text-sm font-semibold">
        <FileKey2 className="h-4 w-4 text-gold-text" aria-hidden="true" />
        Encrypted portable backup
      </h2>
      {workspace && (
        <p className="mt-1 font-mono text-[10px] text-muted">
          Target workspace: {workspace.dataDir ?? 'unknown directory'} · gateway {workspace.version}
        </p>
      )}
      <p className="muted mt-1 text-xs leading-relaxed">
        Exports the whole workspace: connections and their credentials (API keys, OAuth sign-ins and keyless providers
        such as Ollama), the API-key store, every gateway setting (the token saver, skills, virtual models, budgets,
        guardrails, webhooks and the API-key requirement), prompts, MCP server definitions, usage and spend history,
        batches, cache rows, and the sealed operator stores — proxy pools, tunnels and MITM profiles. The same
        <span className="font-mono"> .json </span>
        file opens in the web dashboard, the Windows app, the .deb and the snap. It is AES-256-GCM with a scrypt-derived
        key (N=32768) and a passphrase of at least 12 characters; the passphrase is not stored anywhere. API keys travel
        as their stored hashes, so they keep working after import but cannot be shown again. The preview counts both
        connections (account rows) and credentials (rows carrying an API key or sign-in), so a provider account's secret
        is visibly part of the file rather than implied.
      </p>
      <p className="muted mt-2 text-xs leading-relaxed">
        Not in the file: the master key and this installation's dashboard token. Credentials travel decrypted inside the
        envelope and are re-wrapped under the destination's own master key, so a backup never carries the key that opens
        the machine it came from. Import <strong className="text-text">merges</strong>: it adds records this workspace
        does not already have and never deletes or replaces an existing connection, API key, setting, prompt, MCP server
        or history row. Accounts are matched by provider and account identity (or endpoint and credential), API keys by
        their hash, prompts by name and version, MCP servers by name. A store the file does not carry is left as it is.
        The token saver's in-memory cache is not part of the file.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="block text-xs font-medium">
          Passphrase
          <input
            type="password"
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
            autoComplete="new-password"
            className="input mt-1 !h-10 !w-full !rounded-lg !border-line !bg-surface-2 !px-3 !text-xs"
            placeholder="At least 12 characters"
          />
        </label>
        <label className="block text-xs font-medium">
          Repeat passphrase
          <input
            type="password"
            value={repeat}
            onChange={(event) => setRepeat(event.target.value)}
            autoComplete="new-password"
            className="input mt-1 !h-10 !w-full !rounded-lg !border-line !bg-surface-2 !px-3 !text-xs"
          />
        </label>
      </div>
      {passphraseProblem && <p className="mt-2 text-[11px] text-danger">{passphraseProblem}</p>}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void exportBackup()}
          disabled={Boolean(busy) || passphrase.length < 12 || Boolean(passphraseProblem)}
          className="btn-gold !px-3 !py-2 !text-xs disabled:opacity-40"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          {busy === 'export' ? 'Exporting' : 'Export encrypted backup'}
        </button>
      </div>
      <hr className="my-5 border-line" />
      <p className="text-xs font-semibold">Import</p>
      <p className="muted mt-1 text-[11px] leading-relaxed">
        Import merges this file into the workspace. Existing connections, credentials, API keys, settings, prompts, MCP
        servers, operator records and history stay exactly as they are; the file only adds what is missing. Importing
        the same file twice changes nothing the second time. A section the file does not carry is left as it is, and if
        the file cannot be decrypted nothing is written at all.
      </p>
      <div className="mt-3 flex flex-col gap-3">
        <input
          type="file"
          accept="application/json,.json"
          aria-label="Backup file to import"
          onChange={async (event) => {
            const selected = event.target.files?.[0];
            if (!selected) return;
            try {
              const parsed = JSON.parse(await selected.text()) as { backup?: unknown; format?: string };
              // Accept both the envelope itself and an API response that wrapped it in `backup`.
              const envelope = (parsed.backup ?? parsed) as {
                format?: string;
                algorithm?: string;
                data?: unknown;
                salt?: unknown;
                iv?: unknown;
                tag?: unknown;
              };
              // v4 tagged the envelope with `format`; the v5 writer used `algorithm`/`salt`/`iv`/`tag`
              // without that tag, so its own export was rejected here. Accept either shape; the gateway
              // still validates and decrypts it before anything is written.
              const tagged = envelope?.format === 'omnihilbras-backup';
              const untaggedV5 =
                envelope?.algorithm === 'aes-256-gcm' &&
                typeof envelope.data === 'string' &&
                typeof envelope.salt === 'string' &&
                typeof envelope.iv === 'string' &&
                typeof envelope.tag === 'string';
              if (!tagged && !untaggedV5) {
                throw new Error('not an OmniHilbras backup envelope');
              }
              setFile({ name: selected.name, envelope });
              setPreview(undefined);
              setFailed(false);
              setMessage(`Loaded ${selected.name}.`);
            } catch (cause) {
              setFile(undefined);
              setFailed(true);
              setMessage(
                cause instanceof Error
                  ? `That file is not a readable backup: ${cause.message}`
                  : 'That file is not a readable backup.',
              );
            }
          }}
          className="block w-full text-[11px] text-muted file:mr-3 file:rounded-md file:border file:border-line file:bg-bg-soft file:px-3 file:py-1.5 file:text-[11px] file:text-text"
        />
        {file && <p className="muted font-mono text-[10px]">selected: {file.name}</p>}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void verifyBackup()}
            disabled={!file || passphrase.length < 12 || verifying}
            className="btn-ghost !px-3 !py-2 !text-xs disabled:opacity-40"
          >
            {verifying ? 'Verifying…' : 'Verify file'}
          </button>
        </div>
        {preview && (
          <div className="rounded-lg border border-line bg-bg-soft p-3 text-[11px]">
            <p className="font-semibold">This file is readable.</p>
            {preview.source?.dataDir && (
              <p className="muted mt-0.5 font-mono text-[10px]">Exported from {preview.source.dataDir}</p>
            )}
            <ul className="mt-1 grid grid-cols-2 gap-x-4 gap-y-0.5 font-mono text-[10px]">
              {Object.entries(preview.sections).map(([name, count]) => (
                <li key={name}>
                  {name}: {count}
                </li>
              ))}
            </ul>
            {preview.notCarried.length > 0 && (
              <p className="muted mt-1">Not carried: {preview.notCarried.join(', ')}.</p>
            )}
          </div>
        )}
        <label className="flex items-start gap-2 text-[11px] text-muted">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
            className="mt-0.5"
          />
          I understand this adds the file's records to this workspace and keeps everything already here.
        </label>
        <button
          type="button"
          onClick={() => void importBackup()}
          disabled={Boolean(busy) || !file || !confirmed || passphrase.length < 12}
          className="btn-ghost self-start !px-3 !py-2 !text-xs disabled:opacity-40"
        >
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          {busy === 'import' ? 'Merging' : 'Import and merge'}
        </button>
      </div>
      {message && (
        <p
          role="status"
          className={`mt-3 rounded-lg border px-3 py-2 text-[11px] ${failed ? badgeTone.bad : 'border-success/25 bg-success/10 text-success'}`}
        >
          {message}
        </p>
      )}
    </section>
  );
}
