import { Check, CircleAlert, ExternalLink, LoaderCircle, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { desktopBridge } from '../lib/electronBridge';
import {
  connectGatewayOauthProvider,
  type GatewayConnection,
  type GatewayOauthSignInStatus,
  getClaudeCodeSignInStatus,
  getClineSignInStatus,
  getCodexSignInStatus,
  getDeviceSignInStatus,
  getKiroSignInStatus,
  getZcodeSignInStatus,
  listGatewayConnections,
  startClaudeCodeSignIn,
  startCodexSignIn,
  startGatewayDeviceSignIn,
  startGatewayOauthSignIn,
  startKiroSignIn,
  startZcodeSignIn,
} from '../lib/gatewayClient';
import { safeProviderUrl } from '../lib/safeUrl';

type Props = {
  providerId: string;
  providerName: string;
  /**
   * A standing caution about connecting at all. Shown before the sign-in starts and
   * requiring an explicit acknowledgement, because a provider whose terms forbid
   * third-party proxy use should not be connected by a single click.
   */
  riskNotice?: string;
  /**
   * A window opened synchronously by the click that started this flow. Browsers
   * only allow that inside a user gesture, so the caller opens a blank tab and
   * this dialog navigates it once the sign-in URL exists.
   */
  signInWindow?: Window | null;
  /**
   * Called when a standing caution is accepted, before the flow starts.
   *
   * The caller opens the sign-in tab here rather than on the click that opened this dialog, because
   * a provider with a caution does not start its flow until the caution is acknowledged. Opening the
   * tab earlier leaves it sitting on about:blank for as long as it takes the user to read the
   * warning, which looks like a broken button and is what a Codex sign-in did before this existed.
   */
  onAcknowledged?: () => void;
  onConnected: (connection: GatewayConnection) => void | Promise<void>;
  onClose: () => void;
  /**
   * Sign a **second** account in beside the provider's existing connection, instead of repairing the
   * one it has. The gateway decides what the sign-in saves to when it starts, so this rides the start
   * request and not the poll. Absent — the default — means the long-standing behaviour: re-signing a
   * provider repairs its one connection.
   */
  addAccount?: boolean;
  /**
   * The account being **edited**: the sign-in replaces that connection's credential instead of
   * adding one or repairing the provider's first. Present only when a row's Edit opened the dialog.
   */
  targetConnectionId?: string;
};

type Phase = 'starting' | 'waiting' | 'connected' | 'failed';

/**
 * Providers that sign in with a device code rather than a redirect. The user types a
 * code into the provider's own page and the gateway polls for the result, so there is
 * no authUrl to navigate to and nothing comes back on a callback.
 *
 * CodeBuddy is in this set because it polls a session the same way, but it hands back a
 * URL and **no** code: the user only approves in the browser. The block below renders the
 * code step only when there is a code, so the two shapes share one path.
 */
const deviceFlowProviders = new Set([
  'opencode-console',
  'opencode',
  'opencode-go',
  'kiro',
  'kimi-code',
  'kimi-code-global',
  'kilocode',
  'minimax-code',
  'minimax-code-global',
  'qoder',
  'codebuddy-cn',
  'codebuddy-intl',
  'nous',
]);

/**
 * Providers that sign in with PKCE and no pasted code, because the exchange needs the verifier that
 * session holds.
 *
 * Claude Code earns its place here by having no usable paste fallback: the exchange is
 * `code + PKCE verifier`, and the verifier lives only on the gateway's session, so a code pasted into
 * a fresh dialog could never be spent. Offering the field would promise something that cannot work.
 */
const pkceOnlyProviders = new Set(['claude-code', 'codex']);

/** How often to ask the gateway whether the browser sign-in finished. */
const pollIntervalMs = 1000;
/** Default wait for redirect flows; a device flow uses the code's own `expiresAt`. */
const waitTimeoutMs = 5 * 60_000;

/**
 * Signs in to a provider through the browser.
 *
 * The user clicks Add connection, the browser opens on the provider's sign-in
 * page, and this dialog waits. The provider redirects back to the gateway, which
 * exchanges the code and saves the connection on its own, so there is normally
 * nothing to paste. The paste field stays available for the case where the
 * provider does not hand the code to a browser redirect.
 */
export function OauthConnectDialog({
  providerId,
  providerName,
  riskNotice,
  signInWindow,
  onAcknowledged,
  onConnected,
  onClose,
  addAccount = false,
  targetConnectionId,
}: Props) {
  const [phase, setPhase] = useState<Phase>('starting');
  const [message, setMessage] = useState('Opening the sign-in page…');
  const [error, setError] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const [paste, setPaste] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [deviceCode, setDeviceCode] = useState<{ userCode?: string; verificationUrl: string } | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [portalNode, setPortalNode] = useState<HTMLElement | null>(null);
  const pollRef = useRef<number | null>(null);
  const timeoutRef = useRef<number | null>(null);
  const missedPollsRef = useRef(0);
  const signInWindowRef = useRef<Window | null>(signInWindow ?? null);
  const settledRef = useRef(false);
  /**
   * The sign-in session this dialog started, for the callback page's post. The session id is the
   * capability that makes that post safe to act on: it is minted by the gateway per sign-in and
   * rides only on the gateway's own callback URL, so a payload that names a different — or no —
   * session is not ours, whoever sends it. An origin check cannot do this job: in development the
   * dashboard talks to the gateway through the Vite proxy, so the post arrives from an origin the
   * dashboard's own config does not name, and a legitimate notice would be dropped.
   */
  const startedSessionRef = useRef<string | null>(null);

  useEffect(() => {
    signInWindowRef.current = signInWindow ?? null;
  }, [signInWindow]);

  /**
   * Shut the tab the caller opened for us, when there is nothing to show in it.
   *
   * The caller opens a blank tab on the click because a popup needs that gesture, and we point it at
   * the provider once the sign-in URL exists. When the start **fails** that URL never arrives, so the
   * tab stays on `about:blank` for as long as the user leaves it there. Measured: a card whose start
   * is refused (a DNS block, a provider outage) showed "Sign-in did not finish" beside an empty tab,
   * which reads as OmniHilbras having broken the browser rather than the sign-in failing.
   *
   * Only a tab *we* opened — one still on `about:blank` — is closed. A tab the user navigated
   * somewhere themselves is theirs, and closing it would lose work they did in it.
   */
  const discardSignInTab = useCallback(() => {
    const opened = signInWindowRef.current;
    signInWindowRef.current = null;
    if (!opened || opened.closed) return;
    try {
      // Reading `location.href` across origins throws; a tab still on about:blank never does.
      if (opened.location.href === 'about:blank') opened.close();
    } catch {
      // Cross-origin: the user, or the provider, has the tab now. Leave it.
    }
  }, []);

  useEffect(() => {
    setPortalNode(document.body);
  }, []);

  const previousFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    // Returns focus to whatever opened the dialog. Without it, closing a sign-in drops a keyboard user at
    // the top of the page instead of the button they used.
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      previousFocusRef.current?.focus({ preventScroll: true });
      previousFocusRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const stopWaiting = useCallback(() => {
    if (pollRef.current !== null) window.clearInterval(pollRef.current);
    if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    pollRef.current = null;
    timeoutRef.current = null;
  }, []);

  useEffect(() => stopWaiting, [stopWaiting]);

  // Point the already-open tab at the provider. Opening a second window here
  // would be blocked, because this runs after the click that granted the gesture.
  const navigateTo = useCallback((authUrl: string) => {
    const safeUrl = safeProviderUrl(authUrl);
    if (!safeUrl) return false;
    const opened = signInWindowRef.current;
    if (opened && !opened.closed) {
      opened.location.href = safeUrl;
      signInWindowRef.current = null;
      return true;
    }
    // In the desktop app `window.open('about:blank')` is denied by the window-open handler; the
    // browser is the only correct place for a provider sign-in, so open it directly instead of
    // making the user click a second "Open" link.
    const bridge = desktopBridge();
    if (bridge) {
      void bridge.openExternal(safeUrl);
      signInWindowRef.current = null;
      return true;
    }
    return false;
  }, []);

  /** Applies a poll result. Shared by both flows so they cannot drift apart. */
  const finish = useCallback(
    (status: GatewayOauthSignInStatus) => {
      if (settledRef.current) return;
      missedPollsRef.current = 0;
      if (status.status === 'pending') return;
      settledRef.current = true;
      stopWaiting();
      if (status.status === 'connected' && status.connection) {
        setPhase('connected');
        const count = status.connection.modelIds.length;
        setMessage(
          count > 0
            ? `Connected to ${status.connection.name} with ${count} models.`
            : `Connected to ${status.connection.name}. The model list is still loading.`,
        );
        // No cast: the status carries a whole connection record, and a trimmed one
        // would leave `resilience` undefined and crash the page.
        void onConnected(status.connection);
        // A tolerated discovery failure arrives as a note alongside a success, and it is
        // the only place the reason will be seen, so it is kept on screen.
        if (status.error) {
          setError(status.error);
          return;
        }
        window.setTimeout(onClose, 1200);
        return;
      }
      discardSignInTab();
      setPhase('failed');
      setError(
        status.error ??
          (status.status === 'expired' ? 'The sign-in expired. Start again.' : 'The sign-in did not complete.'),
      );
    },
    [discardSignInTab, onClose, onConnected, stopWaiting],
  );

  /**
   * The provider's own callback page telling us how the sign-in ended.
   *
   * Cline (and every other redirect flow) finishes on a separate page, which resolves the session on
   * the gateway — so the poll below would keep waiting and eventually report a timeout, while the
   * real reason sat on a tab the operator had probably already closed. Kiro never had this because its
   * device flow is polled directly. The callback page posts `{ type, provider, ok, message, sessionId }`
   * to the tab that opened it; on a success the connection is read back from the gateway (the message
   * carries no credential), and on a failure the message becomes the dialog's error.
   *
   * The payload is trusted only when it names the session **this** dialog started
   * (`startedSessionRef`) — see that field for why the session id, and not the message's origin, is
   * what a payload has to present. Until a start has succeeded there is no session to match, so the
   * listener is inert by construction.
   */
  useEffect(() => {
    let active = true;
    const onPayload = (raw: unknown) => {
      if (!active || settledRef.current) return;
      if (typeof raw !== 'object' || raw === null) return;
      const data = raw as { type?: unknown; ok?: unknown; message?: unknown; sessionId?: unknown };
      if (data.type !== 'omnihilbras:sign-in') return;
      if (typeof data.sessionId !== 'string' || data.sessionId !== startedSessionRef.current) return;
      if (data.ok === true) {
        // The record itself comes from the gateway, never from the page. If it cannot be read the
        // poll is still running and will conclude on its own, so a failure here stays silent.
        void listGatewayConnections()
          .then((connections) => {
            // The card's own record, and only that one: ClinePass is a separate account now, so
            // accepting Cline's connection here would close the dialog on the wrong provider.
            const saved = connections.find((item) => item.providerId === providerId && item.hasCredential);
            if (saved) finish({ status: 'connected', connection: saved });
          })
          .catch(() => undefined);
        return;
      }
      const message = typeof data.message === 'string' ? data.message : 'The sign-in did not complete.';
      finish({ status: 'failed', error: message });
    };
    const onMessage = (event: MessageEvent) => {
      // The callback page posts from the window this dialog opened. The session id is checked inside
      // `onPayload`; requiring the source as well means another window cannot present the id at all.
      if (event.source !== signInWindowRef.current) return;
      onPayload(event.data);
    };
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel('omnihilbras:sign-in');
      channel.onmessage = (event: MessageEvent) => onPayload(event.data);
    } catch {
      // No BroadcastChannel in this browser; the `window.opener` post still arrives as a message.
    }
    window.addEventListener('message', onMessage);
    return () => {
      active = false;
      window.removeEventListener('message', onMessage);
      channel?.close();
    };
  }, [finish, providerId]);

  /** Waits for a session, reporting a dead gateway rather than sitting out the timeout. */
  const watch = useCallback(
    (
      sessionId: string,
      poll: (id: string) => Promise<GatewayOauthSignInStatus>,
      timeoutMessage: string,
      timeoutMs = waitTimeoutMs,
    ) => {
      stopWaiting();
      timeoutRef.current = window.setTimeout(() => {
        settledRef.current = true;
        stopWaiting();
        discardSignInTab();
        setPhase('failed');
        setError(timeoutMessage);
      }, timeoutMs);

      pollRef.current = window.setInterval(() => {
        void poll(sessionId)
          .then((status) => {
            if (settledRef.current) return;
            finish(status);
          })
          .catch((pollError: unknown) => {
            // A single dropped poll is not a failed sign-in, so the next tick tries again.
            // Several in a row means the gateway is gone, and saying so beats leaving the
            // dialog waiting out its full timeout.
            missedPollsRef.current += 1;
            if (missedPollsRef.current < 3) return;
            settledRef.current = true;
            stopWaiting();
            discardSignInTab();
            setPhase('failed');
            setError(pollError instanceof Error ? pollError.message : 'The local gateway stopped responding.');
          });
      }, pollIntervalMs);
    },
    [discardSignInTab, finish, stopWaiting],
  );

  const begin = useCallback(async () => {
    setPhase('starting');
    setMessage('Opening the sign-in page…');
    setError('');
    missedPollsRef.current = 0;

    if (providerId === 'zcode') {
      try {
        // Standalone: ZCode's own OAuth server mints the flow, the user signs in in any browser, and
        // this dialog polls the gateway until the token is saved. Nothing is read from the desktop app.
        const signIn = await startZcodeSignIn('zai', undefined, addAccount, targetConnectionId);
        if (settledRef.current) return;
        startedSessionRef.current = signIn.flowId;
        // The link must survive a blocked popup: the dialog says "open the link below", so the URL
        // is kept in the same state the device-flow panel renders its approval link from.
        setDeviceCode({ verificationUrl: signIn.authorizeUrl });
        const sentToOpenTab = navigateTo(signIn.authorizeUrl);
        setPhase('waiting');
        setMessage(
          sentToOpenTab
            ? 'Sign in to ZCode in your browser. This tab will finish the connection.'
            : 'Your browser blocked the sign-in tab. Open the link below to sign in.',
        );
        watch(
          signIn.flowId,
          async (id) => {
            const status = await getZcodeSignInStatus(id);
            if (status.status === 'ready')
              return { status: 'connected' as const, ...(status.connection ? { connection: status.connection } : {}) };
            if (status.status === 'failed')
              return { status: 'failed' as const, ...(status.message ? { error: status.message } : {}) };
            return { status: status.status };
          },
          'The ZCode sign-in timed out. Start again from OmniHilbras.',
        );
      } catch (startError) {
        settledRef.current = true;
        discardSignInTab();
        setPhase('failed');
        setError(startError instanceof Error ? startError.message : 'The sign-in could not be started.');
      }
      return;
    }

    if (providerId === 'kiro') {
      try {
        const signIn = await startKiroSignIn(addAccount, undefined, targetConnectionId);
        if (settledRef.current) return;
        setDeviceCode({ userCode: signIn.userCode, verificationUrl: signIn.verificationUrl });
        const sentToOpenTab = navigateTo(signIn.verificationUrl);
        setPhase('waiting');
        setMessage(
          sentToOpenTab
            ? 'Approve the request in your browser using the code below. This tab will finish the connection.'
            : 'Your browser blocked the sign-in tab. Open the link below to approve.',
        );
        watch(signIn.sessionId, getKiroSignInStatus, 'The sign-in timed out. Start again from OmniHilbras.');
      } catch (startError) {
        settledRef.current = true;
        discardSignInTab();
        setPhase('failed');
        setError(startError instanceof Error ? startError.message : 'The sign-in could not be started.');
      }
      return;
    }

    if (providerId === 'claude-code') {
      try {
        const signIn = await startClaudeCodeSignIn(addAccount, undefined, targetConnectionId);
        if (settledRef.current) return;
        startedSessionRef.current = signIn.sessionId;
        const sentToOpenTab = navigateTo(signIn.verificationUrl);
        setPhase('waiting');
        setMessage(
          sentToOpenTab
            ? 'Approve the request in your browser. This tab will finish the connection.'
            : 'Your browser blocked the sign-in tab. Open the link below to continue.',
        );
        watch(signIn.sessionId, getClaudeCodeSignInStatus, 'The sign-in timed out. Start again from OmniHilbras.');
      } catch (startError) {
        settledRef.current = true;
        discardSignInTab();
        setPhase('failed');
        setError(startError instanceof Error ? startError.message : 'The sign-in could not be started.');
      }
      return;
    }

    if (providerId === 'codex') {
      try {
        const signIn = await startCodexSignIn(addAccount, undefined, targetConnectionId);
        if (settledRef.current) return;
        startedSessionRef.current = signIn.sessionId;
        const sentToOpenTab = navigateTo(signIn.verificationUrl);
        setPhase('waiting');
        setMessage(
          sentToOpenTab
            ? 'Approve the request in your browser. This tab will finish the connection.'
            : 'Your browser blocked the sign-in tab. Open the link below to continue.',
        );
        watch(signIn.sessionId, getCodexSignInStatus, 'The sign-in timed out. Start again from OmniHilbras.');
      } catch (startError) {
        settledRef.current = true;
        discardSignInTab();
        setPhase('failed');
        setError(startError instanceof Error ? startError.message : 'The sign-in could not be started.');
      }
      return;
    }

    if (deviceFlowProviders.has(providerId)) {
      try {
        const signIn = await startGatewayDeviceSignIn(providerId, addAccount, undefined, targetConnectionId);
        if (settledRef.current) return;
        // The code has to be read by a person, so it is shown here as well as sent
        // to the browser tab. CodeBuddy has no code — an approval URL is the whole
        // instruction — so the block below renders the code step only when there is one.
        setDeviceCode({ userCode: signIn.userCode, verificationUrl: signIn.verificationUrl });
        const sentToOpenTab = navigateTo(signIn.verificationUrl);
        setPhase('waiting');
        setMessage(
          sentToOpenTab
            ? signIn.userCode
              ? 'Approve the request in your browser using the code below. This tab will finish the connection.'
              : 'Approve the request in your browser. This tab will finish the connection.'
            : 'Your browser blocked the sign-in tab. Open the link below to approve.',
        );
        /**
         * The code's own lifetime, not a fixed five minutes.
         *
         * Nous now issues a ten-minute device code; the dialog gave up halfway through it, so a
         * sign-in approved at minute six was reported as unfinished while the gateway's session was
         * still valid. The start response carries `expiresAt`; use it, capped so a provider that
         * states hours cannot leave the dialog open indefinitely.
         */
        const expiresAt = Date.parse(signIn.expiresAt);
        const timeoutMs = Number.isFinite(expiresAt)
          ? Math.max(60_000, Math.min(15 * 60_000, expiresAt - Date.now() + 5_000))
          : waitTimeoutMs;
        watch(
          signIn.sessionId,
          (id) => getDeviceSignInStatus(providerId, id),
          'The sign-in link expired before it was approved. Start again from OmniHilbras.',
          timeoutMs,
        );
      } catch (startError) {
        settledRef.current = true;
        discardSignInTab();
        setPhase('failed');
        setError(startError instanceof Error ? startError.message : 'The sign-in could not be started.');
      }
      return;
    }

    try {
      const signIn = await startGatewayOauthSignIn(providerId, undefined, targetConnectionId, addAccount);
      if (settledRef.current) return;
      startedSessionRef.current = signIn.sessionId;
      const sentToOpenTab = navigateTo(signIn.authUrl);
      setPhase('waiting');
      setMessage(
        sentToOpenTab
          ? `Approve the request in your browser. This tab will finish the connection.`
          : 'Your browser blocked the sign-in tab. Open the link below to continue.',
      );
      watch(
        signIn.sessionId,
        (id) => getClineSignInStatus(id, providerId),
        'The sign-in timed out. Start again, or paste the code if your browser did not return here.',
      );
    } catch (startError) {
      settledRef.current = true;
      discardSignInTab();
      setPhase('failed');
      setError(startError instanceof Error ? startError.message : 'The sign-in could not be started.');
    }
  }, [addAccount, navigateTo, providerId, targetConnectionId, watch]);

  /**
   * The flow starts exactly once per dialog.
   *
   * `begin` is rebuilt whenever `onConnected` or `onClose` changes identity, and the
   * caller passes both as inline arrows, so a plain `useEffect(begin, [begin])` starts
   * a *new* sign-in on every render. For a redirect flow that is merely wasteful; for a
   * device flow it is fatal, because each start mints a fresh single-use code and the
   * browser is sent to whichever one was minted last, while the poll watches another.
   */
  const startedRef = useRef(false);
  useEffect(() => {
    // A provider with a standing caution waits for acknowledgement. The flow is not
    // started on mount in that case, so nothing is sent anywhere until it is accepted.
    if (startedRef.current) return;
    if (riskNotice && !acknowledged) return;
    startedRef.current = true;
    void begin();
  }, [acknowledged, begin, riskNotice, discardSignInTab]);

  async function submitPastedCode() {
    const value = paste.trim();
    if (!value || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const connection = await connectGatewayOauthProvider(providerId, { code: value });
      settledRef.current = true;
      stopWaiting();
      setPhase('connected');
      setMessage(`Connected to ${connection.name} with ${connection.modelIds.length} models.`);
      await onConnected(connection);
      onClose();
    } catch (connectError) {
      setError(connectError instanceof Error ? connectError.message : 'The sign-in could not be completed.');
    } finally {
      setSubmitting(false);
    }
  }

  if (!portalNode) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-3 backdrop-blur-[2px]"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Connect ${providerName}`}
        className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-[480px] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl"
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3">
          <div className="flex items-center gap-1.5" aria-label="Window controls">
            <button
              type="button"
              onClick={onClose}
              aria-label="Close dialog"
              title="Close"
              className="h-3.5 w-3.5 rounded-full bg-danger transition-transform hover:scale-110"
            />
            <button
              type="button"
              onClick={onClose}
              aria-label="Minimize"
              title="Minimize"
              className="h-3.5 w-3.5 rounded-full bg-gold transition-transform hover:scale-110"
            />
            <button
              type="button"
              onClick={onClose}
              aria-label="Maximize"
              title="Maximize"
              className="h-3.5 w-3.5 rounded-full bg-success transition-transform hover:scale-110"
            />
          </div>
          <h2 className="text-sm font-semibold">Connect {providerName}</h2>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full border ${phase === 'failed' ? 'border-danger/30 bg-danger/10 text-danger' : phase === 'connected' ? 'border-success/30 bg-success/10 text-success' : 'border-line bg-bg-soft text-gold-text'}`}
            >
              {phase === 'failed' ? (
                <CircleAlert className="h-4 w-4" />
              ) : phase === 'connected' ? (
                <Check className="h-4 w-4" />
              ) : (
                <LoaderCircle className="h-4 w-4 animate-spin" />
              )}
            </span>
            <div className="min-w-0">
              <p className="text-xs font-semibold" role="status" aria-live="polite">
                {phase === 'connected'
                  ? 'Connected'
                  : phase === 'failed'
                    ? 'Sign-in did not finish'
                    : 'Waiting for the browser'}
              </p>
              <p className="muted mt-1 text-[11px] leading-relaxed">{error || message}</p>
            </div>
          </div>

          {riskNotice && !acknowledged && (
            <div className="mt-4 rounded-xl border border-[#ff6b35]/30 bg-[#ff6b35]/10 p-3">
              <p className="flex items-start gap-1.5 text-[11px] font-semibold text-[#ff6b35]">
                <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Read this before connecting
              </p>
              <p className="mt-1.5 text-[11px] leading-relaxed text-[#ff6b35]">{riskNotice}</p>
              <label className="mt-2.5 flex cursor-pointer items-start gap-2 text-[11px] leading-relaxed text-muted">
                <input
                  type="checkbox"
                  checked={acknowledged}
                  onChange={(event) => {
                    // Ticking this is a user gesture, so it is the one moment a tab may be opened.
                    if (event.target.checked) onAcknowledged?.();
                    setAcknowledged(event.target.checked);
                  }}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#ff6b35]"
                />
                I have read this and accept the risk.
              </label>
            </div>
          )}

          {deviceCode && phase !== 'connected' && (
            <div className="mt-4 rounded-xl border border-gold/25 bg-gold-soft p-3">
              <p className="text-[11px] font-semibold text-gold-text">
                {deviceCode.userCode
                  ? `Approve this code at ${providerName}`
                  : `Approve the request at ${providerName}`}
              </p>
              {deviceCode.userCode && (
                <p className="mt-1 select-all font-mono text-lg tracking-[0.18em] text-text">{deviceCode.userCode}</p>
              )}
              <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                {deviceCode.userCode
                  ? 'The code is filled in for you. If you are asked to sign in first, sign in there and it will bring you back to this approval.'
                  : 'Sign in on the provider’s page to approve. This tab finishes the connection on its own.'}
              </p>
              <a
                href={safeProviderUrl(deviceCode.verificationUrl)}
                target="_blank"
                rel="noreferrer"
                className="btn-ghost mt-2 inline-flex !h-7 !px-2.5 !text-[11px]"
              >
                {deviceCode.userCode ? 'Open the code page' : 'Open the approval page'}
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
          )}

          {phase === 'waiting' && (
            <div className="mt-4 flex items-center gap-2">
              <div
                className="h-1 flex-1 overflow-hidden rounded-full bg-bg-soft"
                role="progressbar"
                aria-label="Waiting for the sign-in to complete"
              >
                <div className="h-full w-1/3 animate-[pulse_1.4s_ease-in-out_infinite] rounded-full bg-gold" />
              </div>
            </div>
          )}

          {(phase === 'starting' || phase === 'waiting') &&
            !showPaste &&
            providerId !== 'zcode' &&
            !deviceFlowProviders.has(providerId) &&
            !pkceOnlyProviders.has(providerId) && (
              <button
                type="button"
                onClick={() => setShowPaste(true)}
                className="btn-ghost mt-4 !h-8 !px-2.5 !text-[11px]"
              >
                Open the sign-in page manually
              </button>
            )}

          {/**
           * A PKCE sign-in cannot be finished from a pasted code — the exchange needs the verifier on
           * the gateway's session, and a code that arrives without it is spent refusable. Saying so is
           * kinder than offering a field that would always fail.
           */}
          {pkceOnlyProviders.has(providerId) && phase !== 'connected' && (
            <p className="muted mt-4 text-[11px] leading-relaxed">
              This sign-in returns to the gateway's own callback, and the code is only valid together with the key the
              gateway generated for it — so there is nothing to paste. If the browser did not come back here, close this
              dialog and start again.
            </p>
          )}

          {showPaste && phase !== 'connected' && (
            <div className="mt-4 rounded-lg border border-line bg-bg-soft/55 p-3">
              <p className="text-[11px] font-semibold">Paste the code instead</p>
              <p className="muted mt-1 text-[11px] leading-relaxed">
                Only needed if your browser did not return to OmniHilbras. Paste the callback URL, a{' '}
                <code className="font-mono">code#state</code> pair, or a bare code.
              </p>
              <input
                value={paste}
                onChange={(event) => {
                  setPaste(event.target.value);
                  setError('');
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void submitPastedCode();
                  }
                }}
                placeholder="http://127.0.0.1:20138/v1/oauth/cline/callback?code=…"
                aria-label="Callback URL or authorization code"
                className="input mt-2 !h-10 !w-full !rounded-lg !border !border-line !bg-surface-2 !px-3 !font-mono !text-[11px]"
                autoComplete="off"
                spellCheck={false}
              />
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void submitPastedCode()}
                  disabled={submitting || !paste.trim()}
                  className="btn-gold !h-9 !px-3 !text-[11px] disabled:opacity-40"
                >
                  {submitting ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {submitting ? 'Connecting' : 'Connect'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowPaste(false);
                    setPaste('');
                  }}
                  className="btn-ghost !h-9 !px-3 !text-[11px]"
                >
                  Back
                </button>
              </div>
            </div>
          )}

          <p className="muted mt-4 flex items-start gap-2 text-[11px] leading-relaxed">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold-text" aria-hidden="true" />
            {providerId === 'zcode'
              ? `The gateway polls ZCode's sign-in server, checks the token against ${providerName}, and stores it encrypted in the local vault. It never reaches browser storage.`
              : `The gateway completes the exchange on its own loopback address, checks the token against ${providerName}, and stores it encrypted in the local vault. It never reaches browser storage.`}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-3">
          {phase === 'failed' && !showPaste && (
            <button
              type="button"
              onClick={() => {
                settledRef.current = false;
                setShowPaste(true);
              }}
              className="btn-ghost !h-10 !px-3 !text-xs"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Paste a code
            </button>
          )}
          <button type="button" onClick={onClose} className="btn-gold !h-10 !flex-1 !rounded-lg !px-3 !text-xs">
            {phase === 'connected' ? 'Done' : 'Close'}
          </button>
        </div>
      </div>
    </div>,
    portalNode,
  );
}
