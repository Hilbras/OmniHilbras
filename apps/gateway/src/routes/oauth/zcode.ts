import { pollZcodeOAuth, startZcodeOAuth } from '@omnihilbras/providers';
import { fail, requireOwner } from '../../http.ts';
import { v4Connection } from '../../v4.ts';
import { type OAuthDeps, readBody } from './shared.ts';

/** ZCode (Start Plan) CLI polling sign-in. */
export function registerZcodeRoutes(deps: OAuthDeps): void {
  const { app, db, targetFor, saveOAuthConnection, registry } = deps;
  void readBody;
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
}
