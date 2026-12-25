import type { Connection } from '@omnihilbras/contract';
import type { CredentialVault } from '@omnihilbras/core';
import {
  connectionModelIds,
  credentialBearer,
  listConnections,
  nowIso,
  openConnectionCredential,
  setConnectionCatalog,
  setConnectionEnabled,
} from '@omnihilbras/core';
import { effectiveBaseUrl, listKiroModels, probeProvider } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { fail, isViewer, requireOwner } from '../../http.ts';
import { refreshConnectionCatalog } from '../../kiro-catalog.ts';
import { persistModelMeta } from '../../model-meta.ts';
import { manifestProbeOptions, manifestProbeTarget } from '../../probe-options.ts';
import { readConnectionQuota } from '../../quota.ts';
import { writeJsonSetting } from '../../v4.ts';
import { type CompatDeps, type Loose, readBody } from './types.ts';

function patchConnectionData(db: Database, id: string, patch: Loose): Connection | undefined {
  const row = db.prepare('SELECT data FROM connections WHERE id = ?').get(id) as unknown as
    | { data: string }
    | undefined;
  if (!row) return undefined;
  const data = JSON.parse(row.data) as Loose;
  db.prepare('UPDATE connections SET data = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify({ ...data, ...patch }),
    nowIso(),
    id,
  );
  return listConnections(db).find((connection) => connection.id === id);
}

function connectionApiKey(connection: Connection, vault: CredentialVault | undefined): string | undefined {
  const sealed = (connection as unknown as Loose).credential;
  if (typeof sealed !== 'string' || !vault) return undefined;
  return credentialBearer(
    openConnectionCredential(vault, connection.id, sealed, {
      endpoint: (connection as unknown as Loose).endpoint,
      endpointHash: (connection as unknown as Loose).credentialEndpointHash,
    }),
  );
}

