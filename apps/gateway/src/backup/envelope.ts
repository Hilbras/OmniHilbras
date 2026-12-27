import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  scryptSync,
} from 'node:crypto';

/**
 * The encrypted envelope around a backup payload.
 *
 * AES-256-GCM with a scrypt-derived key; the passphrase never leaves the request. New envelopes
 * use N=2^17 (OWASP's current floor for r=8/p=1) and record the KDF parameters so a future default
 * can change without orphaning old backups. `openBackup` accepts the previous N=2^15 default and
 * clamps imported parameters: a crafted envelope must not choose its own N/r/maxmem.
 *
 * `checksum` is a plain SHA-256 of the ciphertext so a truncated or corrupted file is rejected
 * before the expensive key derivation; the GCM tag is what catches tampering.
 */
export const CURRENT_BACKUP_VERSION = 3;

export const BACKUP_KDF = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 } as const;
const BACKUP_KDF_MIN_N = 2 ** 14;
const BACKUP_KDF_MAX_N = 2 ** 18;
const BACKUP_KDF_MAX_MEM = 256 * 1024 * 1024;

type Loose = Record<string, unknown>;

export interface BackupEnvelope extends Loose {
  format: 'omnihilbras-backup';
  version: number;
  createdAt: string;
  algorithm: 'aes-256-gcm';
  kdf: 'scrypt';
  kdfParams: typeof BACKUP_KDF;
  salt: string;
  iv: string;
  tag: string;
  data: string;
  checksum?: { algorithm: 'sha256'; digest: string };
}

export function ciphertextDigest(data: string): string {
  return createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex');
}

export function checksumMatches(backup: Loose): boolean | undefined {
  const checksum = backup.checksum;
  if (checksum === undefined) return undefined;
  if (!checksum || typeof checksum !== 'object' || Array.isArray(checksum)) return false;
  const { algorithm, digest } = checksum as { algorithm?: unknown; digest?: unknown };
  if (algorithm !== 'sha256' || typeof digest !== 'string' || typeof backup.data !== 'string') return false;
  return ciphertextDigest(backup.data) === digest;
}

function envelope(parts: {
  version: number;
  createdAt: string;
  salt: Buffer;
  iv: Buffer;
  tag: Buffer;
  data: Buffer;
  kdfParams?: Partial<typeof BACKUP_KDF>;
}): BackupEnvelope {
  const data = parts.data.toString('base64');
  return {
    // The outer tag v4 wrote and the dashboard's file picker checks. It is metadata, not a secret;
    // `openBackup` ignores it. Without it a backup exported by this build was rejected by its own
    // import dialog as "not an OmniHilbras backup envelope".
    format: 'omnihilbras-backup',
    version: parts.version,
    createdAt: parts.createdAt,
    algorithm: 'aes-256-gcm',
    kdf: 'scrypt',
    kdfParams: { ...BACKUP_KDF, ...(parts.kdfParams ?? {}) },
    salt: parts.salt.toString('base64'),
    iv: parts.iv.toString('base64'),
    tag: parts.tag.toString('base64'),
    data,
    checksum: { algorithm: 'sha256', digest: ciphertextDigest(data) },
  };
}

/**
 * Decrypt an envelope with an already-derived key. Used for the export read-back check, where a
 * second key derivation would add another two seconds for nothing.
 */
function decryptWithKey(key: Buffer, backup: Loose): Loose {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(String(backup.iv), 'base64'));
  decipher.setAuthTag(Buffer.from(String(backup.tag), 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(String(backup.data), 'base64')), decipher.final()]);
  const payload = JSON.parse(plain.toString('utf8')) as Loose;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('The backup payload is not a workspace record.');
  }
  return payload;
}

/**
 * Seal a payload and verify the result by opening it again with the same key.
 *
 * The read-back is what makes the export trustworthy: it proves the envelope this call is about to
 * hand back (or write to disk) decrypts, parses and carries the manifest it claims to.
 */
export function sealBackup(passphrase: string, payload: Loose): BackupEnvelope {
  const createdAt = new Date().toISOString();
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32, BACKUP_KDF);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const sealed = envelope({ version: CURRENT_BACKUP_VERSION, createdAt, salt, iv, tag: cipher.getAuthTag(), data });
  readBack(key, sealed, payload);
  return sealed;
}

