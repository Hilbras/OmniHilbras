import { beginNousDeviceSignIn, pollNousDeviceSignIn, probeProvider } from '@omnihilbras/providers';
import { fail, requireOwner } from '../../http.ts';
import { manifestProbeOptions, manifestProbeTarget } from '../../probe-options.ts';
import { type OAuthDeps, readBody } from './shared.ts';

/** Nous Research portal device-code sign-in. */
export function registerNousRoutes(deps: OAuthDeps): void {
  const { app, sessions, targetFor, saveOAuthConnection, publicConnection, registry } = deps;
  void readBody;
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
}
