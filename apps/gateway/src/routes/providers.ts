import type { OpenAPIHono } from '@hono/zod-openapi';
import { type ProviderRegistry, TRANSLATION_PAIRS } from '@omnihilbras/providers';
import type { AppEnv } from '../context.ts';
import { fail } from '../http.ts';

export function registerProviderRoutes(app: OpenAPIHono<AppEnv>, registry: ProviderRegistry | undefined): void {
  app.get('/v1/providers', (c) => c.json({ object: 'list' as const, data: registry?.list() ?? [] }));

  app.get('/v1/translators', (c) =>
    c.json({
      object: 'list' as const,
      data: TRANSLATION_PAIRS.map((pair) => ({ ...pair })),
    }),
  );

  app.get('/v1/providers/:id', (c) => {
    const manifest = registry?.get(c.req.param('id'));
    return manifest ? c.json(manifest) : fail(c, 'NOT_FOUND', 'Provider not found.');
  });
}
