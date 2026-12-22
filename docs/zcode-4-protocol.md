# ZCode client-signing v4 — protocol notes (2026-12-22)

Reference: the installed ZCode desktop app **4.2.1** (`/opt/ZCode/resources/glm/zcode.cjs`, a
bundled JS file — the code below is a behavioural description extracted from it, not copied). This
is what a ZCode coding-plan API-key client has to do to call the business endpoints.

## Two access modes — only one signs

| Access | Signing v4 | Endpoint |
|---|---|---|
| Zhipu **account** in `start-plan` / `off-peak` / `highspeed` mode (the Start Plan JWT) | **No** | the account's own endpoint (`/api/v1/zcode-plan/anthropic/v1`), reached through the routing map below |
| `zhipu-coding-plan-api-key`, account `individual-coding-plan` / `team-coding-plan`, or a host in `api.chatglm.site` / `zcode.chatglm.site` | **Yes** | mapped `…/ultra-zai/anthropic/v1` (or `/ultra/…`) |

The `provider endpoint routing` service calls `GET /api/v1/agent/configs` (responses carry
`codingPlanSignature.enable` and `proxyEndpoint.mapping[]` entries `{from, to, zcodeAuthorizationHeader}`)
and rewrites the request's URL from the mapped `from` to the mapped `to`. When the mapping entry
includes `zcodeAuthorizationHeader`, the request also gets `X-ZCode-Authorization: Bearer <account JWT>`.

## Signing v4 (for coding-plan API keys)

Constants:
- Handshake URL: `<credential origin>/api/paas/c1f3a7e2/v2/client/get_sign_key` (POST, HTTPS only).
  Measured live: it lives on the **API-key origin** — `https://api.z.ai` for a Z.ai key,
  `https://open.bigmodel.cn` for a BigModel key — not on `zcode.z.ai` (404 there). A fake key
  answered `200 {"code":1000,"msg":"身份验证失败。"}` there, which is the protocol response.
- `appId` = `zcode`, HKDF salt = `WD_CLIENT_SIGN_KDF_SALT`, HKDF info = `ed25519_priv`
- Handshake HMAC info = `getSignKey_hmac`
- PoW bits = `8`, nonce bytes = `16` (`powBits`, `pIa` in the bundle)
- Required request header: `X-Session-Id` (a per-request session id; the signing fails without it)

### 1. Handshake (`performHandshake`)

1. Generate `ts = Date.now()` (milliseconds as a string) and `nonce = 16 random bytes hex`.
2. `secret` is the API key (`apiKeyId.secret` split at the single `.`), or for the JWT-shaped token
   the base64url parts `{api_key}` → `apiKeyId`, `secret` = the whole token, `handshakeField = "accessToken"`.
3. `sig = HMAC-SHA256(key = HKDF(secret, salt = "WD_CLIENT_SIGN_KDF_SALT", info = "getSignKey_hmac"), msg = "get_sign_key\n<apiKeyId>\n<ts>\n<nonce>")` → base64.
4. `POST <handshakeUrl>` with headers `Authorization: <credential>`, `Content-Type: application/json`,
   body `{ [handshakeField]: credential, nonce, sig, ts }` (field `apiKey` for the split key form,
   `accessToken` for the JWT form).
5. Response `{ code: 200, data: { privateCipher } }`. `privateCipher` is base64 of
   `iv(12) || AES-256-GCM( key = HKDF(apiKeyId, salt = "WD_CLIENT_SIGN_KDF_SALT", info = "ed25519_priv"), ad = apiKeyId, plaintext = pkcs8 DER Ed25519 private key )`.

### 2. Signed request (`sendSigned`)

1. `ts = Date.now()`, `nonce = 16 random hex bytes`.
2. `pow = solvePoW({ apiKeyId, appId: "zcode", sessionId, ts, powBits: 8 })`:
   - `n = hex(SHA-256("<apiKeyId> <appId> <sessionId> <ts>")).slice(0, 32)`
   - for counter `i` from 0: candidate `a = nonce(12 random bytes hex) + hex8(i)`; if
     `SHA-256(n + "\n" + a)` has at least `powBits` leading zero bits → return `a`.
3. `sig = Ed25519-sign(privateKey, "<apiKeyId>\n<ts>\n<clientVersion>\n<sessionId>\n<nonce>")` → base64.
4. Set headers on the business request:
   - `X-Client-Ts: <ts>`
   - `X-Client-Version: <clientVersion>` (from `X-ZCode-App-Version`, e.g. `4.2.1`)
   - `X-Client-Sig: <sig>`
   - `X-Session-Id: <sessionId>`
   - `X-Client-Nonce: <nonce>`
   - `X-App-Id: zcode`
   - `X-Client-Pow: <pow>`

If the endpoint rejects the signature (`verify_rejected`), the app invalidates the cached private
key, re-handshakes once, retries, and on a second rejection enters a bypass mode that sends the
request unsigned for that signer generation.

## What this means for OmniHilbras

**Implemented (5.6.0):** `packages/providers/src/zcode/signing.ts` — credential parsing
(`<apiKeyId>.<secret>` vs the three-part JWT), the handshake (HKDF + HMAC + AES-GCM open of the
Ed25519 key), the PoW solver, and `buildZcodeSignedHeaders`. The anthropic-wire adapter signs ZCode
API-key requests per request; the gateway routes an API-key ZCode connection to the Z.ai coding-plan
base (`https://api.z.ai/api/anthropic/v1`) when its saved endpoint is still the Start Plan one. The
card accepts OAuth or an API key. Unit tests (`packages/providers/test/zcode-signing.test.ts`) run
the handshake against a local mock and verify the Ed25519 signature over the documented tuple.


- **Start Plan (account JWT) is not blocked by signing at all.** The stored account JWT works on
  the old `/api/v1/zcode-plan/anthropic/v1` endpoint; the app's own code does not sign that mode.
  The `{"code":1005,"msg":"Insufficient Start Plan balance…"}` the live test got is the provider's
  real account state, not a protocol rejection.
- **Coding-plan API keys** (the `apiKeyId.secret` shape) need the signing v4 flow above; without it
  they get `SERVICE_AUTHENTICATION_INVALID` (4011) or `token expired or incorrect` (401).
- The account JWT found in the workspace was issued 2026-12-11 with no `exp` claim; the 4.0 `/ultra`
  endpoints rejected it because that mode expects the signing-v4 headers, not because it expired.

## Live probes that produced these notes

| Probe | Result |
|---|---|
| `GET /api/v1/agent/configs` (no auth) | 200, `codingPlanSignature.enable = true`, mapping `open.bigmodel.cn/... → /api/v1/ultra/...`, `api.z.ai/... → /api/v1/ultra-zai/...` |
| `POST /api/v1/ultra-zai/anthropic/v1/messages` no auth | 401 `SERVICE_AUTHENTICATION_INVALID` type `4011` |
| same with `Bearer <stored JWT>` | 401 `token expired or incorrect` |
| same with `X-ZCode-Authorization: Bearer <JWT>` | 401 `SERVICE_AUTHENTICATION_INVALID` |
| old `/api/v1/zcode-plan/anthropic/v1/messages` with `Bearer <JWT>` | 200 `{"code":1005,"msg":"Insufficient Start Plan balance…"}` |
