import { createServer, type Server } from 'node:http';
import type { Connection } from '@omnihilbras/contract';
import {
  beginDescriptorCallback,
  beginDescriptorSignIn,
  descriptor,
  exchangeDescriptorCode,
  listClineModels,
  listOpencodeConsoleModels,
  pollDescriptorSignIn,
} from '@omnihilbras/providers';
import { fail, requireOwner } from '../../http.ts';
import { type OAuthDeps, readBody } from './shared.ts';

/** Descriptor-driven coding-tool OAuth: device/poll/callback flows and the catch-all refusal. */
export function registerDescriptorRoutes(deps: OAuthDeps): void {
  const { app, sessions, targetFor, saveOAuthConnection, publicConnection } = deps;
  void readBody;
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
