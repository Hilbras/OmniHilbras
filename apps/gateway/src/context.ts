import type { ApiKeyRole } from '@omnihilbras/contract';

export interface Principal {
  kind: 'dashboard' | 'api-key';
  role: ApiKeyRole;
  apiKeyId?: string;
}

export type AppEnv = {
  Variables: {
    /** Caller-facing correlation ID; may be reused by an upstream client. */
    requestId: string;
    /** Gateway-generated unique ID for persistence and request-scoped internal attribution. */
    internalRequestId: string;
    principal?: Principal;
    /** Whether API-key auth was enforced for this request (reported by `/v1/keys`). */
    authEnforced?: boolean;
  };
};
