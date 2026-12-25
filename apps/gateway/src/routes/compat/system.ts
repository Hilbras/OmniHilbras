import { nowIso } from '@omnihilbras/core';
import { streamSSE } from 'hono/streaming';
import { requireOwner } from '../../http.ts';
import { latestPublishedRelease } from '../../release-check.ts';
import type { CompatDeps } from './types.ts';

/** Shell-level routes: the live-change feed, release info, workspace info and shutdown. */
export function registerSystemRoutes({ app, config, dataDir }: CompatDeps): void {
  /** The v4 shell's live-change feed. A heartbeat is enough: the pages re-read on each event. */
  app.get('/v1/events', (c) =>
    streamSSE(c, async (stream) => {
      let closed = false;
      stream.onAbort(() => {
        closed = true;
      });
      while (!closed) {
        await stream.writeSSE({ data: JSON.stringify({ type: 'state', at: nowIso() }) });
        await new Promise((resolve) => setTimeout(resolve, 4_000));
      }
    }),
  );

  app.get('/v1/system/update', async (c) => c.json(await latestPublishedRelease()));

  /**
   * Which workspace this page is talking to. The browser dashboard (20337) and the desktop app
   * (20198) are separate gateways; showing the data directory is the only reliable way to tell them
   * apart before exporting or importing a backup.
   */
  app.get('/v1/system/info', (c) =>
    c.json({
      version: config.version,
      dataDir: dataDir ?? null,
    }),
  );

  app.post('/v1/system/shutdown', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    setTimeout(() => process.kill(process.pid, 'SIGTERM'), 50);
    return c.json({ stopping: true });
  });
}
