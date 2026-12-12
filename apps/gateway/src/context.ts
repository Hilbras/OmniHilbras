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
  };
};
