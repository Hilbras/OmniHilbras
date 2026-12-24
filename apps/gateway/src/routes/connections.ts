import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Connection } from '@omnihilbras/contract';
import { connectionInputSchema } from '@omnihilbras/contract';
import {
  boundCredentialFields,
  type CredentialVault,
  connectionNameTaken,
  createConnection,
  credentialBearer,
  deleteConnection,
  getConnection,
  listConnections,
  newId,
  openConnectionCredential,
  readConnectionData,
  setConnectionCatalog,
  setConnectionEnabled,
  setConnectionProbe,
  uniqueConnectionName,
  updateConnection,
} from '@omnihilbras/core';
import { effectiveBaseUrl, listKiroModels, type ProviderRegistry, probeProvider } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { z } from 'zod';
import type { AppEnv } from '../context.ts';
import { CUSTOM_WIRE_PROVIDER, customProviderForEndpoint, isCustomProviderId } from '../custom-providers.ts';
import { fail, readJson, requireOwner } from '../http.ts';
import { refreshConnectionCatalog } from '../kiro-catalog.ts';
import { persistModelMeta } from '../model-meta.ts';
import { manifestProbeOptions, manifestProbeTarget } from '../probe-options.ts';
import { isKeylessManifest, v4Connection } from '../v4.ts';

const patchSchema = z.object({ enabled: z.boolean() });

const v4ConnectionInput = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  // The v4 Add-key dialog sends no endpoint; the manifest's own base URL is the correct default.
  endpoint: z.string().min(1).optional(),
  priority: z.number().int().nonnegative().optional(),
  apiKey: z.string().min(1).optional(),
  credential: z.literal('none').optional(),
  proxyPool: z.string().optional(),
  modelPolicy: z.string().optional(),
});