function readBack(key: Buffer, sealed: BackupEnvelope, expected: Loose): void {
  if (checksumMatches(sealed) !== true) throw new Error('The exported backup failed its checksum check.');
  const reopened = decryptWithKey(key, sealed);
  const expectedManifest = (expected.manifest ?? null) as Record<string, unknown> | null;
  const actualManifest = (reopened.manifest ?? null) as Record<string, unknown> | null;
  if (JSON.stringify(expectedManifest) !== JSON.stringify(actualManifest)) {
    throw new Error('The exported backup failed its read-back check.');
  }
  const expectedSections = Array.isArray(expected.includedSections) ? expected.includedSections : null;
  const actualSections = Array.isArray(reopened.includedSections) ? reopened.includedSections : null;
  if (JSON.stringify(expectedSections) !== JSON.stringify(actualSections)) {
    throw new Error('The exported backup failed its read-back check.');
  }
}

/**
 * Seal asynchronously for scheduled backups: scrypt runs off the event loop so a 2 s derivation
 * does not stall every in-flight request.
 */
export function sealBackupAsync(passphrase: string, payload: Loose): Promise<BackupEnvelope> {
  const createdAt = new Date().toISOString();
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  return new Promise((resolve, reject) => {
    scryptCallback(passphrase, salt, 32, { ...BACKUP_KDF }, (error, derived) => {
      if (error) {
        reject(error);
        return;
      }
      try {
        const key = Buffer.from(derived);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
        const sealed = envelope({
          version: CURRENT_BACKUP_VERSION,
          createdAt,
          salt,
          iv,
          tag: cipher.getAuthTag(),
          data,
        });
        readBack(key, sealed, payload);
        resolve(sealed);
      } catch (readBackError) {
        reject(readBackError);
      }
    });
  });
}

export function openBackup(passphrase: string, backup: Loose): Loose {
  if (
    backup.algorithm !== 'aes-256-gcm' ||
    typeof backup.salt !== 'string' ||
    typeof backup.iv !== 'string' ||
    typeof backup.tag !== 'string' ||
    typeof backup.data !== 'string'
  ) {
    throw new Error('The backup is not an OmniHilbras AES-256-GCM envelope.');
  }
  if (checksumMatches(backup) === false) {
    throw new Error('The backup file is damaged: its checksum does not match the encrypted data.');
  }
  const params = backup.kdfParams && typeof backup.kdfParams === 'object' ? (backup.kdfParams as Loose) : {};
  if (backup.kdf !== undefined && backup.kdf !== 'scrypt') {
    throw new Error('The backup uses an unsupported KDF.');
  }
  const N = typeof params.N === 'number' && params.N > 1 ? params.N : undefined;
  if (N !== undefined) {
    const r = typeof params.r === 'number' ? params.r : 8;
    const p = typeof params.p === 'number' ? params.p : 1;
    const maxmem = typeof params.maxmem === 'number' ? params.maxmem : 64 * 1024 * 1024;
    // Accept the previous default through the current one; anything outside the recorded range is
    // a malformed or hostile envelope, not a backup this build ever wrote.
    if (!Number.isInteger(N) || N < BACKUP_KDF_MIN_N || N > BACKUP_KDF_MAX_N) {
      throw new Error('The backup KDF parameters are outside the supported range.');
    }
    if (r !== 8 || p !== 1 || !Number.isFinite(maxmem) || maxmem > BACKUP_KDF_MAX_MEM) {
      throw new Error('The backup KDF parameters are outside the supported range.');
    }
  }
  const key = scryptSync(
    passphrase,
    Buffer.from(backup.salt, 'base64'),
    32,
    N
      ? {
          N,
          r: typeof params.r === 'number' ? params.r : 8,
          p: typeof params.p === 'number' ? params.p : 1,
          maxmem: typeof params.maxmem === 'number' ? params.maxmem : 64 * 1024 * 1024,
        }
      : undefined,
  );
  const payload = decryptWithKey(key, backup);
  const version = typeof payload.version === 'number' ? payload.version : 1;
  if (version > CURRENT_BACKUP_VERSION) {
    throw new Error(
      `This backup was written by a newer version of OmniHilbras (format ${version}). Update OmniHilbras and import it again.`,
    );
  }
  return payload;
}

/**
 * Open a backup and turn a failure into a sentence the page can show as-is.
 *
 * A wrong passphrase, a damaged ciphertext and unparsable plaintext all look the same from the
 * outside and mean the same thing to the person: the file does not open. Envelopes that are not
 * this format, use another KDF, are damaged or come from a newer build keep their own explanation
 * instead of blaming the passphrase.
 */
export function openBackupFor(
  passphrase: string,
  backup: Loose,
): { ok: true; payload: Loose } | { ok: false; message: string } {
  try {
    return { ok: true, payload: openBackup(passphrase, backup) };
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const specific = message.startsWith('The backup') || message.startsWith('This backup');
    return {
      ok: false,
      message: specific ? message : 'The backup could not be opened with that passphrase.',
    };
  }
}
