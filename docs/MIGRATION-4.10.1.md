# Migrating to 4.10.1

4.10.1 fixes `Cannot connect to API: write EPIPE` against a local gateway. Both local servers kept Node's
default **5-second** idle keep-alive window, and the clients this gateway serves pool their sockets and send
the next request seconds later. When a pooled socket is reused at the moment the server closes it, the caller's
write fails with `EPIPE` — and an agent reports that instead of the answer.

No route, field or setting changed. Upgrading and restarting the gateway is the whole action.

## What was measured

ZCode's own log, for a provider pointed at the shipped dashboard proxy (`http://localhost:20137/v1`), holds
three failures in one day of agent turns:

```
statusMessage: Cannot connect to API: write EPIPE
cause: { errno: -32, code: 'EPIPE', syscall: 'write' }
url:   http://localhost:20137/v1/chat/completions
```

They cluster while TokenRouter was slow and the agent's iterations were seconds apart — the gap in which a
pooled socket is reused. Both servers were running with Node's defaults, which close an idle socket at about
5 s: measured on Node 26, a 5.5 s gap still reused the socket, and a 6 s gap did not.

The race itself is a race, and it is not claimed to be reproduced deterministically. What is reproducible is
the 5 s close that makes it possible, and that is what this release removes.

## The change

Both servers now keep an idle socket for **65 seconds** (`keepAliveTimeout`), with `headersTimeout` at 75
seconds — above the keep-alive value, which Node requires. 65 s is longer than any of these clients keeps a
free socket, so the **client** always closes first, and a client is the side that can retry transparently.

- `Kernel/API/src/server.ts` — the gateway's inbound server.
- `cli/server-src/static.mjs` — the shipped dashboard proxy that fronts it on `20137`.

The numbers are asserted by `tests/cli-dashboard-proxy.test.js`: it holds one keep-alive socket idle for 7
seconds, longer than the old default and far below the new one, then requires the next request to reuse it.
That test fails on 4.10.0's servers and passes on 4.10.1's — checked against a running 4.9.2 install as well.

## No action beyond upgrading

Existing connections, keys, models and usage records are untouched. The fix lives in the server process, so a
gateway that is already running keeps the old window until it is restarted:

```bash
npm i -g @hilbras/omnihilbras@4.10.1
omnihilbras            # restart what is running now
```

If you use the desktop app, its bundled gateway gets the fix with the next app build.

## Verifying it

The symptom is intermittent, so the check is the socket property rather than waiting for a failure:

```bash
node --test tests/cli-dashboard-proxy.test.js
```

or, against a running instance, reuse one keep-alive socket after seven idle seconds and confirm the response
still arrives on it (`response.reusedSocket === true`). Before this release that request opened a new socket,
because the server had already closed the old one.
