import { createServer, type Server } from 'node:http';
import {
  beginCodexSignIn,
  CODEX_CALLBACK_PATH,
  CODEX_CALLBACK_PORT,
  CODEX_MODELS,
  exchangeCodexCode,
  listCodexModels,
} from '@omnihilbras/providers';
import { fail, requireOwner } from '../../http.ts';
import type { OAuthSession } from '../../oauth-sessions.ts';
import { type OAuthDeps, readBody } from './shared.ts';

/** OpenAI Codex loopback-callback sign-in. */
export function registerCodexRoutes(deps: OAuthDeps): void {
  const { app, sessions, targetFor, saveOAuthConnection, publicConnection } = deps;
  void readBody;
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
}
