import type { Connection } from '@omnihilbras/contract';
import {
  type ConnectionCredential,
  type CredentialVault,
  openConnectionCredential,
  setConnectionCredential,
  setConnectionProbe,
} from '@omnihilbras/core';
import {
  type CodexCatalogEntry,
  listClineModels,
  listCodexModels,
  listKiroModels,
  listOpencodeConsoleModels,
  type ProviderManifest,
  type ProviderOAuthCredential,
  refreshCodexToken,
} from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { persistModelMeta } from './model-meta.ts';

/**
 * Catalog reads that need more than a bearer key.
 *
 * Kiro's `ListAvailableModels` is an Amazon Q request: it needs the profile ARN, the auth-method
 * header and Kiro's fingerprint headers, and it answers `{ models: [{ modelId, tokenLimits }] }`.
 * The generic probe cannot ask that question, so the gateway routes `catalog.kind === 'kiro'` here.
 */
export function connectionCredential(
  connection: Connection,
  vault: CredentialVault | undefined,
): ProviderOAuthCredential | undefined {
  const sealed = (connection as Record<string, unknown>).credential;
  if (typeof sealed !== 'string' || !vault) return undefined;
  return providerCredential(
    openConnectionCredential(vault, connection.id, sealed, {
      endpoint: (connection as Record<string, unknown>).endpoint,
      endpointHash: (connection as Record<string, unknown>).credentialEndpointHash,
    }),
  );
}

function providerCredential(credential: ConnectionCredential | undefined): ProviderOAuthCredential | undefined {
  if (!credential) return undefined;
  const accessToken = credential.accessToken ?? credential.apiKey;
  if (!accessToken) return undefined;
  const authMethod =
    typeof credential.authMethod === 'string' && credential.authMethod
      ? credential.authMethod
      : credential.type === 'api-key' || (typeof credential.apiKey === 'string' && !credential.accessToken)
        ? 'api_key'
        : undefined;
  return {
    accessToken,
    ...(typeof credential.refreshToken === 'string' ? { refreshToken: credential.refreshToken } : {}),
    ...(typeof credential.expiresAt === 'string' ? { expiresAt: credential.expiresAt } : {}),
    ...(typeof credential.profileArn === 'string' ? { profileArn: credential.profileArn } : {}),
    ...(authMethod ? { authMethod } : {}),
    ...(typeof credential.region === 'string' ? { region: credential.region } : {}),
    ...(typeof credential.oauthClientId === 'string' ? { clientId: credential.oauthClientId } : {}),
    ...(typeof credential.oauthClientSecret === 'string' ? { clientSecret: credential.oauthClientSecret } : {}),
    ...(typeof credential.tokenEndpoint === 'string' ? { tokenEndpoint: credential.tokenEndpoint } : {}),
    ...(typeof credential.scope === 'string' ? { scope: credential.scope } : {}),
    ...(typeof credential.chatgptAccountId === 'string' ? { chatgptAccountId: credential.chatgptAccountId } : {}),
    ...(typeof credential.idToken === 'string' ? { idToken: credential.idToken } : {}),
    ...(typeof credential.orgId === 'string' ? { orgId: credential.orgId } : {}),
    ...(typeof credential.orgName === 'string' ? { orgName: credential.orgName } : {}),
    ...(typeof credential.accountId === 'string' ? { accountId: credential.accountId } : {}),
    ...(typeof credential.email === 'string' ? { email: credential.email } : {}),
  };
}

export interface CatalogResult {
  ok: boolean;
  models: string[];
  latencyMs: number;
  error?: string;
  refreshed?: boolean;
  /** Set when the live read succeeded but was empty and a saved list was kept. */
  warning?: string;
}

