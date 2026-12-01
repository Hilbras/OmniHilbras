# Migrating to 4.11.4

Two fixes for the Nous Research sign-in. The first is why a completed grant could be discarded; the second is
why a slow approval could be reported as unfinished even when the gateway still held a valid session. No route
or stored record changed shape.

## A completed OAuth sign-in is not re-probed

`validateOnSave` ran the Nous API-key probe after the device flow completed. That probe asks for a free model
and treats a `403` as an invalid key. An account whose free probe model is unavailable therefore had a grant
the portal had just approved discarded, and the dialog reported **"Sign-in did not finish"**. The token
exchange had already proved the grant; the probe was answering a different question.

The policy is now `validateOnSave: 'api-key'`: a pasted key is still proved with the 1-token inference, while
an OAuth credential is stored on the strength of its exchange. OpenCode Go, which has the same dual-mode card,
uses the same policy.

`Kernel/API/test/nous-flow.test.js` pins it: a completed sign-in whose probe answers `403` ends `connected`
with the credential saved. `Kernel/API/test/provider-resolver.test.js` asserts that the policy validates an
API key and does not validate an OAuth grant.

The first request on the saved account may still be refused if the account has no access to the model asked
for. That refusal now appears as a provider error on the request, not as a lost sign-in.

## The dialog follows the device code's lifetime

The OAuth dialog waited a fixed five minutes. Nous now issues a ten-minute device code, so an approval at
minute six was reported as unfinished while the gateway's session was still valid. The device-flow dialog now
uses the `expiresAt` returned by the gateway, clamped to between one and fifteen minutes; redirect flows keep
their existing five-minute wait. The timeout message names the link rather than saying the sign-in merely
timed out.

## Verifying it

```bash
pnpm verify
node --test Kernel/API/test/nous-flow.test.js Kernel/API/test/provider-resolver.test.js
```
