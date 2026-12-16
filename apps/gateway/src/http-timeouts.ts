/**
 * Inbound HTTP keep-alive.
 *
 * Node's default `keepAliveTimeout` is five seconds. Coding agents keep one connection open between
 * turns and hydration, so the server closed an idle socket while the client still considered it
 * reusable; the next write then failed with `write EPIPE`. A local single-operator gateway can
 * afford a long idle window, and headers must be allowed to outlive it.
 */
export const INBOUND_KEEP_ALIVE_MS = 300_000;
export const INBOUND_HEADERS_TIMEOUT_MS = 305_000;
export const INBOUND_REQUEST_TIMEOUT_MS = 600_000;

export interface TimeoutServer {
  keepAliveTimeout: number;
  headersTimeout: number;
  requestTimeout: number;
}

export function configureInboundTimeouts(server: TimeoutServer): void {
  server.keepAliveTimeout = INBOUND_KEEP_ALIVE_MS;
  server.headersTimeout = INBOUND_HEADERS_TIMEOUT_MS;
  server.requestTimeout = INBOUND_REQUEST_TIMEOUT_MS;
}
