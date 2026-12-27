import { Download, FileKey2, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { desktopBridge } from '../../lib/electronBridge';
import { type BackupSection, exportGatewayBackup } from '../../lib/gatewayClient';
import { Notice, type NoticeTone } from './Notice';
import { PassphraseField } from './PassphraseField';
import { SectionPicker } from './SectionPicker';
import { SECTION_PRESETS } from './sections';

export function ExportSection() {
  const bridge = desktopBridge();
  const [passphrase, setPassphrase] = useState('');
  const [repeat, setRepeat] = useState('');
  const [sections, setSections] = useState<BackupSection[]>([...SECTION_PRESETS.all]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: NoticeTone; text: string }>();

  const tooShort = passphrase.length > 0 && passphrase.length < 12;
  const mismatch = repeat.length > 0 && repeat !== passphrase;
  const noSections = sections.length === 0;
  const problem = tooShort
    ? 'Use at least 12 characters.'
    : mismatch
      ? 'The passphrases do not match.'
      : noSections
        ? 'Choose at least one section to carry.'
        : undefined;
  const canExport = !busy && passphrase.length >= 12 && repeat === passphrase && !noSections;
  const partial = sections.length > 0 && sections.length < SECTION_PRESETS.all.length;

  async function exportBackup() {
    if (!canExport) return;
    setBusy(true);
    setNotice(undefined);
    try {
      const result = await exportGatewayBackup(passphrase, partial ? { sections } : {});
      const backup = result.backup;
      const content = JSON.stringify(backup, null, 2);
      const filename = `omnihilbras-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const verified = result.integrity?.verified !== false;
      const carried = (result.includedSections ?? sections).slice(0, 4).join(', ');
      const more = (result.includedSections ?? sections).length > 4 ? ', …' : '';
      const summary = verified
        ? `Backup sealed and read back (checksum verified${carried ? `, carries ${carried}${more}` : ''}).`
        : 'Backup sealed.';
      if (bridge) {
        const saved = await bridge.backup.save(content, filename);
        if (!saved.saved) {
          setNotice({ tone: 'info', text: 'Export cancelled. Nothing was written.' });
          return;
        }
        setNotice({
          tone: 'ok',
          text: `${summary} Saved to ${saved.path}. Keep the passphrase separately — it cannot be recovered.`,
        });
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
      setNotice({
        tone: 'ok',
        text: `${summary} Downloaded as ${filename}. Keep the passphrase separately — it cannot be recovered.`,
      });
    } catch (error) {
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : 'The backup could not be exported.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card p-5" aria-labelledby="backup-export-title">
      <h2 id="backup-export-title" className="flex items-center gap-2 text-sm font-semibold">
        <FileKey2 className="h-4 w-4 text-gold-text" aria-hidden="true" />
        Export an encrypted backup
      </h2>
      <p className="muted mt-2 text-xs leading-relaxed">
        One passphrase-encrypted <span className="font-mono">.json</span> file carrying this workspace's connections and
        credentials, API keys (as hashes), settings, prompts, MCP servers, operator stores, usage and spend history. It
        opens in the web dashboard, the Windows app, the .deb and the snap.
      </p>
      <p className="muted mt-3 rounded-lg border border-line bg-bg-soft/70 px-3 py-2 text-[11px] leading-relaxed">
        Protected with AES-256-GCM and a scrypt-derived key. The file is decrypted again before it is handed over, so a
        corrupt export is caught here and not on import. Choose a passphrase you will keep: OmniHilbras never stores it,
        and without it the file cannot be opened — by you or anyone else.
      </p>
      <div className="mt-4">
        <SectionPicker
          selected={sections}
          onChange={setSections}
          disabled={busy}
          title="Sections to carry"
          hint="Leave out history to make a small portable backup of accounts and settings."
        />
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <PassphraseField
          label="Passphrase"
          value={passphrase}
          onChange={setPassphrase}
          placeholder="At least 12 characters"
          autoComplete="new-password"
          disabled={busy}
          hint="12 or more characters. This passphrase cannot be recovered."
        />
        <PassphraseField
          label="Confirm passphrase"
          value={repeat}
          onChange={setRepeat}
          placeholder="Type it again"
          autoComplete="new-password"
          disabled={busy}
        />
      </div>
      {problem && <p className="mt-2 text-[11px] text-danger">{problem}</p>}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void exportBackup()}
          disabled={!canExport}
          className="btn-gold !px-3 !py-2 !text-xs disabled:opacity-40"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          {busy ? 'Exporting' : 'Export encrypted backup'}
        </button>
        {!canExport && !busy && !problem && (
          <span className="muted text-[11px]">Enter the passphrase twice to enable export.</span>
        )}
        {partial && (
          <span className="muted text-[11px]">
            <ShieldCheck className="mr-1 inline h-3 w-3" aria-hidden="true" />
            Partial backup: {sections.length} of {SECTION_PRESETS.all.length} sections.
          </span>
        )}
      </div>
      {notice && (
        <div className="mt-3">
          <Notice tone={notice.tone}>{notice.text}</Notice>
        </div>
      )}
    </section>
  );
}
