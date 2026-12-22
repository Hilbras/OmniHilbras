import { type ProviderManifest, ProviderRegistry } from '../manifest.ts';
import { _100milionseek } from './100milionseek.ts';
import { agentrouter } from './agentrouter.ts';
import { agnes } from './agnes.ts';
import { agnes_ai } from './agnes-ai.ts';
import { aion_labs } from './aion-labs.ts';
import { anthropic } from './anthropic.ts';
import { anyrouter } from './anyrouter.ts';
import { apiAirforce } from './api-airforce.ts';
import { apinex } from './apinex.ts';
import { apmix } from './apmix.ts';
import { baidu } from './baidu.ts';
import { bazaarlink } from './bazaarlink.ts';
import { beatapi } from './beatapi.ts';
import { byteplus } from './byteplus.ts';
import { cerebras } from './cerebras.ts';
import { chutes } from './chutes.ts';
import { coarena } from './coarena.ts';
import { codex } from './codex.ts';
import { cohere } from './cohere.ts';
import { deepinfra } from './deepinfra.ts';
import { deepseek } from './deepseek.ts';
import { featherless } from './featherless.ts';
import { fireworks } from './fireworks.ts';
import { gemini } from './gemini.ts';
import { glm } from './glm.ts';
import { glm_cn } from './glm-cn.ts';
import { grok } from './grok.ts';
import { groq } from './groq.ts';
import { huggingface } from './huggingface.ts';
import { hyperbolic } from './hyperbolic.ts';
import { kiloGateway } from './kilo-gateway.ts';
import { kilocode } from './kilocode.ts';
import { kimchi } from './kimchi.ts';
import { kimi } from './kimi.ts';
import { kiraai } from './kiraai.ts';
import { kiro } from './kiro.ts';
import { llm7 } from './llm7.ts';
import { lmstudio } from './lmstudio.ts';
import { mimo_free } from './mimo-free.ts';
import { minimax } from './minimax.ts';
import { minimaxCn } from './minimax-cn.ts';
import { mistral } from './mistral.ts';
import { moonshot } from './moonshot.ts';
import { morph } from './morph.ts';
import { nara_router } from './nara-router.ts';
import { nebius } from './nebius.ts';
import { nous } from './nous.ts';
import { novita } from './novita.ts';
import { numes } from './numes.ts';
import { nvidia } from './nvidia.ts';
import {
  claudeCode,
  cline,
  clinepass,
  codebuddyCn,
  codebuddyIntl,
  kimiCode,
  kimiCodeGlobal,
  minimaxCode,
  minimaxCodeGlobal,
  opencodeConsole,
} from './oauth-descriptors.ts';
import { ollama } from './ollama.ts';
import { openai } from './openai.ts';
import { openaiCompatible } from './openai-compatible.ts';
import { opencode } from './opencode.ts';
import { opencode_go } from './opencode-go.ts';
import { opencodeZen } from './opencode-zen.ts';
import { openrouter } from './openrouter.ts';
import { perplexity } from './perplexity.ts';
import { poolside } from './poolside.ts';
import { qoder } from './qoder.ts';
import { qwen } from './qwen.ts';
import { qwen_token_plan } from './qwen-token-plan.ts';
import { sambanova } from './sambanova.ts';
import { sensenova } from './sensenova.ts';
import { sensenovaIntl } from './sensenova-intl.ts';
import { siliconflow } from './siliconflow.ts';
import { synthetic } from './synthetic.ts';
import { tencent } from './tencent.ts';
import { tiarina } from './tiarina.ts';
import { together } from './together.ts';
import { tokenharbor } from './tokenharbor.ts';
import { tokenrouter } from './tokenrouter.ts';
import { unorouter } from './unorouter.ts';
import { v1m } from './v1m.ts';
import { vengetic } from './vengetic.ts';
import { venice } from './venice.ts';
import { vercelAiGateway } from './vercel-ai-gateway.ts';
import { vllm } from './vllm.ts';
import { volcengineArk } from './volcengine-ark.ts';
import { xiaomiMimo } from './xiaomi-mimo.ts';
import { xiaomiTokenPlan } from './xiaomi-tokenplan.ts';
import { xkiro } from './xkiro.ts';
import { zcode } from './zcode.ts';
import { zhipu } from './zhipu.ts';
import { zro } from './zro.ts';

/** One manifest file per provider; add a file, then list it here. */
export const INITIAL_MANIFESTS: ProviderManifest[] = [
  _100milionseek,
  agentrouter,
  agnes,
  agnes_ai,
  aion_labs,
  anthropic,
  anyrouter,
  apiAirforce,
  apinex,
  apmix,
  baidu,
  bazaarlink,
  beatapi,
  byteplus,
  cerebras,
  chutes,
  coarena,
  codex,
  cohere,
  cline,
  clinepass,
  codebuddyCn,
  codebuddyIntl,
  minimaxCode,
  minimaxCodeGlobal,
  kimiCode,
  kimiCodeGlobal,
  opencodeConsole,
  claudeCode,
  deepinfra,
  deepseek,
  featherless,
  fireworks,
  gemini,
  glm_cn,
  glm,
  grok,
  groq,
  huggingface,
  hyperbolic,
  kimchi,
  kimi,
  kiloGateway,
  kilocode,
  kiraai,
  kiro,
  llm7,
  lmstudio,
  mimo_free,
  minimax,
  minimaxCn,
  mistral,
  moonshot,
  morph,
  nara_router,
  nebius,
  nous,
  novita,
  numes,
  nvidia,
  opencodeZen,
  poolside,
  sensenova,
  sensenovaIntl,
  synthetic,
  tencent,
  v1m,
  venice,
  vercelAiGateway,
  volcengineArk,
  xiaomiMimo,
  xiaomiTokenPlan,
  ollama,
  openai,
  openaiCompatible,
  opencode_go,
  opencode,
  openrouter,
  perplexity,
  qwen_token_plan,
  qoder,
  qwen,
  sambanova,
  siliconflow,
  tiarina,
  together,
  tokenharbor,
  tokenrouter,
  unorouter,
  vengetic,
  vllm,
  xkiro,
  zcode,
  zhipu,
  zro,
];

export function createProviderRegistry(): ProviderRegistry {
  const registry = new ProviderRegistry();
  for (const manifest of INITIAL_MANIFESTS) registry.register(manifest);
  return registry;
}
