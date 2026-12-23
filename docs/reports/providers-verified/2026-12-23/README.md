# Provider live verification — 2026-12-23

Gateway: `http://127.0.0.1:20198` · checked **43** · verified **15** · failed **28**

Recorded by `pnpm verify:providers` (`tools/verify/providers-live.mjs`). One tiny completion per
connection, pinned with the provider and connection headers. Failures name the provider's own
error class, not a gateway guess.

| Provider | Verified | Models | Latency | Error |
|---|---|---|---|---|
| `openai` | ❌ | 0 | 741 ms | Incorrect API key provided: sk-invalid. You can find your API key at https://platform.openai.com/account/api-keys. (invalid_api_key) |
| `kilocode` | ✅ | 478 | 1178 ms |  |
| `kiro` | ❌ | 0 | 50701 ms | permission |
| `nous` | ❌ | 430 | 2031 ms | auth |
| `codex` | ❌ | 5 | 1966 ms | quota |
| `cline` | ❌ | 381 | 1149 ms | quota |
| `clinepass` | ❌ | 9 | 1025 ms | permission |
| `kimi-code` | ❌ | 7 | 1189 ms | auth |
| `minimax-code-global` | ❌ | 4 | 3608 ms | auth |
| `kimi-code-global` | ❌ | 7 | 9605 ms | auth |
| `opencode-console` | ❌ | 10 | 15473 ms | quota |
| `zcode` | ❌ | 2 | 38568 ms | server |
| `codebuddy-intl` | ❌ | 8 | 3637 ms | permission |
| `groq` | ✅ | 11 | 314 ms |  |
| `100milionseek` | ❌ | 2 | 183 ms | permission |
| `aion-labs` | ❌ | 6 | 340 ms | quota |
| `anyrouter` | ❌ | 0 | 9072 ms | auth |
| `apinex` | ❌ | 59 | 180 ms | quota |
| `beatapi` | ✅ | 20 | 1385 ms |  |
| `coarena` | ✅ | 7 | 1486 ms |  |
| `kiraai` | ✅ | 137 | 2317 ms |  |
| `mistral` | ✅ | 0 | 4505 ms |  |
| `nara-router` | ✅ | 36 | 22394 ms |  |
| `numes` | ❌ | 313 | 322 ms | quota |
| `tiarina` | ❌ | 53 | 1326 ms | quota |
| `unorouter` | ❌ | 0 | 3137 ms | quota |
| `vengetic` | ❌ | 14 | 773 ms | quota |
| `xkiro` | ❌ | 144 | 420 ms | permission |
| `zro` | ✅ | 6 | 2040 ms |  |
| `agentrouter` | ✅ | 1 | 12547 ms |  |
| `apmix` | ❌ | 0 | 50447 ms | quota |
| `openrouter` | ✅ | 0 | 4310 ms |  |
| `huggingface` | ❌ | 106 | 193 ms | quota |
| `tokenharbor` | ❌ | 105 | 329 ms | quota |
| `deepseek` | ✅ | 2 | 1489 ms |  |
| `kimi` | ✅ | 5 | 1182 ms |  |
| `grok` | ❌ | 0 | 325 ms | Your team 2363c42e-55ec-4ec9-876a-8be30dcda467 has either used all available credits or reached its monthly spending limit. To continue making API requests, please purchase more credits or raise your spending limit. (permission-denied) |
| `tokenrouter` | ❌ | 185 | 372 ms | permission |
| `agnes-ai` | ✅ | 14 | 713 ms |  |
| `custom-127-0-0-1-8788-122f51f8a1` | ✅ | 12 | 1852 ms |  |
| `custom-127-0-0-1-8789-d79299489e` | ❌ | 7 | 2931 ms | auth |
| `opencode-go` | ❌ | 41 | 466 ms | permission |
| `nvidia` | ✅ | 0 | 474 ms |  |

