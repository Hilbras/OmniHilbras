import {
  beginKiroSignIn,
  beginKiroSocialDeviceSignIn,
  kiroTokenExpiry,
  listKiroProfiles,
  pollKiroSignIn,
  pollKiroSocialDeviceSignIn,
  refreshKiroSocialToken,
  refreshKiroToken,
} from '@omnihilbras/providers';
import { fail, requireOwner } from '../../http.ts';
import { type OAuthDeps, readBody } from './shared.ts';

/** Kiro sign-in: Builder ID / IDC device grant, social device grant, refresh-token import and API keys. */
export function registerKiroRoutes(deps: OAuthDeps): void {
  const { app, sessions, targetFor, saveOAuthConnection, publicConnection, kiroModels, finishKiroSignIn } = deps;
  void readBody;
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
}
