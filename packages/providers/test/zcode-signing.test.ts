import assert from 'node:assert/strict';
import {
  createCipheriv,
  createHash,
  createHmac,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  verify as verifyData,
} from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import {
  buildZcodeSignedHeaders,
  clearZcodeSigningKeyCache,
  parseZcodeSigningCredential,
  solveZcodePow,
  zcodeRequiresSigning,
} from '../src/zcode/signing.ts';

/**
 * ZCode client-signing v4, verified against a local mock of the handshake endpoint.
 *
 * The server side mirrors what docs/zcode-4-protocol.md says the provider does: check the handshake
 * HMAC, return an AES-GCM-encrypted Ed25519 private key, then verify the PoW and the Ed25519
 * signature over `apiKeyId\nts\nclientVersion\nsessionId\nnonce`.
 */
describe('zcode signing credential parsing', () => {
  it('splits an <apiKeyId>.<secret> API key', () => {
    const parsed = parseZcodeSigningCredential('abc123.secret-value');
    assert.deepEqual(parsed, {
      apiKeyId: 'abc123',
      secret: 'secret-value',
      credential: 'abc123.secret-value',
      handshakeField: 'apiKey',
    });
    assert.equal(zcodeRequiresSigning('abc123.secret-value', 'https://api.z.ai/api/anthropic'), true);
  });

  it('reads api_key from a three-part JWT', () => {
    const payload = Buffer.from(JSON.stringify({ api_key: 'the-key-id', user_id: 'u' })).toString('base64url');
    const jwt = `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`;
    const parsed = parseZcodeSigningCredential(jwt);
    assert.equal(parsed?.apiKeyId, 'the-key-id');
    assert.equal(parsed?.handshakeField, 'accessToken');
    assert.equal(parsed?.secret, jwt);
  });

  it('treats the Start Plan JWT (three parts) as unsigned', () => {
    const payload = Buffer.from(JSON.stringify({ user_id: 'u' })).toString('base64url');
    const jwt = `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`;
    assert.equal(parseZcodeSigningCredential(jwt), undefined);
    assert.equal(zcodeRequiresSigning(jwt, 'https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1'), false);
  });

  it('signs a chatglm.site host even without a parseable key', () => {
    assert.equal(zcodeRequiresSigning(undefined, 'https://api.chatglm.site/api/anthropic'), true);
  });
});

describe('zcode proof of work and handshake', () => {
  it('solves a PoW with the requested leading zero bits', () => {
    const pow = solveZcodePow({
      apiKeyId: 'key-1',
      appId: 'zcode',
      sessionId: 'sess',
      ts: '1700000000000',
      powBits: 8,
    });
    const prefix = createHash('sha256').update('key-1\nzcode\nsess\n1700000000000').digest('hex').slice(0, 32);
    const hash = createHash('sha256').update(`${prefix}\n${pow}`).digest();
    assert.equal(hash[0], 0);
  });

  it('builds headers the provider can verify (local handshake mock)', async () => {
    clearZcodeSigningKeyCache();
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' });
    const apiKeyId = 'id-42';
    const secret = 'shh';

    const server = createServer((request, response) => {
      let raw = '';
      request.on('data', (chunk) => {
        raw += chunk;
      });
      request.on('end', () => {
        const body = JSON.parse(raw) as { apiKey?: string; nonce: string; sig: string; ts: string };
        // Verify the handshake HMAC exactly as the protocol describes.
        const key = Buffer.from(
          hkdfSync(
            'sha256',
            Buffer.from(secret),
            Buffer.from('WD_CLIENT_SIGN_KDF_SALT'),
            Buffer.from('getSignKey_hmac'),
            32,
          ),
        );
        const expected = createHmac('sha256', key)
          .update(`get_sign_key\n${apiKeyId}\n${body.ts}\n${body.nonce}`)
          .digest('base64');
        if (body.sig !== expected) {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ code: 1000, msg: 'bad signature', success: false }));
          return;
        }
        // Encrypt the Ed25519 private key: iv(12) || AES-256-GCM ciphertext || tag(16), AAD = apiKeyId.
        const kdf = Buffer.from(
          hkdfSync(
            'sha256',
            Buffer.from(apiKeyId),
            Buffer.from('WD_CLIENT_SIGN_KDF_SALT'),
            Buffer.from('ed25519_priv'),
            32,
          ),
        );
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', kdf, iv);
        cipher.setAAD(Buffer.from(apiKeyId));
        const ciphertext = Buffer.concat([cipher.update(pkcs8), cipher.final()]);
        const tag = cipher.getAuthTag();
        const privateCipher = Buffer.concat([iv, ciphertext, tag]).toString('base64');
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ code: 200, data: { privateCipher } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const credential = { apiKeyId, secret, credential: `${apiKeyId}.${secret}`, handshakeField: 'apiKey' as const };
      const headers = await buildZcodeSignedHeaders(credential, origin, {
        clientVersion: '4.2.1',
        fetchImpl: fetch,
        handshakeUrl: `${origin}/api/paas/c1f3a7e2/v2/client/get_sign_key`,
      });
      assert.equal(headers['X-App-Id'], 'zcode');
      assert.equal(headers['X-Client-Version'], '4.2.1');
      assert.ok(
        headers['X-Client-Sig'] && headers['X-Session-Id'] && headers['X-Client-Pow'] && headers['X-Client-Ts'],
      );

      // Verify the Ed25519 signature over the documented tuple.
      const message = Buffer.from(
        `${apiKeyId}\n${headers['X-Client-Ts']}\n4.2.1\n${headers['X-Session-Id']}\n${headers['X-Client-Nonce']}`,
        'utf8',
      );
      const ok = verifyData(null, message, publicKey, Buffer.from(headers['X-Client-Sig'], 'base64'));
      assert.equal(ok, true, 'signature must verify with the handshake key');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      clearZcodeSigningKeyCache();
    }
  });
});
