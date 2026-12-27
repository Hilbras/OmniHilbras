import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addedEntries,
  formatBytes,
  passphraseHint,
  readBackupFile,
  sectionEntries,
} from '../src/components/backup/helpers.ts';

const envelope = {
  format: 'omnihilbras-backup',
  version: 2,
  createdAt: '2026-12-25T12:05:14.132Z',
  algorithm: 'aes-256-gcm',
  salt: 'c2FsdA==',
  iv: 'aXY=',
  tag: 'dGFn',
  data: 'ZGF0YQ==',
};

function fileOf(name: string, content: string) {
  return { name, size: Buffer.byteLength(content), text: async () => content };
}

describe('backup import helpers', () => {
  it('accepts a tagged envelope, an older untagged envelope and an API response wrapper', async () => {
    const tagged = await readBackupFile(fileOf('backup.json', JSON.stringify(envelope)));
    assert.equal(tagged.name, 'backup.json');
    assert.equal(tagged.version, 2);
    assert.equal(tagged.createdAt, envelope.createdAt);

    const { format: _format, ...untagged } = envelope;
    const older = await readBackupFile(fileOf('older.json', JSON.stringify(untagged)));
    assert.equal(older.name, 'older.json');

    const wrapped = await readBackupFile(fileOf('api.json', JSON.stringify({ backup: envelope })));
    assert.equal(wrapped.name, 'api.json');
  });

  it('explains a wrong file in words a person can act on', async () => {
    await assert.rejects(
      () => readBackupFile(fileOf('notes.json', '{"hello":"world"}')),
      /not an OmniHilbras backup file/,
    );
    await assert.rejects(() => readBackupFile(fileOf('broken.json', '{not json')), /not valid JSON/);
    await assert.rejects(
      () =>
        readBackupFile({
          name: 'gone.json',
          size: 1,
          text: async () => {
            throw new Error('denied');
          },
        }),
      /could not be read/,
    );
  });

  it('orders and labels merge counts and leaves zero sections out of the summary', () => {
    const entries = sectionEntries({ usage: 4, connections: 2, apiKeys: 0, future_section: 1 });
    assert.deepEqual(
      entries.map((entry) => [entry.key, entry.count]),
      [
        ['connections', 2],
        ['usage', 4],
        ['future_section', 1],
      ],
    );
    assert.equal(entries[2]?.label, 'future section');
  });

  it('reads added counts from the merge report, not the file totals', () => {
    const entries = addedEntries({
      mode: 'merge',
      connections: 2,
      strategies: 0,
      aliases: 0,
      apiKeys: 1,
      removed: 0,
      sections: { connections: 2, credentials: 5, apiKeys: 1 },
      carried: {},
      merged: {
        connections: { added: 2, skipped: 1, updated: 0 },
        apiKeys: { added: 1, skipped: 0, updated: 0 },
        settings: { added: 0, skipped: 3, updated: 0 },
        operatorRecords: { added: 0, skipped: 0, collections: {} },
        prompts: { added: 0, skipped: 0, updated: 0 },
        mcpServers: { added: 1, skipped: 0, updated: 0 },
        tables: { usage: { added: 7, skipped: 0, updated: 0 }, spend_entries: { added: 0, skipped: 0, updated: 0 } },
      },
      applied: 11,
      skipped: 4,
      updated: 0,
      notCarried: [],
    });
    assert.deepEqual(
      entries.map((entry) => [entry.key, entry.count]),
      [
        ['connections', 2],
        ['apiKeys', 1],
        ['mcpServers', 1],
        ['usage', 7],
      ],
    );
  });

  it('formats sizes and adds the passphrase hint only to a passphrase failure', () => {
    assert.equal(formatBytes(47_366_248), '45.2 MB');
    assert.equal(formatBytes(512), '512 B');
    assert.match(passphraseHint('The backup could not be opened with that passphrase.') ?? '', /Caps Lock/);
    assert.equal(passphraseHint('This backup was written by a newer version of OmniHilbras'), undefined);
  });
});
