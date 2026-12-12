import { useCallback, useEffect, useRef, useState } from 'react';
import { desktopBridge } from './electronBridge';
import { gatewayBase, isGatewayReachable, onGatewayReachabilityChange, openGatewayStateStream } from './gatewayClient';

/**
 * Whether the gateway is answering, and a way to hear that it started again.
 *
 * Two things this fixes, both of which bit repeatedly:
 *
 * **The badge used to be hardcoded.** The sidebar said "Gateway online" because that string
 * was in the markup, not because anything had been asked. So during a gateway outage the
 * dashboard confidently reported the one thing that was false.
 *
 * **A page that rendered the offline error never recovered.** It fetched once on mount, the
 * fetch failed, and the message stayed — even after the gateway came back seconds later. The
 * only way out was a manual reload, which is the wrong instinct when the fix is "nothing, it
 * already recovered". Nothing was watching, because a page that had failed made no further
 * requests to notice a change.
 *
 * So this polls. The gateway's own `/` index answers in about a millisecond with a few hundred
 * bytes — service, build, and the dashboard URL when one is configured — so the poll costs
 * neither a connection-vault read nor a health sweep, and it is the only way a page that has
 * already failed can learn it stopped failing.
 */
const POLL_MS = 4_000;

/**
 * Why the gateway is not answering, when it is not.
 *
 * `refused` is the case worth separating: the gateway is **up** and returned 403 because this
 * browser's origin is not on its allowlist. Calling that "offline" sends the user to restart
 * a server that is already running correctly — which is exactly what happened here, four
 * times, while a stray `vite preview` on :4173 was the actual cause.
 */
export type GatewayProblem = 'unreachable' | 'refused' | 'unauthorized';

/**
 * Names why a probe that got an HTTP answer was not OK. Only 403 means the gateway declined this
 * origin. A 401 means the gateway is up and did not accept this page's credentials, which points at
 * the dashboard token or a missing sign-in, not at the origin, so it must not read as "refused".
 */
export function problemForStatus(status: number): GatewayProblem {
  if (status === 403) return 'refused';
  if (status === 401) return 'unauthorized';
  return 'unreachable';
}

export type GatewayState = {
  /** `undefined` until the first probe answers — "not known yet", not "up". */
  reachable: boolean | undefined;
  /** Set when reachable is false, so the reason is available without a second probe. */
  problem?: GatewayProblem;
  /** Ticks once each time the gateway comes back after being down. */
  restoredAt: number | null;
  /**
   * The version the answering gateway reports, when it reported one.
   *
   * Read from the probe it already makes, so "is this the code in front of me?" costs nothing.
   * Twice during the Codex work a change was described as live while this process was still serving
   * the previous build, and nothing on screen could tell. This is the thing that would have.
   */
  buildVersion?: string;
  /** How long the answering gateway process has been up, when it reported one. */
  uptimeMs?: number;
  /** Probes immediately, rather than waiting out the interval. */
  checkNow: () => void;
};

/** Dispatched on the window when the gateway returns, so any page can reload its data. */
export const GATEWAY_RESTORED_EVENT = 'omnihilbras:gateway-restored';