/** Ask this connection's provider for its catalog and persist what it answered. */
export async function refreshConnectionCatalog(
  db: Database,
  vault: CredentialVault | undefined,
  connection: Connection,
  manifest: ProviderManifest,
): Promise<CatalogResult> {
  if (manifest.catalog?.kind === 'opencode-console') {
    const credential = connectionCredential(connection, vault);
    if (!credential)
      return { ok: false, models: [], latencyMs: 0, error: 'This connection has no credential to read.' };
    const started = Date.now();
    try {
      const catalog = await listOpencodeConsoleModels(credential);
      const models = catalog.models.map((model) => model.id);
      setConnectionProbe(db, connection.id, {
        verifiedAt: new Date().toISOString(),
        models,
        latencyMs: Date.now() - started,
      });
      persistModelMeta(
        db,
        connection.id,
        Object.fromEntries(
          catalog.models.map((model) => [
            model.id,
            {
              ...(model.inputModalities ? { inputModalities: model.inputModalities } : {}),
              ...(model.outputModalities ? { outputModalities: model.outputModalities } : {}),
              ...(model.contextLength === undefined ? {} : { contextLength: model.contextLength }),
              ...(model.maxOutputTokens === undefined ? {} : { maxCompletionTokens: model.maxOutputTokens }),
            },
          ]),
        ),
      );
      return { ok: true, models, latencyMs: Date.now() - started };
    } catch (error) {
      return {
        ok: false,
        models: [],
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : 'OpenCode Console refused the model catalog request.',
      };
    }
  }

  if (manifest.catalog?.kind === 'cline') {
    const credential = connectionCredential(connection, vault);
    const token = credential?.accessToken;
    if (!token) return { ok: false, models: [], latencyMs: 0, error: 'This connection has no credential to read.' };
    const started = Date.now();
    try {
      const catalog = await listClineModels(
        connection.authType === 'api-key' ? { apiKey: token } : { accessToken: token },
        manifest.id === 'clinepass' ? 'clinepass' : 'cline',
      );
      /**
       * An empty live catalog must not erase a known one. ClinePass accounts without an active
       * subscription answer `/models` with no `cline-pass/` rows; wiping the saved list left the
       * card at "0 models" and the model picker empty. Keep the previous list (or the manifest
       * snapshot) and say the read was empty.
       */
      const previous = ((connection as unknown as { probe?: { models?: string[] } }).probe?.models ?? []).filter(
        (model): model is string => typeof model === 'string' && model.length > 0,
      );
      const fallback = previous.length > 0 ? previous : manifest.models.map((model) => model.id);
      const models = catalog.length > 0 ? catalog.map((model) => model.id) : fallback;
      setConnectionProbe(db, connection.id, {
        verifiedAt: new Date().toISOString(),
        models,
        latencyMs: Date.now() - started,
      });
      return {
        ok: true,
        models,
        latencyMs: Date.now() - started,
        ...(catalog.length === 0 && models.length > 0
          ? { warning: 'The live catalog was empty; the saved model list was kept.' }
          : {}),
      };
    } catch (error) {
      return {
        ok: false,
        models: [],
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : 'Cline refused the model catalog request.',
      };
    }
  }

  if (manifest.catalog?.kind === 'codex') {
    let credential = connectionCredential(connection, vault);
    if (!credential)
      return { ok: false, models: [], latencyMs: 0, error: 'This connection has no credential to read.' };
    const started = Date.now();
    let refreshed = false;
    try {
      let catalog: CodexCatalogEntry[];
      try {
        catalog = await listCodexModels(credential);
      } catch (first) {
        if (!credential.refreshToken) throw first;
        const next = await refreshCodexToken(credential.refreshToken);
        if (!next) throw first;
        credential = {
          ...credential,
          accessToken: next.accessToken,
          ...(next.refreshToken ? { refreshToken: next.refreshToken } : {}),
          ...(next.expiresIn === undefined
            ? {}
            : { expiresAt: new Date(Date.now() + next.expiresIn * 1000).toISOString() }),
          ...(next.idToken ? { idToken: next.idToken } : {}),
          ...(next.accountId ? { chatgptAccountId: next.accountId } : {}),
        };
        refreshed = true;
        const sealed = (connection as Record<string, unknown>).credential;
        if (vault && typeof sealed === 'string') {
          const current =
            openConnectionCredential(vault, connection.id, sealed, {
              endpoint: (connection as Record<string, unknown>).endpoint,
              endpointHash: (connection as Record<string, unknown>).credentialEndpointHash,
            }) ?? {};
          setConnectionCredential(
            db,
            connection.id,
            vault.seal(connection.id, {
              ...current,
              accessToken: credential.accessToken,
              ...(credential.refreshToken ? { refreshToken: credential.refreshToken } : {}),
              ...(credential.expiresAt ? { expiresAt: credential.expiresAt } : {}),
              ...(credential.idToken ? { idToken: credential.idToken } : {}),
              ...(credential.chatgptAccountId ? { chatgptAccountId: credential.chatgptAccountId } : {}),
            }),
            credential.expiresAt,
          );
        }
        catalog = await listCodexModels(credential);
      }
      const models = catalog.map((entry) => entry.id);
      const modelMeta = Object.fromEntries(catalog.map((entry) => [entry.id, { responsesLite: entry.responsesLite }]));
      setConnectionProbe(db, connection.id, {
        verifiedAt: new Date().toISOString(),
        models,
        latencyMs: Date.now() - started,
      });
      const row = db.prepare('SELECT data FROM connections WHERE id = ?').get(connection.id) as
        | { data: string }
        | undefined;
      if (row) {
        try {
          const data = JSON.parse(row.data) as Record<string, unknown>;
          data.modelMeta = modelMeta;
          db.prepare('UPDATE connections SET data = ?, updated_at = ? WHERE id = ?').run(
            JSON.stringify(data),
            new Date().toISOString(),
            connection.id,
          );
        } catch {
          // A catalog read still succeeded; the meta write is best-effort.
        }
      }
      return { ok: true, models, latencyMs: Date.now() - started, ...(refreshed ? { refreshed: true } : {}) };
    } catch (error) {
      return {
        ok: false,
        models: [],
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : 'Codex refused the model catalog request.',
      };
    }
  }

  if (manifest.catalog?.kind === 'kiro') {
    const credential = connectionCredential(connection, vault);
    if (!credential)
      return { ok: false, models: [], latencyMs: 0, error: 'This connection has no credential to read.' };
    const started = Date.now();
    let refreshed = false;
    const catalog = await listKiroModels(credential, {
      force: true,
      onCredentialRefreshed: (next) => {
        refreshed = true;
        if (!vault) return;
        const sealed = (connection as Record<string, unknown>).credential;
        if (typeof sealed !== 'string') return;
        const current =
          openConnectionCredential(vault, connection.id, sealed, {
            endpoint: (connection as Record<string, unknown>).endpoint,
            endpointHash: (connection as Record<string, unknown>).credentialEndpointHash,
          }) ?? {};
        setConnectionCredential(
          db,
          connection.id,
          vault.seal(connection.id, {
            ...current,
            accessToken: next.accessToken,
            ...(next.refreshToken ? { refreshToken: next.refreshToken } : {}),
            ...(next.expiresAt ? { expiresAt: next.expiresAt } : {}),
            ...(next.profileArn ? { profileArn: next.profileArn } : {}),
          }),
          next.expiresAt,
        );
      },
    }).catch(() => null);
    const latencyMs = Date.now() - started;
    if (!catalog) {
      return { ok: false, models: [], latencyMs, error: 'Kiro refused the model catalog request.' };
    }
    const models = catalog.models.map((model) => model.id);
    setConnectionProbe(db, connection.id, {
      verifiedAt: new Date().toISOString(),
      models,
      latencyMs,
    });
    return { ok: true, models, latencyMs, ...(refreshed ? { refreshed: true } : {}) };
  }
  return { ok: false, models: [], latencyMs: 0, error: 'CATALOG_KIND_UNSUPPORTED' };
}
