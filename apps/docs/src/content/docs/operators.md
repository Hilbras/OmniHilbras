---
title: Operator surfaces
description: How proxy pools apply to provider egress, and what the stored tunnel and interception profiles do.
---

The dashboard has three operator pages that read from the gateway: **Proxy pools**, **Tunnels** and
**MITM**. Proxy pools are applied to provider egress; tunnels and interception profiles are stores.
Nothing is started, bound or spawned for the latter two — the records survive a backup and show an
operator exactly what is configured.

## Proxy pools

A pool is a named list of proxy URLs:

```json
{
  "id": "corp",
  "name": "Corporate egress",
  "proxies": ["http://user:pass@proxy.example:8080", "socks5://socks.example:1080"],
  "strategy": "round-robin",
  "enabled": true
}
```

Entries must be `http`, `https`, `socks4`, `socks5` or `socks5h` URLs, optionally with
`user:pass@`. The gateway stores the record sealed; every response redacts credentials to
`***:***` and adds `proxy` (the first entry) and `size` for the list page.

A connection whose `proxyPool` is anything other than `none` is routed through that pool:

- **http:// and https:// entries are applied** through an undici CONNECT tunnel, round-robin per
  request, with one warm connection pool per proxy URL. Target TLS is still verified against the
  provider, not the proxy.
- **SOCKS entries are stored but not applied yet.** Because there is no built-in dispatcher for
  them, a pool with only SOCKS entries refuses dispatch with `POLICY_DENIED` instead of silently
  going direct. A mixed pool uses its HTTP(S) entries.
- A missing or disabled pool likewise refuses dispatch with the reason (`does not exist` /
  `is disabled`).

The provider request — including its `Authorization` header and prompt — travels through the proxy.
Only point a connection at a proxy you trust with that traffic. Routing metrics do not distinguish
proxied from direct requests.

## Tunnels

A tunnel records the provider, the token and the public URL.

```json
{ "id": "edge", "provider": "cloudflare", "token": "…", "publicUrl": "https://edge.example" }
```

The token is never returned: responses carry `hasToken`. Editing a tunnel without sending `token`
keeps the stored one.

## MITM profiles

An interception profile stores the listening port and the CA certificate path:

```json
{ "id": "proxy", "port": 8080, "certPath": "/path/to/ca.pem", "enabled": false }
```

The port must be an integer between 1 and 65535; the default is 8080. Nothing is started or bound —
the record exists so an external proxy can be configured against it deliberately.

## API

All three collections share one contract:

| Method | Path | Result |
|---|---|---|
| `GET` | `/v1/proxy-pools` | `{ object: "list", data: [...] }` |
| `GET` | `/v1/proxy-pools/:id` | `{ proxyPool }` |
| `POST` | `/v1/proxy-pools` | `201 { record }` |
| `PUT`/`PATCH` | `/v1/proxy-pools/:id` | `{ record }` |
| `DELETE` | `/v1/proxy-pools/:id` | `{ deleted: true, id }` |

The same routes exist at `/v1/tunnels` and `/v1/mitm`. The identifier is the key: posting an existing
id replaces that record, matching v4.

## Storage and backup

Records live in the settings table (`v5.proxyPools`, `v5.tunnels`, `v5.mitm`) as vault-sealed
envelopes. The gateway's credential vault key comes from the installation keyfile, so the SQLite file
alone never contains a proxy password or a tunnel token in clear.

`POST /v1/backup/export` opens the records into the encrypted backup envelope and the import seals
them again with the restoring installation's key, so a backup restores on a different machine. The
backup reports their count in `sections.operatorRecords`.
