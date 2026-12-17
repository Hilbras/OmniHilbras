import type { ApiKeyRole } from '@omnihilbras/contract';

export interface Principal {
  kind: 'dashboard' | 'api-key';
  role: ApiKeyRole;
  apiKeyId?: string;
}

export type AppEnv = {
  Variables: {
    requestId: string;
    principal?: Principal;
    /** Whether API-key auth was enforced for this request (reported by `/v1/keys`). */
    authEnforced?: boolean;
  };
};