/** Connection sub-routes the v4 detail page calls: check, models, enabled, strategy, quota. */
export function registerConnectionRoutes({ app, db, vault, registry, onChanged, toV4 }: CompatDeps): void {
  // ── Connection sub-routes ──────────────────────────────────────────────────

  /** The Add-account dialog's Check button: test a candidate key without saving it. */
  app.post('/v1/connections/:providerId/check', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const providerId = c.req.param('providerId');
    const manifest = registry?.get(providerId);
    if (!manifest) return fail(c, 'NOT_SUPPORTED', 'This provider has no manifest.');
    const apiKey = typeof parsed.value.apiKey === 'string' ? parsed.value.apiKey : undefined;
    const baseUrl =
      typeof parsed.value.endpoint === 'string' && parsed.value.endpoint ? parsed.value.endpoint : manifest.baseUrl;
    if (manifest.catalog?.kind === 'kiro') {
      if (!apiKey) return fail(c, 'INVALID_REQUEST', 'A Kiro API key is required.');
      const started = Date.now();
      const catalog = await listKiroModels({ accessToken: apiKey, authMethod: 'api_key', region: 'us-east-1' }).catch(
        () => null,
      );
      if (!catalog) return fail(c, 'PROVIDER_ERROR', 'Kiro refused the API key or returned no models.');
      return c.json({
        providerId,
        valid: true,
        checkedAt: nowIso(),
        latencyMs: Date.now() - started,
      });
    }
    const probe = await probeProvider(
      manifestProbeTarget(manifest, { baseUrl, ...(apiKey ? { apiKey } : {}) }),
      manifestProbeOptions(manifest),
    );
    if (!probe.ok) {
      return fail(c, 'PROVIDER_ERROR', `The provider refused the credential (${probe.status}).`, {
        provider: providerId,
        status: probe.status,
        ...((probe.message ?? probe.error) ? { providerMessage: probe.message ?? probe.error } : {}),
        ...(probe.providerCode ? { providerCode: probe.providerCode } : {}),
        ...(probe.hint ? { hint: probe.hint } : {}),
        ...(probe.retryAfterMs === undefined ? {} : { retryAfterMs: probe.retryAfterMs }),
      });
    }
    return c.json({
      providerId,
      valid: true,
      checkedAt: nowIso(),
      latencyMs: probe.latencyMs,
    });
  });

  app.post('/v1/connections/:id/models', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const added = Array.isArray(parsed.value.modelIds) ? parsed.value.modelIds.map(String) : [];
    const existing = listConnections(db).find((item) => item.id === c.req.param('id'));
    if (!existing) return fail(c, 'NOT_FOUND', 'Connection not found.');
    const probe = ((existing as unknown as Loose).probe ?? {}) as { models?: string[]; verifiedAt?: string };
    const models = [...new Set([...connectionModelIds(existing), ...added])];
    // A hand-added id must not turn an unverified account into a "verified" one; it joins the public
    // catalog in that case, and only a checked connection's `probe` carries a verifiedAt.
    const saved = patchConnectionData(
      db,
      existing.id,
      probe.verifiedAt ? { probe: { ...probe, models } } : { catalog: { models, fetchedAt: nowIso() } },
    );
    onChanged?.();
    return saved ? c.json({ connection: toV4(saved) }) : fail(c, 'NOT_FOUND', 'Connection not found.');
  });

  app.delete('/v1/connections/:id/models', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const removed = new Set(Array.isArray(parsed.value.modelIds) ? parsed.value.modelIds.map(String) : []);
    const existing = listConnections(db).find((item) => item.id === c.req.param('id'));
    if (!existing) return fail(c, 'NOT_FOUND', 'Connection not found.');
    const probe = ((existing as unknown as Loose).probe ?? {}) as { models?: string[]; verifiedAt?: string };
    const models = removed.size === 0 ? [] : connectionModelIds(existing).filter((model) => !removed.has(model));
    const saved = patchConnectionData(
      db,
      existing.id,
      probe.verifiedAt ? { probe: { ...probe, models } } : { catalog: { models, fetchedAt: nowIso() } },
    );
    onChanged?.();
    return saved ? c.json({ connection: toV4(saved) }) : fail(c, 'NOT_FOUND', 'Connection not found.');
  });

  app.post('/v1/connections/:id/models/refresh', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const existing = listConnections(db).find((item) => item.id === c.req.param('id'));
    if (!existing) return fail(c, 'NOT_FOUND', 'Connection not found.');
    const manifest = registry?.get(existing.providerId);
    if (!manifest) return fail(c, 'NOT_SUPPORTED', 'This provider has no manifest.');
    if (manifest.catalog) {
      const catalog = await refreshConnectionCatalog(db, vault, existing, manifest);
      if (!catalog.ok) {
        return fail(c, 'PROVIDER_ERROR', catalog.error ?? 'The provider refused the model catalog request.');
      }
      onChanged?.();
      const saved = listConnections(db).find((item) => item.id === existing.id);
      return saved ? c.json({ connection: toV4(saved) }) : fail(c, 'NOT_FOUND', 'Connection not found.');
    }
    const apiKey = connectionApiKey(existing, vault);
    // A v4-imported endpoint is the site origin; the manifest knows the API prefix the adapter
    // needs. A custom endpoint on another origin is kept (`effectiveBaseUrl`).
    const baseUrl = effectiveBaseUrl(
      manifest.baseUrl,
      typeof (existing as unknown as { endpoint?: unknown }).endpoint === 'string'
        ? (existing as unknown as { endpoint: string }).endpoint
        : undefined,
    );
    const probe = await probeProvider(
      manifestProbeTarget(manifest, { baseUrl, ...(apiKey ? { apiKey } : {}) }),
      manifestProbeOptions(manifest),
    );
    /*
     * A provider with a public catalog (Hugging Face, NVIDIA) answers `/models` even when this token
     * is refused. Storing that read is not a false success — the list is fresh, and Test still reports
     * the credential refusal — so the button updates what it actually read. With no catalog there is
     * nothing to show and the refusal is the whole answer.
     */
    if (!probe.ok) {
      if (probe.models.length > 0) {
        setConnectionCatalog(db, existing.id, probe.models, probe.modelMeta);
        onChanged?.();
        const saved = listConnections(db).find((item) => item.id === existing.id);
        return saved
          ? c.json({
              connection: toV4(saved),
              warning:
                probe.message ??
                probe.error ??
                `The credential was refused (${probe.status}); the public catalog was still read.`,
            })
          : fail(c, 'NOT_FOUND', 'Connection not found.');
      }
      return fail(c, 'PROVIDER_ERROR', `The provider refused the model catalog request (${probe.status}).`, {
        provider: existing.providerId,
        status: probe.status,
        ...((probe.message ?? probe.error) ? { providerMessage: probe.message ?? probe.error } : {}),
        ...(probe.providerCode ? { providerCode: probe.providerCode } : {}),
        ...(probe.hint ? { hint: probe.hint } : {}),
        ...(probe.retryAfterMs === undefined ? {} : { retryAfterMs: probe.retryAfterMs }),
      });
    }
    const saved = patchConnectionData(db, existing.id, {
      probe: { verifiedAt: nowIso(), models: probe.models, latencyMs: probe.latencyMs },
    });
    persistModelMeta(db, existing.id, probe.modelMeta);
    onChanged?.();
    return saved ? c.json({ connection: toV4(saved) }) : fail(c, 'NOT_FOUND', 'Connection not found.');
  });

  app.put('/v1/connections/:id/enabled', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    if (typeof parsed.value.enabled !== 'boolean') return fail(c, 'INVALID_REQUEST', 'enabled must be a boolean.');
    if (!setConnectionEnabled(db, c.req.param('id'), parsed.value.enabled))
      return fail(c, 'NOT_FOUND', 'Connection not found.');
    const saved = listConnections(db).find((item) => item.id === c.req.param('id'));
    onChanged?.();
    return saved ? c.json({ connection: toV4(saved) }) : fail(c, 'NOT_FOUND', 'Connection not found.');
  });

  app.put('/v1/connections/:id/responsibility', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const responsibility = {
      ...(typeof parsed.value.owner === 'string' && parsed.value.owner ? { owner: parsed.value.owner } : {}),
      ...(typeof parsed.value.purpose === 'string' && parsed.value.purpose ? { purpose: parsed.value.purpose } : {}),
    };
    const saved = patchConnectionData(db, c.req.param('id'), { responsibility });
    return saved ? c.json({ connection: toV4(saved) }) : fail(c, 'NOT_FOUND', 'Connection not found.');
  });

  app.put('/v1/connections/:id/resilience', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const existing = listConnections(db).find((item) => item.id === c.req.param('id'));
    if (!existing) return fail(c, 'NOT_FOUND', 'Connection not found.');
    const current = ((existing as unknown as Loose).resilience ?? {}) as Loose;
    const saved = patchConnectionData(db, existing.id, { resilience: { ...current, ...parsed.value } });
    return saved ? c.json({ connection: toV4(saved) }) : fail(c, 'NOT_FOUND', 'Connection not found.');
  });

  app.put('/v1/providers/:id/strategy', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const strategy = parsed.value.strategy;
    if (strategy !== 'priority' && strategy !== 'round-robin' && strategy !== 'fastest') {
      return fail(c, 'INVALID_REQUEST', 'strategy must be priority, round-robin or fastest.');
    }
    writeJsonSetting(db, `v4.strategy.${c.req.param('id')}`, strategy);
    // The router reads the strategy when it is built, so a change applies to the next request.
    onChanged?.();
    return c.json({ providerId: c.req.param('id'), strategy });
  });

  app.get('/v1/connections/:id/quota', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    // A quota read calls the provider's meter with the stored credential: an operator action.
    if (isViewer(c)) return fail(c, 'FORBIDDEN', 'A viewer API key cannot read a live provider quota.');
    const connection = listConnections(db).find((item) => item.id === c.req.param('id'));
    if (!connection) return fail(c, 'NOT_FOUND', 'Connection not found.');
    const manifest = registry?.get(connection.providerId);
    if (!manifest) return fail(c, 'NOT_SUPPORTED', 'This provider has no manifest.');
    try {
      const reading = await readConnectionQuota(db, vault, connection, manifest);
      return c.json({ object: 'quota' as const, ...reading });
    } catch (error) {
      return fail(
        c,
        'NOT_SUPPORTED',
        error instanceof Error ? error.message : 'This account has no readable allowance.',
        {
          provider: connection.providerId,
        },
      );
    }
  });
}
