import type { RouteContext } from './route-context.js';
import { sendJson } from '../core/http.js';

const pxpipePrefix = '/v1/pxpipe';

/**
 * `GET /v1/pxpipe` — **configuration status, not a liveness probe.**
 *
 * It answered `ok` with a timestamp for every caller, whether `OMNIHILBRAS_PXPIPE_URL` was set or
 * not, and the spec called that a pipe health check. An operator reading `ok` concluded the external
 * compressor was reachable; nothing had been contacted. It now reports what the gateway actually
 * loaded, and the two values are deliberately different words: `configured` says a URL is in effect,
 * `not_configured` says the opt-in was never set. Neither claims the far end answers.
 *
 * A real probe would need the pipe's request shape and would cost a request on every poll; the
 * TokenSaver already reports whether a configured pipe *ran* (`GET /v1/token-saver`), which is the
 * measurement that matters to a request.
 */
export async function handlePxpipeRoute(ctx: RouteContext): Promise<boolean> {
  const { request, response, url, service, origin } = ctx;
  if (request.method === 'GET' && url.pathname === pxpipePrefix) {
    const configured = service.config()?.pxpipe;
    sendJson(response, 200, {
      pxpipe: configured ? 'configured' : 'not_configured',
      ...(configured ? {
        ...(configured.timeoutMs === undefined ? {} : { timeoutMs: configured.timeoutMs }),
        ...(configured.minChars === undefined ? {} : { minChars: configured.minChars }),
      } : {}),
      /** Stated in the body so a caller cannot read the word above as a health verdict. */
      probed: false,
      timestamp: new Date().toISOString(),
    }, origin);
    return true;
  }
  return false;
}
