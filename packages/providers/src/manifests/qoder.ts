import type { ProviderManifest } from '../manifest.ts';

/**
 * Qoder: Personal Access Token (`pt-...`) connection.
 *
 * Qoder publishes no OpenAI-compatible inference API. The adapter exchanges the PAT for a short-lived
 * job token, signs the private COSY request, and speaks Qoder's SSE envelope. The model keys are the
 * account's catalog keys; the static list below only lets the router advertise them before the first
 * catalog read.
 */
export const qoder: ProviderManifest = {
  id: 'qoder',
  name: 'Qoder',
  group: 'api-key',
  authType: 'api-key',
  wire: 'qoder',
  baseUrl: 'https://api2.qoder.sh',
  docsUrl: 'https://qoder.com/account/integrations',
  probe: { mode: 'credential' },
  capabilities: ['chat', 'streaming', 'tools', 'reasoning'],
  models: [
    { id: 'auto', name: 'Auto' },
    { id: 'ultimate', name: 'Ultimate' },
    { id: 'performance', name: 'Performance' },
    { id: 'efficient', name: 'Efficient' },
    { id: 'lite', name: 'Lite' },
    { id: 'qmodel_38max', name: 'Qwen3.8-Max' },
    { id: 'qmodel_latest', name: 'Qwen3.7-Max' },
    { id: 'qmodel', name: 'Qwen3.7-Plus' },
    { id: 'qfmodel', name: 'Qwen3.8-Flash' },
    { id: 'kmodel_latest', name: 'Kimi-K3' },
    { id: 'kmodel', name: 'Kimi-K2.7-Code' },
    { id: 'gmodel', name: 'GLM-5.3' },
    { id: 'gfmodel', name: 'GLM-5.3-Flash' },
    { id: 'dmodel', name: 'DeepSeek-V4-Pro' },
    { id: 'dfmodel', name: 'DeepSeek-V4-Flash' },
    { id: 'mmodel', name: 'MiniMax-M3' },
    { id: 'smodel', name: 'Sonus' },
    { id: 'cmodel', name: 'Cantus' },
  ],
};
