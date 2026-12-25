import { beginKiloCodeSignIn, listKiloCodeModels, pollKiloCodeSignIn } from '@omnihilbras/providers';
import { fail, requireOwner } from '../../http.ts';
import { type OAuthDeps, readBody } from './shared.ts';

/** Kilo Code device-link sign-in. */
export function registerKilocodeRoutes(deps: OAuthDeps): void {
  const { app, sessions, targetFor, saveOAuthConnection, publicConnection } = deps;
  void readBody;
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
}