async function bounded<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)} s.`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface SavedProbe {
  ok: boolean;
  latencyMs: number;
  models: string[];
  error?: string;
  message?: string;
  providerCode?: string;
  hint?: string;
  retryAfterMs?: number;
  status?: number;
}

/**
 * Persist what a probe established.
 *
 * An accepted check writes `probe` — the only field credential state and provider health read. A
 * refused completion that still read a public catalog writes `catalog` and its model metadata, so the
 * page shows the models without claiming the token works. The two are deliberately separate: a public
 * `/models` (Hugging Face, NVIDIA) says nothing about whether this key may use them.
 */
function storeProbeOutcome(
  db: Database,
  connectionId: string,
  probe: {
    ok: boolean;
    models: string[];
    latencyMs: number;
    modelMeta?: Record<string, Record<string, unknown>>;
  },
): void {
  if (probe.ok) {
    /**
     * A successful completion probe whose catalog read came back empty must not erase the saved
     * list. NVIDIA's `/models` occasionally answers an empty body while the chat completion still
     * works; writing `models: []` then made every saved model unreachable ("no route for model")
     * until the next successful catalog read. An empty result keeps the previous list instead.
     */
    const stored = db.prepare('SELECT data FROM connections WHERE id = ?').get(connectionId) as
      | { data: string }
      | undefined;
    let previous: string[] = [];
    try {
      const data = stored ? (JSON.parse(stored.data) as Record<string, unknown>) : {};
      const p = (data.probe as { models?: unknown } | undefined)?.models;
      if (Array.isArray(p)) previous = p.filter((id): id is string => typeof id === 'string');
    } catch {
      previous = [];
    }
    const models = probe.models.length > 0 ? probe.models : previous;
    setConnectionProbe(db, connectionId, {
      verifiedAt: new Date().toISOString(),
      models,
      latencyMs: probe.latencyMs,
    });
  } else if (probe.models.length > 0) {
    setConnectionCatalog(db, connectionId, probe.models);
  }
  if (probe.modelMeta && Object.keys(probe.modelMeta).length > 0) {
    persistModelMeta(db, connectionId, probe.modelMeta);
  }
}

/**
 * Probe one saved connection and persist what it said.
 *
 * Shared by the row Test button and the bulk Test all route so the two cannot disagree about which
 * account was tested, which probe mode to use, or whether the catalog was refreshed.
 */
export async function probeSavedConnection(
  db: Database,
  vault: CredentialVault | undefined,
  connection: Connection,
  manifest: ReturnType<ProviderRegistry['get']> & object,
  options: { timeoutMs?: number; force?: boolean } = {},
): Promise<SavedProbe> {
  if (manifest.catalog) {
    const catalog = await refreshConnectionCatalog(db, vault, connection, manifest);
    return {
      ok: catalog.ok,
      latencyMs: catalog.latencyMs,
      models: catalog.models,
      ...(catalog.ok ? {} : { error: catalog.error ?? 'The provider refused the model catalog request.' }),
    };
  }
  const sealed = (connection as Record<string, unknown>).credential;
  let apiKey: string | undefined;
  if (typeof sealed === 'string' && vault) {
    apiKey = credentialBearer(
      openConnectionCredential(vault, connection.id, sealed, {
        endpoint: (connection as unknown as Record<string, unknown>).endpoint,
        endpointHash: (connection as unknown as Record<string, unknown>).credentialEndpointHash,
      }),
    );
  }
  const probeOptions = manifestProbeOptions(manifest);
  // Probe the base the route actually uses, not the manifest default: a custom endpoint (or a v4
  // origin repaired against the manifest) must be the one under test.
  const baseUrl = effectiveBaseUrl(
    manifest.baseUrl,
    typeof (connection as unknown as { endpoint?: unknown }).endpoint === 'string'
      ? (connection as unknown as { endpoint: string }).endpoint
      : undefined,
  );
  const probe = await probeProvider(manifestProbeTarget(manifest, { baseUrl, ...(apiKey ? { apiKey } : {}) }), {
    ...probeOptions,
    // A forced check must make a request; a credential-mode catalogue read can pass on a revoked session.
    ...(options.force && probeOptions.mode === 'credential' ? { mode: 'models' as const } : {}),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  storeProbeOutcome(db, connection.id, probe);
  return {
    ok: probe.ok,
    latencyMs: probe.latencyMs,
    models: probe.models,
    ...(probe.error ? { error: probe.error } : {}),
    ...(probe.message ? { message: probe.message } : {}),
    ...(probe.providerCode ? { providerCode: probe.providerCode } : {}),
    ...(probe.hint ? { hint: probe.hint } : {}),
    ...(probe.retryAfterMs === undefined ? {} : { retryAfterMs: probe.retryAfterMs }),
    status: probe.status,
  };
}

export function registerConnectionRoutes(
  app: OpenAPIHono<AppEnv>,
  db: Database,
  vault: CredentialVault | undefined,
  registry: ProviderRegistry | undefined,
  onChanged?: () => void,
): void {
  // Single-connection responses keep the full record (the dashboard's save flow reads `probe.models`);
  // only the list route trims it.
  const publicConnection = (connection: Connection, includeModelMeta = true) =>
    v4Connection(db, connection, {
      keyless: isKeylessManifest(registry?.get(connection.providerId)),
      includeModelMeta,
    });

  app.get('/v1/connections', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    // Account lists need ids, health and counts; per-model metadata makes the list ~1 MB and is only
    // used by the provider detail page, which asks for it with `?meta=1`.
    const includeModelMeta = c.req.query('meta') === '1';
    return c.json({
      object: 'list' as const,
      data: listConnections(db).map((connection) => publicConnection(connection, includeModelMeta)),
    });
  });

  /**
   * The v4 dashboard's save route: `PUT /v1/connections/:providerId`.
   *
   * It carries the endpoint and the key on the path's provider. Accepted so the old frontend's Add
   * account form works against this gateway; the stored record is the same one POST creates.
   */
  app.put('/v1/connections/:providerId', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readJson(c, v4ConnectionInput);
    if (!parsed.ok) return parsed.response;
    const providerId = c.req.param('providerId');
    const manifest = registry?.get(providerId);
    if (!manifest) return fail(c, 'NOT_SUPPORTED', 'This provider has no manifest.');
    const id = parsed.value.id ?? newId('conn');
    const existing = parsed.value.id ? getConnection(db, id) : undefined;
    /**
     * The endpoint decides which provider a custom account belongs to.
     *
     * Resolve it before the manifest: saving the "Custom endpoint" card used to store every endpoint
     * under the generic `openai-compatible` id, so two endpoints appeared as one provider with two
     * accounts. `customProviderForEndpoint` derives a stable id from the URL and registers its
     * manifest; an ordinary provider is unchanged.
     */
    const endpoint = effectiveBaseUrl(
      manifest.baseUrl,
      parsed.value.endpoint ??
        (typeof existing?.endpoint === 'string' && existing.endpoint ? existing.endpoint : undefined),
    );
    const providerManifest =
      (manifest.id === CUSTOM_WIRE_PROVIDER ? customProviderForEndpoint(registry, endpoint) : undefined) ?? manifest;
    if (existing && existing.providerId !== providerManifest.id) {
      // An endpoint edit can move a custom account between derived providers; that is the point of
      // the split. An explicit id from a different real provider is still a conflict.
      const ownedByCustom = existing.providerId === CUSTOM_WIRE_PROVIDER || isCustomProviderId(existing.providerId);
      if (!ownedByCustom && existing.providerId !== providerId) {
        return fail(c, 'CONFLICT', 'That connection belongs to a different provider.');
      }
      db.prepare('UPDATE connections SET provider_id = ? WHERE id = ?').run(providerManifest.id, id);
    }
    // Edit keeps the catalog, health and other opaque fields this route does not understand; the
    // save only replaces the endpoint, policy and credential it was given. Rebuilding `data` from
    // scratch on a create is fine; on an edit it would throw away the account's model list.
    const data: Record<string, unknown> = {
      ...(existing ? (readConnectionData(db, id) ?? {}) : {}),
      endpoint,
      ...(parsed.value.proxyPool ? { proxyPool: parsed.value.proxyPool } : {}),
      ...(parsed.value.modelPolicy ? { modelPolicy: parsed.value.modelPolicy } : {}),
    };
    const key = parsed.value.apiKey;
    if (key) {
      if (!vault) return fail(c, 'SERVICE_UNAVAILABLE', 'The credential vault is not configured.');
      Object.assign(data, boundCredentialFields(vault, id, endpoint, { apiKey: key }));
    } else if (parsed.value.credential === 'none') {
      delete data.credential;
      delete data.credentialEndpointHash;
    } else if (existing && typeof data.credential === 'string') {
      /**
       * A stored credential is bound to the endpoint it was saved for (finding 002). An edit that
       * changes the endpoint without supplying a new key would silently carry the old secret to a
       * new host, so it is refused: the person must paste the key again.
       */
      const previousEndpoint = typeof existing.endpoint === 'string' ? existing.endpoint : '';
      if (
        previousEndpoint.trim().replace(/\/+$/, '').toLowerCase() !== endpoint.trim().replace(/\/+$/, '').toLowerCase()
      ) {
        return fail(c, 'INVALID_REQUEST', "Re-enter the API key to change this account's endpoint.");
      }
      delete data.credentialEndpointHash; // legacy row without a binding: reseal lazily below
      if (vault && typeof data.credential === 'string') {
        const opened = openConnectionCredential(vault, id, data.credential, {
          endpoint: previousEndpoint,
          endpointHash: (readConnectionData(db, id) ?? {}).credentialEndpointHash,
        });
        if (opened) Object.assign(data, boundCredentialFields(vault, id, endpoint, opened));
      }
    }
    /**
     * Accounts of one provider are told apart by their name, so a second row with the same name
     * is refused. A rename is checked against the other rows only (the row being edited keeps its
     * own name); a save that names no account gets the first free `Provider (2)` style name rather
     * than colliding with the existing row of the provider.
     */
    if (parsed.value.name) {
      if (connectionNameTaken(db, providerManifest.id, parsed.value.name, existing?.id)) {
        return fail(
          c,
          'CONFLICT',
          `${providerManifest.name} already has an account named "${parsed.value.name.trim()}". Choose a different name.`,
        );
      }
    }
    const label =
      parsed.value.name ??
      (existing ? existing.label : uniqueConnectionName(db, providerManifest.id, providerManifest.name));
    const connection = existing
      ? updateConnection(
          db,
          id,
          {
            label,
            authType: key
              ? 'api-key'
              : parsed.value.credential === 'none'
                ? providerManifest.authType
                : existing.authType,
            priority: parsed.value.priority ?? existing.priority,
          },
          data,
        )
      : createConnection(
          db,
          {
            providerId: providerManifest.id,
            label,
            authType: key ? 'api-key' : providerManifest.authType,
            ...(parsed.value.priority === undefined ? {} : { priority: parsed.value.priority }),
          },
          data,
          id,
        );
    if (key && vault) {
      try {
        // The connection's endpoint, not the manifest default: a custom or local provider is saved
        // with the URL the operator typed, and probing localhost:8000 would fail a working account.
        // A v4-imported origin is repaired against the manifest's API prefix first.
        const baseUrl = effectiveBaseUrl(
          providerManifest.baseUrl,
          typeof data.endpoint === 'string' && data.endpoint ? data.endpoint : undefined,
        );
        const probe = await probeProvider(
          manifestProbeTarget(providerManifest, { baseUrl, apiKey: key }),
          manifestProbeOptions(providerManifest),
        );
        storeProbeOutcome(db, id, probe);
      } catch {
        // Saved; a failed check is reported by the probe route.
      }
    }
    const saved = listConnections(db).find((item) => item.id === id) ?? connection;
    onChanged?.();
    if (!saved) return fail(c, 'NOT_FOUND', 'The connection disappeared while it was being saved.');
    return c.json({ connection: publicConnection(saved) }, existing ? 200 : 201);
  });

  /** The v4 row's Test button. */
  app.post('/v1/connections/:id/probe', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const connection = listConnections(db).find((item) => item.id === c.req.param('id'));
    if (!connection) return fail(c, 'NOT_FOUND', 'Connection not found.');
    const manifest = registry?.get(connection.providerId);
    if (!manifest) return fail(c, 'NOT_SUPPORTED', 'This provider has no manifest.');
    let result: SavedProbe;
    try {
      result = await bounded(probeSavedConnection(db, vault, connection, manifest), 20_000, 'The provider test');
    } catch (error) {
      return fail(c, 'PROVIDER_ERROR', error instanceof Error ? error.message : 'The provider test failed.', {
        provider: connection.providerId,
      });
    }
    if (result.ok) onChanged?.();
    return c.json({
      providerId: connection.providerId,
      valid: result.ok,
      checkedAt: new Date().toISOString(),
      latencyMs: result.latencyMs,
      ...(result.ok
        ? {}
        : {
            ...(result.error ? { error: result.error } : {}),
            ...(result.message ? { message: result.message } : {}),
            ...(result.providerCode ? { providerCode: result.providerCode } : {}),
            ...(result.hint ? { hint: result.hint } : {}),
            ...(result.retryAfterMs === undefined ? {} : { retryAfterMs: result.retryAfterMs }),
          }),
    });
  });

  /**
   * Test all saved connections.
   *
   * Test all used to read `/health`, which carries no per-provider probes, so it reported "0 of 0"
   * without testing anything. This route probes every enabled connection **in parallel** (eight at a
   * time) and returns one result per account. That is the speed the button needs: one slow provider
   * waits on its own probe, not in front of the other twenty.
   */
  app.post('/v1/connections/probe-all', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    // Start the providers whose check reads a whole catalog first: they take the longest, and the
    // fast key probes can finish beside them instead of waiting for a catalog that started late.
    const rows = listConnections(db)
      .filter((connection) => connection.enabled)
      .sort((a, b) => {
        const weight = (connection: Connection): number => (registry?.get(connection.providerId)?.catalog ? 1 : 0);
        return weight(b) - weight(a);
      });
    const results: Array<{
      connectionId: string;
      providerId: string;
      valid: boolean;
      checkedAt: string;
      latencyMs: number;
      models?: number;
      error?: string;
      message?: string;
      providerCode?: string;
      hint?: string;
      retryAfterMs?: number;
      cached?: boolean;
    }> = [];
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (true) {
        const index = cursor;
        cursor += 1;
        const connection = rows[index];
        if (!connection) return;
        const manifest = registry?.get(connection.providerId);
        // Test all is an explicit request: every account is probed again. The five-minute cache is
        // for page loads (provider health), not for a button whose whole purpose is to re-check.
        if (!manifest) {
          results.push({
            connectionId: connection.id,
            providerId: connection.providerId,
            valid: false,
            checkedAt: new Date().toISOString(),
            latencyMs: 0,
            error: 'This provider has no manifest.',
          });
          continue;
        }
        try {
          const result = await bounded(
            probeSavedConnection(db, vault, connection, manifest),
            20_000,
            'The provider test',
          );
          results.push({
            connectionId: connection.id,
            providerId: connection.providerId,
            valid: result.ok,
            checkedAt: new Date().toISOString(),
            latencyMs: result.latencyMs,
            ...(result.ok ? { models: result.models.length } : {}),
            ...(result.ok
              ? {}
              : {
                  ...(result.error ? { error: result.error } : {}),
                  ...(result.message ? { message: result.message } : {}),
                  ...(result.providerCode ? { providerCode: result.providerCode } : {}),
                  ...(result.hint ? { hint: result.hint } : {}),
                  ...(result.retryAfterMs === undefined ? {} : { retryAfterMs: result.retryAfterMs }),
                }),
          });
        } catch (error) {
          results.push({
            connectionId: connection.id,
            providerId: connection.providerId,
            valid: false,
            checkedAt: new Date().toISOString(),
            latencyMs: 0,
            error: error instanceof Error ? error.message : 'The probe failed.',
          });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(10, rows.length) }, worker));
    onChanged?.();
    results.sort((a, b) => a.providerId.localeCompare(b.providerId) || a.connectionId.localeCompare(b.connectionId));
    return c.json({ results });
  });

  app.post('/v1/connections', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readJson(c, connectionInputSchema);
    if (!parsed.ok) return parsed.response;
    // A second account of one provider cannot reuse a name: rows are told apart by it.
    if (parsed.value.label && connectionNameTaken(db, parsed.value.providerId, parsed.value.label)) {
      return fail(
        c,
        'CONFLICT',
        `This provider already has an account named "${parsed.value.label.trim()}". Choose a different name.`,
      );
    }
    const id = newId('conn');
    const createEndpoint = effectiveBaseUrl(registry?.get(parsed.value.providerId)?.baseUrl ?? '', undefined);
    let data: Record<string, unknown> = {};
    if (parsed.value.credential) {
      if (!vault) return fail(c, 'SERVICE_UNAVAILABLE', 'The credential vault is not configured.');
      data = { ...boundCredentialFields(vault, id, createEndpoint, parsed.value.credential), endpoint: createEndpoint };
    }
    const connection = createConnection(
      db,
      {
        ...parsed.value,
        ...(parsed.value.label
          ? {}
          : { label: uniqueConnectionName(db, parsed.value.providerId, parsed.value.providerId) }),
      },
      data,
      id,
    );

    // Fetch the account's real model list at the moment the key arrives. Nothing is pre-seeded in
    // the manifests: a model catalog that was not read from the provider is a guess.
    const manifest = registry?.get(parsed.value.providerId);
    const apiKey = parsed.value.credential?.apiKey;
    if (manifest?.catalog?.kind === 'kiro' && typeof apiKey === 'string' && vault) {
      const started = Date.now();
      const catalog = await listKiroModels({ accessToken: apiKey, authMethod: 'api_key', region: 'us-east-1' }).catch(
        () => null,
      );
      if (catalog) {
        setConnectionProbe(db, id, {
          verifiedAt: new Date().toISOString(),
          models: catalog.models.map((model) => model.id),
          latencyMs: Date.now() - started,
        });
      }
    } else if (manifest && typeof apiKey === 'string' && vault) {
      try {
        const probe = await probeProvider(manifestProbeTarget(manifest, { apiKey }), manifestProbeOptions(manifest));
        storeProbeOutcome(db, id, probe);
      } catch {
        // The connection is saved; the check is what failed, and the page can retry it.
      }
    }
    const saved = listConnections(db).find((item) => item.id === id) ?? connection;
    onChanged?.();
    return c.json(publicConnection(saved), 201);
  });

  /**
   * Ask the provider one authenticated read-only question with the stored key.
   *
   * This is the only route that spends a provider call outside chat: `GET /models`. It proves the
   * credential and returns the account's real model list; it proves nothing about inference, and
   * both this response and the UI say "credential accepted".
   */
  app.post('/v1/connections/:id/test', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const connection = listConnections(db).find((item) => item.id === c.req.param('id'));
    if (!connection) return fail(c, 'NOT_FOUND', 'Connection not found.');
    const manifest = registry?.get(connection.providerId);
    if (!manifest) return fail(c, 'NOT_SUPPORTED', 'This provider has no manifest to probe.');
    if (manifest.catalog) {
      const catalog = await refreshConnectionCatalog(db, vault, connection, manifest);
      if (!catalog.ok) {
        return c.json({
          ok: false,
          status: 502,
          latencyMs: catalog.latencyMs,
          models: [],
          error: catalog.error ?? 'The provider refused the model catalog request.',
        });
      }
      onChanged?.();
      return c.json({
        ok: true,
        status: 200,
        latencyMs: catalog.latencyMs,
        models: catalog.models,
        verifiedAt: new Date().toISOString(),
      });
    }
    const sealed = (connection as Record<string, unknown>).credential;
    let apiKey: string | undefined;
    if (typeof sealed === 'string') {
      if (!vault) return fail(c, 'SERVICE_UNAVAILABLE', 'The credential vault is not configured.');
      apiKey = credentialBearer(
        openConnectionCredential(vault, connection.id, sealed, {
          endpoint: (connection as unknown as Record<string, unknown>).endpoint,
          endpointHash: (connection as unknown as Record<string, unknown>).credentialEndpointHash,
        }),
      );
      if (!apiKey) return fail(c, 'PROVIDER_ERROR', 'The stored credential could not be opened.');
    }
    if ((manifest.authType === 'api-key' || manifest.authType === 'oauth') && !apiKey) {
      return fail(c, 'PROVIDER_ERROR', 'This connection has no credential to test.');
    }
    const probe = await probeProvider(
      manifestProbeTarget(manifest, {
        ...(apiKey ? { apiKey } : {}),
        baseUrl: effectiveBaseUrl(
          manifest.baseUrl,
          typeof (connection as unknown as { endpoint?: unknown }).endpoint === 'string'
            ? (connection as unknown as { endpoint: string }).endpoint
            : undefined,
        ),
      }),
      manifestProbeOptions(manifest),
    );
    storeProbeOutcome(db, connection.id, probe);
    if (probe.ok) {
      const verifiedAt = new Date().toISOString();
      onChanged?.();
      return c.json({
        ok: true,
        status: probe.status,
        latencyMs: probe.latencyMs,
        models: probe.models,
        verifiedAt,
      });
    }
    if (probe.models.length > 0) onChanged?.();
    return c.json({
      ok: false,
      status: probe.status,
      latencyMs: probe.latencyMs,
      // A public catalog is still a real answer beside a refused credential.
      models: probe.models,
      error: probe.message ?? probe.error ?? 'The provider refused the credential.',
    });
  });

  app.patch('/v1/connections/:id', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readJson(c, patchSchema);
    if (!parsed.ok) return parsed.response;
    if (!setConnectionEnabled(db, c.req.param('id'), parsed.value.enabled)) {
      return fail(c, 'NOT_FOUND', 'Connection not found.');
    }
    const connection = listConnections(db).find((item) => item.id === c.req.param('id'));
    onChanged?.();
    return connection ? c.json(publicConnection(connection)) : fail(c, 'NOT_FOUND', 'Connection not found.');
  });

  app.delete('/v1/connections/:id', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    if (!deleteConnection(db, c.req.param('id'))) return fail(c, 'NOT_FOUND', 'Connection not found.');
    onChanged?.();
    return c.body(null, 204);
  });
}
