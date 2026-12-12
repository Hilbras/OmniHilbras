/**
 * Qoder's body encoding: base64 → third-reversal → custom alphabet.
 *
 * The chat endpoint is reached with `&Encode=1`, and the signature is computed over the encoded
 * bytes, so this has to happen before COSY signing.
 */
const STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const CUSTOM = '_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!';

const MAP: Record<string, string> = {};
for (let index = 0; index < 64; index += 1) MAP[STD[index] as string] = CUSTOM[index] as string;
MAP['='] = '$';

export function qoderEncodeBody(plaintext: Buffer | string): string {
  const bytes = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext;
  const base = bytes.toString('base64');
  const part = Math.floor(base.length / 3);
  const rearranged = base.slice(base.length - part) + base.slice(part, base.length - part) + base.slice(0, part);
  let output = '';
  for (const character of rearranged) output += MAP[character] ?? character;
  return output;
}
