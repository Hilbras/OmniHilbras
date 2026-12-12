import type { ModelCapability } from '@omnihilbras/contract';

export type ProviderGroup = 'oauth' | 'api-key' | 'web-cookie' | 'v2-web' | 'free-tier' | 'hosted' | 'local' | 'custom';

export type ProviderAuth = 'api-key' | 'oauth' | 'web-cookie' | 'local' | 'custom';

export interface ManifestModel {
  id: string;
  name?: string;
  upstreamId?: string;
  capabilities?: ModelCapability[];
  contextWindow?: number;
}

export interface ProviderManifest {
  id: string;
  name: string;
  aliases?: string[];
  group: ProviderGroup;
  authType: ProviderAuth;
  /** Every way a credential can be supplied (a provider may offer OAuth and API keys). */
  authModes?: Array<'oauth' | 'api-key'>;
  baseUrl: string;
  /** Wire family; defaults to openai-compatible. `kiro` and `codex` are not plain HTTP JSON. */
  wire?: 'openai-compatible' | 'anthropic-messages' | 'gemini' | 'responses' | 'kiro' | 'codex' | 'qoder';
  docsUrl?: string;
  /**
   * Where this provider publishes its catalog, when it is not `<baseUrl>/models`. Kilo Code serves
   * `/api/gateway/models` while its chat path is `/api/openrouter/chat/completions`.
   */
  modelsUrl?: string;
  /**
   * How to check the credential. `models` is a read-only list call; `completion` spends one token
   * because the provider's /models endpoint answers without authentication (NVIDIA does) and would
   * accept a bad key. `credential` performs no request — used where the sign-in flow itself already
   * proved the credential and the provider publishes no catalog endpoint (Kiro).
   */
  probe?: { mode: 'models' | 'completion' | 'credential'; model?: string };
  /**
   * Request headers the provider requires in addition to auth. AgentRouter, for example, rejects
   * anything that does not look like the Claude CLI before it even checks the key.
   */
  headers?: Record<string, string>;
  /**
   * A catalog whose request/response shape is provider-specific. `kiro` signs an Amazon Q request
   * and reads `{ models: [{ modelId, tokenLimits }] }`, so the generic `/models` parser cannot read it.
   */
  catalog?: { kind: 'kiro' | 'codex' | 'cline' | 'opencode-console' };
  capabilities: ModelCapability[];
  models: ManifestModel[];
  /**
   * The provider accepts any model id and publishes no fixed list. Such a manifest carries no model
   * rows — a placeholder row would appear in the catalog as a real, duplicate model id.
   */
  acceptsAnyModel?: boolean;
}

/** Declarative catalog: one manifest per provider, aliases resolve to an id. */
export class ProviderRegistry {
  private readonly byId = new Map<string, ProviderManifest>();
  private readonly aliasToId = new Map<string, string>();

  register(manifest: ProviderManifest): this {
    if (this.byId.has(manifest.id)) throw new Error(`duplicate provider id: ${manifest.id}`);
    const aliases = [manifest.id, ...(manifest.aliases ?? [])];
    for (const alias of aliases) {
      if (this.aliasToId.has(alias)) throw new Error(`duplicate provider alias: ${alias}`);
    }
    this.byId.set(manifest.id, manifest);
    for (const alias of aliases) this.aliasToId.set(alias, manifest.id);
    return this;
  }

  get(idOrAlias: string): ProviderManifest | undefined {
    const id = this.aliasToId.get(idOrAlias) ?? idOrAlias;
    return this.byId.get(id);
  }

  list(): ProviderManifest[] {
    return [...this.byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  modelIds(): string[] {
    return this.list().flatMap((manifest) => manifest.models.map((model) => model.id));
  }
}
