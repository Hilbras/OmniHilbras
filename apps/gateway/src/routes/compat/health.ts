import { listConnections, nowIso } from '@omnihilbras/core';
import { fail, isViewer } from '../../http.ts';
import { probeSavedConnection } from '../connections.ts';
import type { CompatDeps } from './types.ts';

/** Bound one account probe without leaving a live timer behind after it answers. */
async function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** The per-account reading behind the provider badge; one probe per saved account. */
interface AccountHealth {
  connectionId: string;
  label: string;
  healthy: boolean;
  latencyMs?: number;
  checkedAt: string;
  message: string;
  httpStatus?: number;
  providerCode?: string;
  hint?: string;
}

/** Provider health: one probe per saved account, five-minute reuse unless forced. */
export function registerHealthRoutes({ app, db, vault, registry, onChanged }: CompatDeps): void {
  app.get('/v1/health/:providerId', async (c) => {
    const providerId = c.req.param('providerId');
    const manifest = registry?.get(providerId);
    if (!manifest) {
      return c.json({
        provider: {
          providerId,
          status: 'unavailable',
          verified: 'credential',
          message: 'This provider has no manifest in this gateway.',
          checkedAt: new Date(0).toISOString(),
        },
      });
    }
    // Every enabled account is checked. The page used to take the first one, so a provider with two
    // accounts reported one account's verdict as the provider's.
    const accounts = listConnections(db).filter((item) => item.providerId === providerId && item.enabled);
    if (accounts.length === 0) {
      return c.json({
        provider: {
          providerId,
          status: 'unavailable',
          verified: 'credential',
          message: 'No saved account to test.',
          checkedAt: new Date(0).toISOString(),
        },
      });
    }
    /**
     * Opening the page and then pressing Test must not probe twice, and a page opened minutes later
     * should not wait on a live probe just to render. A check younger than five minutes is returned
     * as-is with its original `checkedAt`; the Test button passes `force=1`.
     */
    const force = c.req.query('force') === '1';
    /**
     * A viewer key is read-only: it may read a recorded check, never start one. This route probes
     * with the stored credential and writes probe state, so a live check is an operator action.
     */
    const viewer = isViewer(c);
    if (force && viewer) {
      return fail(c, 'FORBIDDEN', 'A viewer API key cannot force a live provider check.');
    }
    const checkedAt = nowIso();
    const results = await Promise.all(
      accounts.map(async (connection): Promise<AccountHealth> => {
        const stored = (
          connection as unknown as {
            probe?: { verifiedAt?: string; latencyMs?: number; models?: string[] };
          }
        ).probe;
        if (!force && stored?.verifiedAt && Date.now() - Date.parse(stored.verifiedAt) < 300_000) {
          return {
            connectionId: connection.id,
            label: connection.label,
            healthy: true,
            ...(typeof stored.latencyMs === 'number' ? { latencyMs: stored.latencyMs } : {}),
            checkedAt: stored.verifiedAt,
            message: `Credential accepted · ${stored.models?.length ?? 0} models`,
          };
        }
        if (viewer) {
          // Nothing recent is recorded and a viewer may not start a check: report the last known
          // state instead of spending the stored credential on the caller's behalf.
          return {
            connectionId: connection.id,
            label: connection.label,
            healthy: stored?.verifiedAt !== undefined,
            checkedAt: stored?.verifiedAt ?? new Date(0).toISOString(),
            message: stored?.verifiedAt
              ? 'The last recorded check is older than five minutes; an owner key can refresh it.'
              : 'A viewer API key cannot run a live check.',
          };
        }
        try {
          const result = await within(
            probeSavedConnection(db, vault, connection, manifest, { force }),
            20_000,
            'The provider did not answer within 20 s.',
          );
          const accountCheckedAt = nowIso();
          if (result.ok) {
            return {
              connectionId: connection.id,
              label: connection.label,
              healthy: true,
              latencyMs: result.latencyMs,
              checkedAt: accountCheckedAt,
              message: `Credential accepted · ${result.models.length} models`,
            };
          }
          return {
            connectionId: connection.id,
            label: connection.label,
            healthy: false,
            latencyMs: result.latencyMs,
            checkedAt: accountCheckedAt,
            message: result.message ?? result.error ?? `The provider refused the credential (${result.status ?? 0}).`,
            ...(result.status === undefined ? {} : { httpStatus: result.status }),
            ...(result.providerCode ? { providerCode: result.providerCode } : {}),
            ...(result.hint ? { hint: result.hint } : {}),
          };
        } catch (error) {
          return {
            connectionId: connection.id,
            label: connection.label,
            healthy: false,
            checkedAt: nowIso(),
            message: error instanceof Error ? error.message : 'The credential could not be tested.',
          };
        }
      }),
    );
    if (results.some((result) => result.healthy)) onChanged?.();
    const healthy = results.filter((result) => result.healthy);
    const failed = results.filter((result) => !result.healthy);
    const status = failed.length === 0 ? 'healthy' : 'degraded';
    const firstFailure = failed[0];
    const latencies = results
      .map((result) => result.latencyMs)
      .filter((value): value is number => typeof value === 'number');
    return c.json({
      provider: {
        providerId,
        status,
        verified: 'credential',
        ...(latencies.length === 0 ? {} : { latencyMs: Math.max(...latencies) }),
        message:
          results.length === 1
            ? results[0]?.message
            : failed.length === 0
              ? `${healthy.length} accounts accepted their credentials.`
              : `${healthy.length} of ${results.length} accounts accepted; refused: ${failed.map((result) => result.label).join(', ')}`,
        checkedAt,
        ...(status === 'healthy' || !firstFailure
          ? {}
          : {
              ...(firstFailure.httpStatus === undefined ? {} : { httpStatus: firstFailure.httpStatus }),
              ...(firstFailure.providerCode ? { providerCode: firstFailure.providerCode } : {}),
              ...(firstFailure.hint ? { hint: firstFailure.hint } : {}),
            }),
        accounts: results,
      },
    });
  });
}
