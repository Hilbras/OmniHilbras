import { createServer, type Server } from 'node:http';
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
  beginCodexSignIn,
  beginDescriptorCallback,
  beginDescriptorSignIn,
  beginKiloCodeSignIn,
  beginKiroSignIn,
  beginKiroSocialDeviceSignIn,
  beginNousDeviceSignIn,
  CODEX_CALLBACK_PATH,
  CODEX_CALLBACK_PORT,
  CODEX_MODELS,
  descriptor,
  exchangeCodexCode,
  exchangeDescriptorCode,
  kiroTokenExpiry,
  listClineModels,
  listCodexModels,
  listKiloCodeModels,
  listKiroModels,
  listKiroProfiles,
  listOpencodeConsoleModels,
  type ProviderOAuthCredential,
  type ProviderRegistry,
  pollDescriptorSignIn,
  pollKiloCodeSignIn,
  pollKiroSignIn,
  pollKiroSocialDeviceSignIn,
  pollNousDeviceSignIn,
  pollZcodeOAuth,
  probeProvider,
  refreshKiroSocialToken,
  refreshKiroToken,
  startZcodeOAuth,
} from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import type { Context } from 'hono';
import type { AppEnv } from '../context.ts';
import { fail, type Parsed, requireOwner } from '../http.ts';
import type { OAuthSession, OAuthSessionStore } from '../oauth-sessions.ts';
import { manifestProbeOptions, manifestProbeTarget } from '../probe-options.ts';
import { v4Connection } from '../v4.ts';

type Loose = Record<string, unknown>;

