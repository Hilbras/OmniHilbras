import type { ProviderManifest } from '../manifest.ts';

/**
 * GLM (China): manifest-only. A BigModel coding-plan API key for the mainland GLM endpoint on open.bigmodel.cn. This is a separate product and a separate key from the Z.ai coding-plan key (`glm`) and from the ZCode Start Plan subscription (`zcode`); the key is kept in the gateway vault and sent only to open.bigmodel.cn. Check cannot prove a pasted key from a public catalog.
 */
export const glm_cn: ProviderManifest = {
  id: 'glm-cn',
  name: 'GLM (China)',
  group: 'api-key',
  authType: 'api-key',
  baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
  docsUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
  capabilities: ['chat', 'streaming', 'tools'],
  acceptsAnyModel: true,
  models: [],
};
