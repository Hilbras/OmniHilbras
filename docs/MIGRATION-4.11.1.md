# Migrating to 4.11.1

4.11.1 fixes the desktop window, which 4.11.0 could open blank. The dashboard, gateway, CLI and API are
unchanged from 4.11.0.

## What was wrong

The 4.11.0 audit tightened the Electron navigation checks to compare an exact origin. That works for `http`
and `https` and not for this app: its pages are served from `app://omnihilbras`, a **non-special** URL scheme,
and `new URL('app://omnihilbras/dashboard/').origin` is the string `'null'`. The comparison therefore refused
every application URL and the protocol handler answered 404, so the window loaded an empty document.

Measured with `pnpm app:check` on 4.11.0: `unexpected title`, `nested dashboard shell: 0`, no window controls.
4.11.1 passes the same smoke (`app://omnihilbras/dashboard/` on an ephemeral port, 0 restarts).

## The fix

`isAppOrigin()` in `desktop/gateway-ipc.mjs` compares the **protocol and host** of the parsed URL with the
app's own, and is used by the navigation guard and the protocol handler. The sender check also accepts
`about:blank`, which is the window before its first document commits — the moment the preload reads
`gateway:port` synchronously; rejecting it produced `http://127.0.0.1:undefined`.

The check is still exact: `app://omnihilbras.evil.example/…` and `javascript:` are refused, and a foreign
renderer is rejected by WebContents identity before any URL is considered.

## Verifying it

```bash
pnpm app:check      # builds and drives the real binary; prints "app smoke passed"
pnpm verify
```

`tests/desktop-copy.test.js` pins the protocol/host comparison so the next "exact origin" edit cannot
reintroduce it.