export function useGatewayStatus(): GatewayState {
  const [reachable, setReachable] = useState<boolean | undefined>(() => isGatewayReachable());
  const [problem, setProblem] = useState<GatewayProblem | undefined>(() =>
    isGatewayReachable() === false ? 'unreachable' : undefined,
  );
  const [restoredAt, setRestoredAt] = useState<number | null>(null);
  const [buildVersion, setBuildVersion] = useState<string | undefined>(undefined);
  const [uptimeMs, setUptimeMs] = useState<number | undefined>(undefined);
  const wasDown = useRef(false);

  const checkNow = useCallback(() => {
    let cancelled = false;
    void (async () => {
      try {
        // `/health?light=1`, not `/`: the dashboard is served same-origin through a proxy that
        // forwards `/v1/*`, `/health` and `/metrics`, while `/` redirects to the dashboard shell.
        // Probing `/` therefore returned the shell's HTML (a 200 with no `build`) — which is why the
        // sidebar and the About page both said "build unknown". `light=1` keeps the four-second poll
        // to build + uptime instead of scanning the connection table for a provider summary it does
        // not render.
        //
        // In the desktop app the token lives in main, so the probe goes through the bridge. A direct
        // fetch there would be cross-origin, carry no token, and report the running gateway as down.
        const bridge = desktopBridge();
        let ok: boolean;
        let status: number;
        let reported: unknown;
        let uptime: unknown;
        if (bridge) {
          const result = await bridge.gateway.request('/health?light=1');
          ok = result.ok;
          status = result.status;
          try {
            const body = result.text
              ? (JSON.parse(result.text) as { build?: { version?: unknown }; uptimeMs?: unknown })
              : undefined;
            reported = body?.build?.version;
            uptime = body?.uptimeMs;
          } catch {
            reported = undefined;
            uptime = undefined;
          }
        } else {
          const response = await fetch(`${gatewayBase}/health?light=1`, {
            cache: 'no-store',
            headers: { accept: 'application/json' },
          });
          ok = response.ok;
          status = response.status;
          const body = await response
            .clone()
            .json()
            .catch(() => undefined as unknown);
          reported = (body as { build?: { version?: unknown } } | undefined)?.build?.version;
          uptime = (body as { uptimeMs?: unknown } | undefined)?.uptimeMs;
        }
        if (cancelled) return;
        setReachable(ok);
        if (!ok) {
          setProblem(problemForStatus(status));
          wasDown.current = true;
        } else {
          setProblem(undefined);
          if (typeof reported === 'string') setBuildVersion(reported);
          if (typeof uptime === 'number' && Number.isFinite(uptime)) setUptimeMs(uptime);
        }
        if (ok && wasDown.current) {
          // Only announce a *restoration*, never the first success — otherwise every page
          // load would fire the event and every listener would refetch for no reason.
          wasDown.current = false;
          setRestoredAt(Date.now());
          if (typeof window !== 'undefined') window.dispatchEvent(new Event(GATEWAY_RESTORED_EVENT));
        }
      } catch {
        if (cancelled) return;
        setReachable(false);
        // A thrown fetch means nothing answered at all, as opposed to a refusal.
        setProblem('unreachable');
        wasDown.current = true;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onChange = onGatewayReachabilityChange((next) => {
      setReachable(next);
      if (next && wasDown.current) {
        wasDown.current = false;
        setRestoredAt(Date.now());
        if (typeof window !== 'undefined') window.dispatchEvent(new Event(GATEWAY_RESTORED_EVENT));
      }
    });
    const timer = window.setInterval(checkNow, POLL_MS);
    // The gateway pushes a notification when connections or health change; refresh immediately on it
    // instead of waiting out the poll. The poll stays as a fallback (desktop, a dropped stream, an error).
    const closeStream = openGatewayStateStream(() => checkNow());
    checkNow();
    return () => {
      onChange();
      closeStream();
      window.clearInterval(timer);
    };
  }, [checkNow]);

  return { reachable, problem, restoredAt, buildVersion, uptimeMs, checkNow };
}

/**
 * Re-runs a loader when the gateway comes back.
 *
 * A page that failed to load has no other way to try again, and a page that loaded fine
 * should refresh anyway — its data was fetched while the gateway was in whatever state it was
 * in, and the whole point of the event is that this is worth redoing.
 */
export function useGatewayReload(loader: () => void, deps: readonly unknown[] = []): void {
  const latest = useRef(loader);
  latest.current = loader;
  useEffect(() => {
    const onRestored = () => latest.current();
    window.addEventListener(GATEWAY_RESTORED_EVENT, onRestored);
    return () => window.removeEventListener(GATEWAY_RESTORED_EVENT, onRestored);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
