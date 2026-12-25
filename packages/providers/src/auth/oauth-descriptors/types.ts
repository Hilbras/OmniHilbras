export type DescriptorWire = 'openai-compatible' | 'anthropic-messages';

export interface DescriptorModel {
  id: string;
  name: string;
}

export interface OAuthDescriptor {
  id: string;
  name: string;
  baseUrl: string;
  wire: DescriptorWire;
  headers?: Record<string, string>;
  models: DescriptorModel[];
  flow: 'device' | 'poll' | 'callback';
  /** PKCE is required by MiniMax and Claude Code. */
  pkce?: boolean;
  authModes?: Array<'oauth' | 'api-key'>;
  /** Live catalog reader kind, when the provider publishes one. */
  catalog?: 'cline' | 'opencode-console';
  deviceUrl?: string;
  tokenUrl?: string;
  refreshUrl?: string;
  authorizeUrl?: string;
  clientId?: string;
  scope?: string;
  audience?: string;
  /** CodeBuddy returns the approval URL and polls the token endpoint by state. */
  stateUrl?: string;
  pollHeaders?: Record<string, string>;
  deviceHeaders?: Record<string, string>;
}