async function readBody(c: Context<AppEnv>): Promise<Parsed<Loose>> {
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

/**
 * The sign-in surface for the device-flow providers.
 *
 * Only Kiro and Kilo Code are implemented. Every other `/v1/oauth/*` path answers a named
 * `NOT_SUPPORTED` at the end, so a card whose flow has not been built says so instead of a 404 that
 * reads as a missing gateway.
 */
export function registerOAuthRoutes(
  app: OpenAPIHono<AppEnv>,
  db: Database,
  vault: CredentialVault | undefined,
  registry: ProviderRegistry | undefined,
  sessions: OAuthSessionStore,
  onChanged?: () => void,
): void {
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

  // ── Kilo Code ─────────────────────────────────────────────────────────────
  app.post('/v1/oauth/kilocode/start', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    try {
      const signIn = await beginKiloCodeSignIn();
      const session = sessions.create({
        providerId: 'kilocode',
        targetConnectionId: targetFor('kilocode', parsed.value),
        userCode: signIn.userCode,
        verificationUrl: signIn.verificationUrl,
        ...(signIn.expiresIn === undefined ? {} : { expiresIn: signIn.expiresIn }),
        data: { deviceCode: signIn.deviceCode },
      });
      return c.json({
        sessionId: session.id,
        userCode: signIn.userCode,
        verificationUrl: signIn.verificationUrl,
        expiresAt: new Date(session.expiresAt).toISOString(),
      });
    } catch (error) {
      return fail(c, 'PROVIDER_ERROR', error instanceof Error ? error.message : 'Kilo Code sign-in could not start.');
    }
  });

  app.get('/v1/oauth/kilocode/session/:id', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const session = sessions.get(c.req.param('id'));
    if (session?.providerId !== 'kilocode') return fail(c, 'NOT_FOUND', 'Unknown sign-in session.');
    if (session.status === 'pending' && Date.now() > session.expiresAt) {
      sessions.resolve(session, { status: 'expired', error: 'The device-auth code expired.' });
    }
    if (session.status !== 'pending') return c.json(sessions.publicStatus(session));
    if (session.polling) return c.json(sessions.publicStatus(session));

    session.polling = true;
    try {
      const poll = await pollKiloCodeSignIn(String(session.data.deviceCode ?? ''));
      if (poll.status === 'pending') return c.json(sessions.publicStatus(session));
      if (poll.status !== 'connected') {
        sessions.resolve(session, {
          status: poll.status === 'expired' ? 'expired' : 'failed',
          error: poll.error,
        });
        return c.json(sessions.publicStatus(session));
      }
      const started = Date.now();
      const models = await listKiloCodeModels(poll.accessToken, poll.orgId).catch(() => []);
      const connection = saveOAuthConnection({
        providerId: 'kilocode',
        targetId: session.targetConnectionId,
        credential: {
          type: 'oauth',
          accessToken: poll.accessToken,
          ...(poll.orgId ? { orgId: poll.orgId } : {}),
          ...(poll.email ? { email: poll.email } : {}),
        },
        label: poll.email ?? 'Kilo Code',
        models,
        latencyMs: Date.now() - started,
        verified: true,
        ...(poll.email ? { account: poll.email } : {}),
      });
      sessions.resolve(session, { status: 'connected', connection: publicConnection(connection) });
      return c.json(sessions.publicStatus(session));
    } catch (error) {
      sessions.resolve(session, {
        status: 'failed',
        error: error instanceof Error ? error.message : 'Kilo Code sign-in failed.',
      });
      return c.json(sessions.publicStatus(session));
    } finally {
      session.polling = false;
    }
  });

  // ── Kiro ──────────────────────────────────────────────────────────────────
  app.post('/v1/oauth/kiro/start', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    try {
      const startUrl = typeof parsed.value.startUrl === 'string' ? parsed.value.startUrl : undefined;
      const region = typeof parsed.value.region === 'string' ? parsed.value.region : undefined;
      const authMethod = parsed.value.authMethod === 'idc' ? 'idc' : 'builder-id';
      const signIn = await beginKiroSignIn(startUrl, { ...(region ? { region } : {}) });
      const session = sessions.create({
        providerId: 'kiro',
        targetConnectionId: targetFor('kiro', parsed.value),
        userCode: signIn.userCode,
        verificationUrl: signIn.verificationUrl,
        ...(signIn.expiresIn === undefined ? {} : { expiresIn: signIn.expiresIn }),
        data: {
          deviceCode: signIn.deviceCode,
          clientId: signIn.clientId,
          clientSecret: signIn.clientSecret,
          region: signIn.region,
          authMethod,
        },
      });
      return c.json({
        sessionId: session.id,
        userCode: signIn.userCode,
        verificationUrl: signIn.verificationUrl,
        expiresAt: new Date(session.expiresAt).toISOString(),
      });
    } catch (error) {
      return fail(c, 'PROVIDER_ERROR', error instanceof Error ? error.message : 'Kiro sign-in could not start.');
    }
  });

  app.get('/v1/oauth/kiro/session/:id', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const session = sessions.get(c.req.param('id'));
    if (session?.providerId !== 'kiro') return fail(c, 'NOT_FOUND', 'Unknown sign-in session.');
    if (session.status === 'pending' && Date.now() > session.expiresAt) {
      sessions.resolve(session, { status: 'expired', error: 'The Kiro device code expired.' });
    }
    if (session.status !== 'pending') return c.json(sessions.publicStatus(session));
    if (session.polling) return c.json(sessions.publicStatus(session));

    session.polling = true;
    try {
      if (session.data.kind === 'social') {
        const social = await pollKiroSocialDeviceSignIn(String(session.data.deviceCode ?? ''));
        if (social.status === 'pending') return c.json(sessions.publicStatus(session));
        if (social.status === 'denied') {
          sessions.resolve(session, { status: 'failed', error: social.error });
          return c.json(sessions.publicStatus(session));
        }
        await finishKiroSignIn(session, social, String(session.data.provider ?? 'google'));
        return c.json(sessions.publicStatus(session));
      }
      const region = String(session.data.region ?? 'us-east-1');
      const poll = await pollKiroSignIn({
        deviceCode: String(session.data.deviceCode ?? ''),
        clientId: String(session.data.clientId ?? ''),
        clientSecret: String(session.data.clientSecret ?? ''),
        region,
      });
      if (poll.status === 'pending') return c.json(sessions.publicStatus(session));
      if (poll.status !== 'connected') {
        sessions.resolve(session, {
          status: poll.status === 'expired' ? 'expired' : 'failed',
          error: poll.error,
        });
        return c.json(sessions.publicStatus(session));
      }
      const authMethod = String(session.data.authMethod ?? 'builder-id');
      await finishKiroSignIn(session, poll, authMethod, {
        oauthClientId: String(session.data.clientId ?? ''),
        oauthClientSecret: String(session.data.clientSecret ?? ''),
      });
      return c.json(sessions.publicStatus(session));
    } catch (error) {
      sessions.resolve(session, {
        status: 'failed',
        error: error instanceof Error ? error.message : 'Kiro sign-in failed.',
      });
      return c.json(sessions.publicStatus(session));
    } finally {
      session.polling = false;
    }
  });

  /** A refresh token exported from Kiro. It is spent once for an access token, then stored. */
  app.post('/v1/oauth/kiro/import-token', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const refreshToken = typeof parsed.value.refreshToken === 'string' ? parsed.value.refreshToken.trim() : '';
    if (!refreshToken) return fail(c, 'INVALID_REQUEST', 'Paste a Kiro refresh token to import.');
    try {
      const region = typeof parsed.value.region === 'string' ? parsed.value.region : 'us-east-1';
      const clientId = typeof parsed.value.clientId === 'string' ? parsed.value.clientId.trim() : '';
      const clientSecret = typeof parsed.value.clientSecret === 'string' ? parsed.value.clientSecret.trim() : '';
      const hasClient = Boolean(clientId && clientSecret);
      const authMethod = hasClient || parsed.value.authMethod === 'idc' ? 'idc' : 'imported';
      const tokens = hasClient
        ? await refreshKiroToken(refreshToken, { clientId, clientSecret, region })
        : await refreshKiroSocialToken(refreshToken);
      const profileArn =
        (typeof parsed.value.profileArn === 'string' && parsed.value.profileArn) ||
        tokens.profileArn ||
        (await listKiroProfiles(tokens.accessToken, { region })) ||
        undefined;
      const catalog = await kiroModels({
        accessToken: tokens.accessToken,
        authMethod,
        region,
        ...(profileArn ? { profileArn } : {}),
      });
      const expiresAt = kiroTokenExpiry(tokens.accessToken, tokens.expiresIn);
      const connection = saveOAuthConnection({
        providerId: 'kiro',
        targetId: targetFor('kiro', parsed.value),
        credential: {
          type: 'oauth',
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken ?? refreshToken,
          ...(hasClient ? { oauthClientId: clientId, oauthClientSecret: clientSecret } : {}),
          ...(expiresAt ? { expiresAt } : {}),
          ...(profileArn ? { profileArn } : {}),
          authMethod,
          region,
        },
        label: 'Kiro',
        models: catalog.models,
        latencyMs: catalog.latencyMs,
        verified: true,
        ...(profileArn ? { account: profileArn } : {}),
      });
      return c.json({ connection: publicConnection(connection) });
    } catch (error) {
      return fail(
        c,
        'PROVIDER_ERROR',
        error instanceof Error ? error.message : 'The Kiro refresh token could not be redeemed.',
      );
    }
  });

  app.post('/v1/oauth/kiro/api-key', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const apiKey = typeof parsed.value.apiKey === 'string' ? parsed.value.apiKey.trim() : '';
    if (!apiKey) return fail(c, 'INVALID_REQUEST', 'Paste a Kiro API key to connect.');
    try {
      const region = typeof parsed.value.region === 'string' ? parsed.value.region : 'us-east-1';
      const catalog = await kiroModels({ accessToken: apiKey, authMethod: 'api_key', region });
      if (catalog.models.length === 0) {
        return fail(c, 'PROVIDER_ERROR', 'Kiro did not accept this API key or returned no models.');
      }
      const connection = saveOAuthConnection({
        providerId: 'kiro',
        targetId: targetFor('kiro', parsed.value),
        credential: { type: 'api-key', apiKey, authMethod: 'api_key', region },
        authType: 'api-key',
        label: 'Kiro',
        models: catalog.models,
        latencyMs: catalog.latencyMs,
        verified: true,
      });
      return c.json({ connection: publicConnection(connection) });
    } catch (error) {
      return fail(c, 'PROVIDER_ERROR', error instanceof Error ? error.message : 'The Kiro key could not be saved.');
    }
  });

  /**
   * Google/GitHub through Kiro's own device grant: the dialog shows a code and opens Kiro's approval
   * page, and the session polls Kiro until it is approved. No `kiro://` callback and no paste step.
   */
  app.post('/v1/oauth/kiro/social/start', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const provider =
      parsed.value.provider === 'github' ? 'github' : parsed.value.provider === 'google' ? 'google' : null;
    if (!provider) return fail(c, 'INVALID_REQUEST', 'Choose Google or GitHub for a Kiro social sign-in.');
    try {
      const authorization = await beginKiroSocialDeviceSignIn(provider);
      const session = sessions.create({
        providerId: 'kiro',
        targetConnectionId: targetFor('kiro', parsed.value),
        userCode: authorization.userCode,
        verificationUrl: authorization.verificationUrl,
        ...(authorization.expiresIn === undefined ? {} : { expiresIn: authorization.expiresIn }),
        data: {
          kind: 'social',
          provider,
          deviceCode: authorization.deviceCode,
          region: typeof parsed.value.region === 'string' ? parsed.value.region : 'us-east-1',
        },
      });
      return c.json({
        sessionId: session.id,
        userCode: authorization.userCode,
        verificationUrl: authorization.verificationUrl,
        expiresAt: new Date(session.expiresAt).toISOString(),
      });
    } catch (error) {
      return fail(c, 'PROVIDER_ERROR', error instanceof Error ? error.message : 'Kiro social sign-in could not start.');
    }
  });

  // ── Nous Research (Portal device code) ────────────────────────────────────
  app.post('/v1/oauth/nous/start', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    try {
      const signIn = await beginNousDeviceSignIn();
      const session = sessions.create({
        providerId: 'nous',
        targetConnectionId: targetFor('nous', parsed.value),
        userCode: signIn.userCode,
        verificationUrl: signIn.verificationUrl,
        ...(signIn.expiresIn === undefined ? {} : { expiresIn: signIn.expiresIn }),
        data: { deviceCode: signIn.deviceCode },
      });
      return c.json({
        sessionId: session.id,
        userCode: signIn.userCode,
        verificationUrl: signIn.verificationUrl,
        expiresAt: new Date(session.expiresAt).toISOString(),
      });
    } catch (error) {
      return fail(c, 'PROVIDER_ERROR', error instanceof Error ? error.message : 'Nous sign-in could not start.');
    }
  });

  app.get('/v1/oauth/nous/session/:id', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const session = sessions.get(c.req.param('id'));
    if (session?.providerId !== 'nous') return fail(c, 'NOT_FOUND', 'Unknown sign-in session.');
    if (session.status === 'pending' && Date.now() > session.expiresAt) {
      sessions.resolve(session, { status: 'expired', error: 'The Nous device code expired.' });
    }
    if (session.status !== 'pending') return c.json(sessions.publicStatus(session));
    if (session.polling) return c.json(sessions.publicStatus(session));

    session.polling = true;
    try {
      const poll = await pollNousDeviceSignIn(String(session.data.deviceCode ?? ''));
      if (poll.status === 'pending') return c.json(sessions.publicStatus(session));
      if (poll.status !== 'connected') {
        sessions.resolve(session, {
          status: poll.status === 'expired' ? 'expired' : 'failed',
          error: poll.error,
        });
        return c.json(sessions.publicStatus(session));
      }
      const key = poll.agentKey ?? poll.accessToken;
      const manifest = registry?.get('nous');
      const probe = manifest
        ? await probeProvider(manifestProbeTarget(manifest, { apiKey: key }), manifestProbeOptions(manifest)).catch(
            () => null,
          )
        : null;
      const connection = saveOAuthConnection({
        providerId: 'nous',
        targetId: session.targetConnectionId,
        credential: {
          type: 'oauth',
          accessToken: key,
          ...(poll.refreshToken ? { refreshToken: poll.refreshToken } : {}),
          ...(poll.expiresAt ? { expiresAt: poll.expiresAt } : {}),
          authMethod: 'nous',
        },
        label: 'Nous Research',
        models: probe?.models ?? [],
        latencyMs: probe?.latencyMs ?? 0,
        verified: true,
      });
      sessions.resolve(session, { status: 'connected', connection: publicConnection(connection) });
      return c.json(sessions.publicStatus(session));
    } catch (error) {
      sessions.resolve(session, {
        status: 'failed',
        error: error instanceof Error ? error.message : 'Nous sign-in failed.',
      });
      return c.json(sessions.publicStatus(session));
    } finally {
      session.polling = false;
    }
  });

  // ── Codex (OpenAI ChatGPT) ────────────────────────────────────────────────
  /**
   * Codex redirects to the CLI's fixed loopback callback, so the gateway owns a short-lived listener
   * on that port for the duration of one sign-in. The redirect URI must be exactly
   * `http://localhost:1455/auth/callback`; a random port is rejected by OpenAI's client.
   */
  function startCodexCallback(session: OAuthSession, redirectUri: string, codeVerifier: string): Promise<Server> {
    let handled = false;
    const server = createServer(async (request, response) => {
      const url = new URL(request.url ?? '/', `http://localhost:${CODEX_CALLBACK_PORT}`);
      if (url.pathname !== CODEX_CALLBACK_PATH) {
        response.writeHead(404).end('Not found');
        return;
      }
      if (handled) {
        response.writeHead(409).end('This sign-in was already handled.');
        return;
      }
      handled = true;
      const reply = (status: number, message: string) => {
        response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
        response.end(
          `<!doctype html><meta charset="utf-8"><title>OmniHilbras</title>` +
            `<body style="font:14px system-ui;padding:2rem;max-width:40rem;margin:auto">${message}</body>`,
        );
      };
      const failure = url.searchParams.get('error_description') ?? url.searchParams.get('error');
      if (failure) {
        sessions.resolve(session, { status: 'failed', error: failure });
        reply(400, 'OpenAI denied the sign-in. You can close this window.');
        server.close();
        return;
      }
      if (url.searchParams.get('state') !== String(session.data.state ?? '')) {
        sessions.resolve(session, { status: 'failed', error: 'The sign-in state did not match this session.' });
        reply(400, 'The sign-in could not be verified. Start again from OmniHilbras.');
        server.close();
        return;
      }
      const code = url.searchParams.get('code');
      if (!code) {
        sessions.resolve(session, { status: 'failed', error: 'OpenAI returned no authorization code.' });
        reply(400, 'OpenAI returned no code. Start again from OmniHilbras.');
        server.close();
        return;
      }
      try {
        const tokens = await exchangeCodexCode(code, codeVerifier, redirectUri);
        let models = CODEX_MODELS.map((model) => model.id);
        let modelMeta: Record<string, Record<string, unknown>> | undefined;
        try {
          const catalog = await listCodexModels({
            accessToken: tokens.accessToken,
            ...(tokens.accountId ? { chatgptAccountId: tokens.accountId } : {}),
          });
          if (catalog.length > 0) {
            models = catalog.map((entry) => entry.id);
            modelMeta = Object.fromEntries(catalog.map((entry) => [entry.id, { responsesLite: entry.responsesLite }]));
          }
        } catch {
          // The static CLI list stays as a fallback; the catalog can be refreshed from the page.
        }
        const connection = saveOAuthConnection({
          providerId: 'codex',
          targetId: session.targetConnectionId,
          credential: {
            type: 'oauth',
            accessToken: tokens.accessToken,
            ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
            ...(tokens.expiresIn === undefined
              ? {}
              : { expiresAt: new Date(Date.now() + tokens.expiresIn * 1000).toISOString() }),
            ...(tokens.idToken ? { idToken: tokens.idToken } : {}),
            ...(tokens.accountId ? { chatgptAccountId: tokens.accountId } : {}),
            ...(tokens.planType ? { planType: tokens.planType } : {}),
            authMethod: 'codex',
          },
          label: tokens.email ?? 'OpenAI Codex',
          models,
          ...(modelMeta ? { modelMeta } : {}),
          latencyMs: 0,
          verified: true,
          ...(tokens.email ? { account: tokens.email } : {}),
        });
        sessions.resolve(session, { status: 'connected', connection: publicConnection(connection) });
        reply(200, 'Signed in to OpenAI Codex. You can close this window and return to OmniHilbras.');
      } catch (error) {
        sessions.resolve(session, {
          status: 'failed',
          error: error instanceof Error ? error.message : 'The Codex token exchange failed.',
        });
        reply(500, 'The sign-in could not be completed. Return to OmniHilbras for details.');
      } finally {
        server.close();
      }
    });
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(CODEX_CALLBACK_PORT, '127.0.0.1', () => resolve(server));
    });
  }

  app.post('/v1/oauth/codex/start', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const signIn = beginCodexSignIn();
    const session = sessions.create({
      providerId: 'codex',
      targetConnectionId: targetFor('codex', parsed.value),
      verificationUrl: signIn.authorizeUrl,
      expiresIn: 300,
      data: { state: signIn.state, redirectUri: signIn.redirectUri },
    });
    try {
      const server = await startCodexCallback(session, signIn.redirectUri, signIn.codeVerifier);
      const timer = setTimeout(() => {
        if (session.status === 'pending') {
          sessions.resolve(session, { status: 'expired', error: 'The Codex sign-in timed out.' });
        }
        server.close();
      }, 5 * 60_000);
      timer.unref();
      server.once('close', () => clearTimeout(timer));
      return c.json({
        sessionId: session.id,
        verificationUrl: signIn.authorizeUrl,
        expiresAt: new Date(session.expiresAt).toISOString(),
      });
    } catch (error) {
      sessions.resolve(session, {
        status: 'failed',
        error:
          error instanceof Error && 'code' in error && error.code === 'EADDRINUSE'
            ? `Port ${CODEX_CALLBACK_PORT} is already in use by another Codex sign-in.`
            : `The Codex callback server could not start: ${error instanceof Error ? error.message : String(error)}`,
      });
      return fail(c, 'PROVIDER_ERROR', session.error ?? 'The Codex callback server could not start.');
    }
  });

  app.get('/v1/oauth/codex/session/:id', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const session = sessions.get(c.req.param('id'));
    if (session?.providerId !== 'codex') return fail(c, 'NOT_FOUND', 'Unknown sign-in session.');
    if (session.status === 'pending' && Date.now() > session.expiresAt) {
      sessions.resolve(session, { status: 'expired', error: 'The Codex sign-in timed out.' });
    }
    return c.json(sessions.publicStatus(session));
  });

  // ── Coding-tool OAuth descriptors ─────────────────────────────────────────
  const descriptorServers = new Map<string, Server>();

  const saveDescriptorConnection = async (
    id: string,
    targetId: string,
    poll: {
      accessToken: string;
      refreshToken?: string;
      expiresIn?: number;
      email?: string;
      orgId?: string;
      orgName?: string;
      accountId?: string;
    },
  ): Promise<Connection> => {
    const config = descriptor(id);
    if (!config) throw new Error(`No OAuth descriptor for ${id}.`);
    let models = config.models.map((model) => model.id);
    let modelMeta: Record<string, Record<string, unknown>> | undefined;
    if (config.catalog === 'cline') {
      try {
        const catalog = await listClineModels(
          { accessToken: poll.accessToken },
          id === 'clinepass' ? 'clinepass' : 'cline',
        );
        if (catalog.length > 0) models = catalog.map((model) => model.id);
      } catch {
        // A failed catalog read must not lose a working sign-in.
      }
    }
    if (config.catalog === 'opencode-console') {
      try {
        const catalog = await listOpencodeConsoleModels({
          accessToken: poll.accessToken,
          ...(poll.orgId ? { orgId: poll.orgId } : {}),
        });
        if (catalog.models.length > 0) models = catalog.models.map((model) => model.id);
        modelMeta = Object.fromEntries(
          catalog.models.map((model) => [
            model.id,
            {
              ...(model.inputModalities ? { inputModalities: model.inputModalities } : {}),
              ...(model.outputModalities ? { outputModalities: model.outputModalities } : {}),
              ...(model.contextLength === undefined ? {} : { contextLength: model.contextLength }),
            },
          ]),
        );
      } catch {
        // A failed catalog read must not lose a working sign-in.
      }
    }
    return saveOAuthConnection({
      providerId: id,
      targetId,
      credential: {
        type: 'oauth',
        accessToken: poll.accessToken,
        ...(poll.refreshToken ? { refreshToken: poll.refreshToken } : {}),
        ...(poll.expiresIn === undefined
          ? {}
          : { expiresAt: new Date(Date.now() + poll.expiresIn * 1000).toISOString() }),
        ...(poll.orgId ? { orgId: poll.orgId } : {}),
        ...(poll.orgName ? { orgName: poll.orgName } : {}),
        ...(poll.accountId ? { accountId: poll.accountId } : {}),
        authMethod: id,
      },
      label: poll.email ?? config.name,
      models,
      latencyMs: 0,
      verified: true,
      ...(poll.email ? { account: poll.email } : {}),
      ...(modelMeta ? { modelMeta } : {}),
    });
  };

  // ── ZCode (Start Plan) ─────────────────────────────────────────────────────
  /**
   * ZCode's own CLI polling flow. Unlike a device grant there is no user code: the server's
   * `authorize_url` already points at its callback, and this gateway holds the poll token. A custom
   * scheme is not needed, so the sign-in works from any browser.
   */
  const zcodeFlows = new Map<
    string,
    { pollToken: string; provider: 'zai' | 'bigmodel'; targetConnectionId: string; expiresAt: number }
  >();

  app.post('/v1/oauth/zcode/start', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const provider = parsed.value.provider === 'bigmodel' ? 'bigmodel' : 'zai';
    try {
      const start = await startZcodeOAuth(provider);
      const targetConnectionId = targetFor('zcode', parsed.value);
      zcodeFlows.set(start.flowId, {
        pollToken: start.pollToken,
        provider,
        targetConnectionId,
        expiresAt: start.expiresAt,
      });
      return c.json({
        flowId: start.flowId,
        authorizeUrl: start.authorizeUrl,
        expiresAt: start.expiresAt,
        pollIntervalSec: start.pollIntervalSec,
      });
    } catch (error) {
      return fail(c, 'PROVIDER_ERROR', error instanceof Error ? error.message : 'ZCode sign-in could not start.');
    }
  });

  app.get('/v1/oauth/zcode/session/:id', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const flowId = c.req.param('id');
    const flow = zcodeFlows.get(flowId);
    if (!flow) return c.json({ status: 'failed', message: 'Unknown or already-finished ZCode sign-in.' });
    if (Date.now() / 1000 > flow.expiresAt) {
      zcodeFlows.delete(flowId);
      return c.json({ status: 'expired' });
    }
    try {
      const poll = await pollZcodeOAuth(flowId, flow.pollToken);
      if (poll.status === 'pending') return c.json({ status: 'pending' });
      if (poll.status !== 'ready') {
        zcodeFlows.delete(flowId);
        return c.json({ status: 'failed', message: poll.message });
      }
      const manifest = registry?.get('zcode');
      if (!manifest) return fail(c, 'NOT_SUPPORTED', 'The ZCode manifest is not registered.');
      const connection = saveOAuthConnection({
        providerId: 'zcode',
        targetId: flow.targetConnectionId,
        credential: {
          type: 'oauth',
          accessToken: poll.token,
          ...(poll.refreshToken ? { refreshToken: poll.refreshToken } : {}),
          ...(poll.accountUuid ? { accountId: poll.accountUuid } : {}),
          authMethod: flow.provider,
        },
        label: flow.provider === 'bigmodel' ? 'ZCode BigModel' : 'ZCode Start Plan',
        models: manifest.models.map((model) => model.id),
        latencyMs: 0,
        verified: true,
        ...(poll.accountUuid ? { account: poll.accountUuid } : {}),
      });
      zcodeFlows.delete(flowId);
      return c.json({ status: 'ready', connection: v4Connection(db, connection) });
    } catch (error) {
      zcodeFlows.delete(flowId);
      return c.json({
        status: 'failed',
        message: error instanceof Error ? error.message : 'The ZCode sign-in poll failed.',
      });
    }
  });

  app.post('/v1/oauth/:provider/start', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const id = c.req.param('provider');
    const config = descriptor(id);
    if (!config)
      return fail(c, 'NOT_SUPPORTED', 'OAuth sign-in for this provider has no executor yet; use an API key.');
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const targetId = targetFor(id, parsed.value);
    try {
      if (config.flow !== 'callback') {
        const signIn = await beginDescriptorSignIn(id);
        const session = sessions.create({
          providerId: id,
          targetConnectionId: targetId,
          ...(signIn.userCode ? { userCode: signIn.userCode } : {}),
          verificationUrl: signIn.verificationUrl,
          ...(signIn.expiresIn === undefined ? {} : { expiresIn: signIn.expiresIn }),
          data: signIn.data,
        });
        return c.json({
          sessionId: session.id,
          ...(signIn.userCode ? { userCode: signIn.userCode } : {}),
          verificationUrl: signIn.verificationUrl,
          expiresAt: new Date(session.expiresAt).toISOString(),
        });
      }

      const server = createServer(async (request, response) => {
        const url = new URL(request.url ?? '/', `http://localhost`);
        if (url.pathname !== '/callback') {
          response.writeHead(404).end('Not found');
          return;
        }
        const reply = (status: number, message: string) => {
          response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
          response.end(
            `<!doctype html><meta charset="utf-8"><title>OmniHilbras</title><body style="font:14px system-ui;padding:2rem">${message}</body>`,
          );
        };
        const session = [...descriptorServers.entries()].find(([, item]) => item === server)?.[0];
        const current = session ? sessions.get(session) : undefined;
        if (!current) {
          reply(400, 'This sign-in is no longer active.');
          server.close();
          return;
        }
        const failure = url.searchParams.get('error_description') ?? url.searchParams.get('error');
        if (failure) {
          sessions.resolve(current, { status: 'failed', error: failure });
          reply(400, 'The provider denied the sign-in.');
          server.close();
          return;
        }
        const code = url.searchParams.get('code');
        const state = String(current.data.state ?? '');
        if (!code || (state && url.searchParams.get('state') && url.searchParams.get('state') !== state)) {
          sessions.resolve(current, { status: 'failed', error: 'The callback carried no valid code.' });
          reply(400, 'The sign-in could not be verified. Start again from OmniHilbras.');
          server.close();
          return;
        }
        try {
          const poll = await exchangeDescriptorCode(id, code, {
            redirectUri: String(current.data.redirectUri ?? ''),
            state,
            ...(typeof current.data.codeVerifier === 'string' ? { codeVerifier: current.data.codeVerifier } : {}),
          });
          if (poll.status !== 'connected') {
            sessions.resolve(current, {
              status: 'failed',
              error: poll.status === 'failed' ? poll.error : 'The sign-in was not completed.',
            });
            reply(400, 'The sign-in could not be completed. Return to OmniHilbras for details.');
          } else {
            const connection = await saveDescriptorConnection(id, current.targetConnectionId, poll);
            sessions.resolve(current, { status: 'connected', connection: publicConnection(connection) });
            reply(200, 'Signed in. You can close this window and return to OmniHilbras.');
          }
        } catch (error) {
          sessions.resolve(current, {
            status: 'failed',
            error: error instanceof Error ? error.message : 'The token exchange failed.',
          });
          reply(500, 'The sign-in could not be completed. Return to OmniHilbras for details.');
        } finally {
          server.close();
        }
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      const redirectUri = `http://localhost:${port}/callback`;
      const callback = beginDescriptorCallback(id, redirectUri);
      const session = sessions.create({
        providerId: id,
        targetConnectionId: targetId,
        verificationUrl: callback.url,
        expiresIn: 300,
        data: {
          redirectUri,
          state: callback.state,
          ...(callback.codeVerifier ? { codeVerifier: callback.codeVerifier } : {}),
        },
      });
      descriptorServers.set(session.id, server);
      server.once('close', () => descriptorServers.delete(session.id));
      setTimeout(() => {
        if (session.status === 'pending') {
          sessions.resolve(session, { status: 'expired', error: 'The sign-in timed out.' });
        }
        server.close();
      }, 5 * 60_000).unref();
      return c.json({
        sessionId: session.id,
        authUrl: callback.url,
        verificationUrl: callback.url,
        expiresAt: new Date(session.expiresAt).toISOString(),
      });
    } catch (error) {
      return fail(c, 'PROVIDER_ERROR', error instanceof Error ? error.message : 'The sign-in could not start.');
    }
  });

  app.get('/v1/oauth/:provider/session/:id', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const id = c.req.param('provider');
    const config = descriptor(id);
    if (!config) return fail(c, 'NOT_SUPPORTED', 'OAuth sign-in for this provider has no executor yet.');
    const session = sessions.get(c.req.param('id'));
    if (session?.providerId !== id) return fail(c, 'NOT_FOUND', 'Unknown sign-in session.');
    if (session.status === 'pending' && Date.now() > session.expiresAt) {
      sessions.resolve(session, { status: 'expired', error: 'The sign-in timed out.' });
    }
    if (session.status !== 'pending' || config.flow === 'callback') return c.json(sessions.publicStatus(session));
    if (session.polling) return c.json(sessions.publicStatus(session));
    session.polling = true;
    try {
      const poll = await pollDescriptorSignIn(id, session.data);
      if (poll.status === 'pending') return c.json(sessions.publicStatus(session));
      if (poll.status !== 'connected') {
        sessions.resolve(session, {
          status: poll.status === 'expired' ? 'expired' : 'failed',
          error: poll.error,
        });
        return c.json(sessions.publicStatus(session));
      }
      const connection = await saveDescriptorConnection(id, session.targetConnectionId, poll);
      sessions.resolve(session, { status: 'connected', connection: publicConnection(connection) });
      return c.json(sessions.publicStatus(session));
    } catch (error) {
      sessions.resolve(session, {
        status: 'failed',
        error: error instanceof Error ? error.message : 'The sign-in failed.',
      });
      return c.json(sessions.publicStatus(session));
    } finally {
      session.polling = false;
    }
  });

  // ── Everything else ───────────────────────────────────────────────────────
  app.all('/v1/oauth/*', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    return fail(c, 'NOT_SUPPORTED', 'OAuth sign-in for this provider has no executor yet; use an API key.');
  });
}
