import { type ProviderManifest, ProviderRegistry } from '../manifest.ts';
import { _100milionseek } from './100milionseek.ts';
import { agentrouter } from './agentrouter.ts';
import { agnes_ai } from './agnes-ai.ts';
import { aion_labs } from './aion-labs.ts';
import { anthropic } from './anthropic.ts';
import { anyrouter } from './anyrouter.ts';
import { apinex } from './apinex.ts';
import { apmix } from './apmix.ts';
import { beatapi } from './beatapi.ts';
import { cerebras } from './cerebras.ts';
import { coarena } from './coarena.ts';
import { codex } from './codex.ts';
import { deepinfra } from './deepinfra.ts';
import { deepseek } from './deepseek.ts';
import { fireworks } from './fireworks.ts';
import { gemini } from './gemini.ts';
import { glm } from './glm.ts';
import { glm_cn } from './glm-cn.ts';
import { grok } from './grok.ts';
import { groq } from './groq.ts';
import { huggingface } from './huggingface.ts';
import { hyperbolic } from './hyperbolic.ts';
import { kilocode } from './kilocode.ts';
import { kimi } from './kimi.ts';
import { kiraai } from './kiraai.ts';
import { kiro } from './kiro.ts';
import { lmstudio } from './lmstudio.ts';
import { mimo_free } from './mimo-free.ts';
import { mistral } from './mistral.ts';
import { moonshot } from './moonshot.ts';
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
import { openrouter } from './openrouter.ts';
import { perplexity } from './perplexity.ts';
import { qoder } from './qoder.ts';
import { qwen } from './qwen.ts';
import { qwen_token_plan } from './qwen-token-plan.ts';
import { sambanova } from './sambanova.ts';
import { siliconflow } from './siliconflow.ts';
import { tiarina } from './tiarina.ts';
import { together } from './together.ts';
import { tokenharbor } from './tokenharbor.ts';
import { tokenrouter } from './tokenrouter.ts';
import { unorouter } from './unorouter.ts';
import { vengetic } from './vengetic.ts';
import { vllm } from './vllm.ts';
import { xkiro } from './xkiro.ts';
import { zcode } from './zcode.ts';
import { zhipu } from './zhipu.ts';
import { zro } from './zro.ts';

/** One manifest file per provider; add a file, then list it here. */
export const INITIAL_MANIFESTS: ProviderManifest[] = [
  _100milionseek,
  agentrouter,
  agnes_ai,
  aion_labs,
  anthropic,
  anyrouter,
  apinex,
  apmix,
  beatapi,
  cerebras,
  coarena,
  codex,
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
  fireworks,
  gemini,
  glm_cn,
  glm,
  grok,
  groq,
  huggingface,
  hyperbolic,
  kimi,
  kilocode,
  kiraai,
  kiro,
  lmstudio,
  mimo_free,
  mistral,
  moonshot,
  nara_router,
  nebius,
  nous,
  novita,
  numes,
  nvidia,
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
