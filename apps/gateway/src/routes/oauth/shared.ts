import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Connection } from '@omnihilbras/contract';
import {
  boundCredentialFields,
  type ConnectionCredential,
  type CredentialVault,
  createConnection,
  listConnections,
  newId,
  nowIso,
  uniqueConnectionName,
} from '@omnihilbras/core';
import {
  kiroTokenExpiry,
  listKiroModels,
  listKiroProfiles,
  type ProviderOAuthCredential,
  type ProviderRegistry,
} from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import type { Context } from 'hono';
import type { AppEnv } from '../../context.ts';
import { fail, type Parsed } from '../../http.ts';
import type { OAuthSession, OAuthSessionStore } from '../../oauth-sessions.ts';
import { v4Connection } from '../../v4.ts';

export type Loose = Record<string, unknown>;

export async function readBody(c: Context<AppEnv>): Promise<Parsed<Loose>> {
  try {
    const value: unknown = await c.req.json();
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return { ok: true, value: value as Loose };
    }
    return { ok: false, response: fail(c, 'INVALID_REQUEST', 'The request body must be a JSON object.') };
  } catch {
    return { ok: false, response: fail(c, 'INVALID_REQUEST', 'The request body must be valid JSON.') };
  }
}

/** Everything an OAuth route module needs; the orchestrator builds it once. */
export interface OAuthDeps {
  app: OpenAPIHono<AppEnv>;
  db: Database;
  vault: CredentialVault | undefined;
  registry: ProviderRegistry | undefined;
  sessions: OAuthSessionStore;
  onChanged?: () => void;
  targetFor: (providerId: string, body: Loose) => string;
  saveOAuthConnection: (input: {
    providerId: string;
    targetId: string;
    credential: ConnectionCredential;
    label: string;
    models: string[];
    latencyMs: number;
    verified: boolean;
    account?: string;
    authType?: 'oauth' | 'api-key';
    modelMeta?: Record<string, Record<string, unknown>>;
  }) => Connection;
  publicConnection: (connection: Connection) => unknown;
  kiroModels: (credential: ProviderOAuthCredential) => Promise<{ models: string[]; latencyMs: number }>;
  finishKiroSignIn: (
    session: OAuthSession,
    tokens: { accessToken: string; refreshToken?: string; expiresIn?: number; profileArn?: string },
    authMethod: string,
    extra?: Record<string, unknown>,
  ) => Promise<OAuthSession>;
}

