export const VERSION = '5.0.0-rc.3';

export interface GatewayConfig {
  version: string;
  allowedOrigins: readonly string[];
  allowAnyHost: boolean;
  logErrors: boolean;
  /** What the process listens on, so the dashboard can print the real client endpoint. */
  listen: { host: string; port: number };
}

export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function defaultConfig(overrides: Partial<GatewayConfig> = {}): GatewayConfig {
  const extraOrigins = (process.env.OMNIHILBRAS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const port = Number(process.env.OMNIHILBRAS_PORT ?? 20138);
  const host = process.env.OMNIHILBRAS_HOST ?? '127.0.0.1';
  return {
    version: VERSION,
    allowedOrigins: [
      // The gateway's own origin. A same-origin proxy (the dashboard server, the Vite dev server,
      // the desktop shell) rewrites `Origin` to this so the CSRF check keeps its meaning; without
      // an allowlist entry for it every write through that proxy would be refused.
      `http://127.0.0.1:${port}`,
      `http://localhost:${port}`,
      'http://localhost:20137',
      'http://127.0.0.1:20137',
      'http://localhost:20138',
      'http://127.0.0.1:20138',
      'http://localhost:20237',
      'http://127.0.0.1:20237',
      'http://127.0.0.1:20337',
      'http://localhost:20337',
      'app://omnihilbras',
      ...extraOrigins,
    ],
    allowAnyHost: false,
    logErrors: true,
    listen: {
      host,
      port,
    },
    ...overrides,
  };
}
