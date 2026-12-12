import type { ProbeTarget, ProviderManifest } from '@omnihilbras/providers';

/**
 * The probe request a manifest implies.
 *
 * A provider that gates on client identity (AgentRouter) rejects even a correct key when the probe
 * omits its fingerprint headers, so every save/refresh/health path builds its target here.
 */
export function manifestProbeTarget(
  manifest: ProviderManifest,
  options: { apiKey?: string; baseUrl?: string; bearerAuth?: boolean } = {},
): ProbeTarget {
  return {
    providerId: manifest.id,
    baseUrl: options.baseUrl ?? manifest.baseUrl,
    ...(options.apiKey ? { apiKey: options.apiKey } : {}),
    ...(options.bearerAuth ? { bearerAuth: true } : {}),
    ...(manifest.wire ? { wire: manifest.wire } : {}),
    ...(manifest.headers ? { headers: manifest.headers } : {}),
  };
}

/**
 * The probe options a manifest implies.
 *
 * Kept in one place so a provider-specific catalog URL (`modelsUrl`) and a provider with no catalog
 * endpoint (`probe: 'credential'`, Kiro) cannot be remembered in some call sites and forgotten in
 * others — the save, probe, refresh and health paths must all ask the same question.
 */
export function manifestProbeOptions(manifest: ProviderManifest): {
  mode?: 'models' | 'completion' | 'credential';
  model?: string;
  modelsUrl?: string;
  staticModels?: string[];
} {
  return {
    ...(manifest.probe ? { mode: manifest.probe.mode } : {}),
    ...(manifest.probe?.model ? { model: manifest.probe.model } : {}),
    ...(manifest.modelsUrl ? { modelsUrl: manifest.modelsUrl } : {}),
    ...(manifest.models.length > 0 ? { staticModels: manifest.models.map((model) => model.id) } : {}),
  };
}
