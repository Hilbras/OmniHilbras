import { randomBytes } from 'node:crypto';

export type OAuthSessionStatus = 'pending' | 'connected' | 'failed' | 'expired';

export interface OAuthSession {
  id: string;
  providerId: string;
  /** The connection this sign-in writes to, chosen when it starts. */
  targetConnectionId: string;
  userCode?: string;
  verificationUrl?: string;
  expiresAt: number;
  status: OAuthSessionStatus;
  connection?: unknown;
  error?: string;
  /** A second poll must not exchange the same grant while the first is in flight. */
  polling?: boolean;
  /** Provider-specific grant state (device code, registered client pair). */
  data: Record<string, unknown>;
}

export interface OAuthPublicStatus {
  status: OAuthSessionStatus;
  userCode?: string;
  verificationUrl?: string;
  expiresAt?: string;
  error?: string;
  connection?: unknown;
}

/**
 * Device-flow sign-in sessions.
 *
 * In memory on purpose: a session is a short-lived capability that only matters while the dialog is
 * polling, and losing it on restart is the same as the dialog timing out. The id is random and the
 * store is keyed by it, so a poll cannot name another provider's session.
 */
export class OAuthSessionStore {
  private readonly sessions = new Map<string, OAuthSession>();
  private readonly timer: NodeJS.Timeout;
  private readonly ttlMs: number;

  constructor(ttlMs = 15 * 60_000) {
    this.ttlMs = ttlMs;
    this.timer = setInterval(() => this.sweep(), 60_000);
    this.timer.unref();
  }

  create(input: {
    providerId: OAuthSession['providerId'];
    targetConnectionId: string;
    userCode?: string;
    verificationUrl?: string;
    expiresIn?: number;
    data: Record<string, unknown>;
  }): OAuthSession {
    const id = randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + Math.max(60_000, (input.expiresIn ?? this.ttlMs / 1000) * 1000);
    const session: OAuthSession = {
      id,
      providerId: input.providerId,
      targetConnectionId: input.targetConnectionId,
      ...(input.userCode ? { userCode: input.userCode } : {}),
      ...(input.verificationUrl ? { verificationUrl: input.verificationUrl } : {}),
      expiresAt,
      status: 'pending',
      data: input.data,
    };
    this.sessions.set(id, session);
    return session;
  }

  get(id: string): OAuthSession | undefined {
    return this.sessions.get(id);
  }

  resolve(session: OAuthSession, patch: { status: OAuthSessionStatus; connection?: unknown; error?: string }): void {
    session.status = patch.status;
    if (patch.connection !== undefined) session.connection = patch.connection;
    if (patch.error !== undefined) session.error = patch.error;
  }

  publicStatus(session: OAuthSession): OAuthPublicStatus {
    return {
      status: session.status,
      ...(session.userCode ? { userCode: session.userCode } : {}),
      ...(session.verificationUrl ? { verificationUrl: session.verificationUrl } : {}),
      ...(session.status === 'connected' ? {} : { expiresAt: new Date(session.expiresAt).toISOString() }),
      ...(session.error ? { error: session.error } : {}),
      ...(session.connection !== undefined ? { connection: session.connection } : {}),
    };
  }

  private sweep(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions) {
      // Keep a resolved session for a minute so a last poll still reads its connection.
      if (session.status === 'pending' ? now > session.expiresAt : now > session.expiresAt + 60_000) {
        this.sessions.delete(id);
      }
    }
  }
}