/** Shared helpers, bound to one registration's dependencies. */
export function oauthHelpers(
  db: Database,
  vault: CredentialVault | undefined,
  registry: ProviderRegistry | undefined,
  sessions: OAuthSessionStore,
  onChanged?: () => void,
): Pick<OAuthDeps, 'targetFor' | 'saveOAuthConnection' | 'publicConnection' | 'kiroModels' | 'finishKiroSignIn'> {
  /**
   * Which connection a sign-in writes to.
   *
   * The choice is made when the flow starts, not when it finishes: a Reconnect replaces that row, an
   * Add account reserves a new id, and a first sign-in creates one. Deciding at poll time let a
   * second account overwrite the first midway through.
   */
  function targetFor(providerId: string, body: Loose): string {
    if (typeof body.connectionId === 'string' && body.connectionId) return body.connectionId;
    if (body.addAccount === true) return newId('conn');
    return listConnections(db).find((connection) => connection.providerId === providerId)?.id ?? newId('conn');
  }

  function saveOAuthConnection(input: {
    providerId: string;
    targetId: string;
    credential: ConnectionCredential;
    label: string;
    models: string[];
    latencyMs: number;
    verified: boolean;
    account?: string;
    authType?: 'oauth' | 'api-key';
    modelMeta?: Record<string, Record<string, unknown>>;
  }): Connection {
    const manifest = registry?.get(input.providerId);
    if (!manifest) throw new Error(`No manifest for ${input.providerId}.`);
    if (!vault) throw new Error('The credential vault is not configured.');
    const existing = listConnections(db).find((connection) => connection.id === input.targetId);
    const id = existing?.id ?? input.targetId;
    const probe = {
      ...(input.verified ? { verifiedAt: nowIso() } : {}),
      models: input.models,
      latencyMs: input.latencyMs,
    };
    const data = {
      endpoint: manifest.baseUrl,
      ...boundCredentialFields(vault, id, manifest.baseUrl, input.credential),
      credentialType: input.authType ?? 'oauth',
      probe,
      ...(typeof input.credential.expiresAt === 'string' ? { credentialExpiresAt: input.credential.expiresAt } : {}),
      ...(typeof input.credential.authMethod === 'string' ? { credentialAuthMethod: input.credential.authMethod } : {}),
      ...(typeof input.credential.region === 'string' ? { credentialRegion: input.credential.region } : {}),
      ...(typeof input.credential.profileArn === 'string' ? { credentialProfileArn: input.credential.profileArn } : {}),
      ...(input.modelMeta ? { modelMeta: input.modelMeta } : {}),
    };
    /**
     * OAuth labels are derived (email or provider name) and sign-in cannot ask the person for a
     * name, so a second account of one provider with the same label gets a free suffix
     * (`Kiro` → `Kiro (2)`) instead of a duplicate row that cannot be told apart.
     */
    const label = uniqueConnectionName(db, manifest.id, input.label, id);
    if (existing) {
      db.prepare('UPDATE connections SET label = ?, account = ?, data = ?, updated_at = ? WHERE id = ?').run(
        label,
        input.account ?? null,
        JSON.stringify(data),
        nowIso(),
        id,
      );
    } else {
      createConnection(
        db,
        {
          providerId: manifest.id,
          authType: input.authType ?? 'oauth',
          label,
          ...(input.account ? { account: input.account } : {}),
        },
        data,
        id,
      );
    }
    onChanged?.();
    const saved = listConnections(db).find((connection) => connection.id === id);
    if (!saved) throw new Error('The sign-in saved no connection.');
    return saved;
  }

  function publicConnection(connection: Connection): unknown {
    return v4Connection(db, connection);
  }

  /** The live catalog, best-effort: a failed list must not discard a working sign-in. */
  async function kiroModels(credential: ProviderOAuthCredential): Promise<{ models: string[]; latencyMs: number }> {
    const started = Date.now();
    const catalog = await listKiroModels(credential).catch(() => null);
    return { models: catalog?.models.map((model) => model.id) ?? [], latencyMs: Date.now() - started };
  }

  /** Resolve profile/catalog and save a sign-in that has produced tokens. */
  async function finishKiroSignIn(
    session: OAuthSession,
    tokens: { accessToken: string; refreshToken?: string; expiresIn?: number; profileArn?: string },
    authMethod: string,
    extra: Record<string, unknown> = {},
  ): Promise<OAuthSession> {
    const region = String(session.data.region ?? 'us-east-1');
    const profileArn = tokens.profileArn ?? (await listKiroProfiles(tokens.accessToken, { region })) ?? undefined;
    const catalog = await kiroModels({
      accessToken: tokens.accessToken,
      authMethod,
      region,
      ...(profileArn ? { profileArn } : {}),
    });
    const expiresAt = kiroTokenExpiry(tokens.accessToken, tokens.expiresIn);
    const connection = saveOAuthConnection({
      providerId: 'kiro',
      targetId: session.targetConnectionId,
      credential: {
        type: 'oauth',
        accessToken: tokens.accessToken,
        ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        ...(profileArn ? { profileArn } : {}),
        authMethod,
        region,
        ...extra,
      },
      label: 'Kiro',
      models: catalog.models,
      latencyMs: catalog.latencyMs,
      verified: true,
      ...(profileArn ? { account: profileArn } : {}),
    });
    sessions.resolve(session, { status: 'connected', connection: publicConnection(connection) });
    return session;
  }

  return { targetFor, saveOAuthConnection, publicConnection, kiroModels, finishKiroSignIn };
}
