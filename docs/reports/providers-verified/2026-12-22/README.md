# Provider live verification — 2026-12-22

Gateway: `http://127.0.0.1:20198` · checked **43** · verified **15** · failed **28**

Recorded by `pnpm verify:providers` (`tools/verify/providers-live.mjs`). One tiny completion per
connection, pinned with the provider and connection headers. Failures name the provider's own
error class, not a gateway guess.

| Provider | Verified | Models | Latency | Error |
|---|---|---|---|---|
| `openai` | ❌ | 0 | 321 ms | the connection lists no chat-capable model |
| `kilocode` | ✅ | 481 | 1196 ms |  |
| `kiro` | ❌ | 0 | 622 ms | permission |
| `nous` | ❌ | 429 | 3353 ms | auth |
| `codex` | ❌ | 5 | 1150 ms | quota |
| `cline` | ❌ | 379 | 215 ms | quota |
| `clinepass` | ❌ | 9 | 195 ms | permission |
| `kimi-code` | ❌ | 7 | 553 ms | auth |
| `minimax-code-global` | ❌ | 4 | 662 ms | auth |
| `kimi-code-global` | ❌ | 7 | 606 ms | auth |
| `opencode-console` | ❌ | 10 | 232 ms | quota |
| `zcode` | ❌ | 2 | 48845 ms | INTERNAL_ERROR |
| `codebuddy-intl` | ❌ | 8 | 413 ms | permission |
| `groq` | ✅ | 11 | 188 ms |  |
| `100milionseek` | ❌ | 2 | 232 ms | permission |
| `aion-labs` | ❌ | 6 | 283 ms | quota |
| `anyrouter` | ❌ | 555 | 313 ms | auth |
| `apinex` | ❌ | 58 | 185 ms | quota |
| `beatapi` | ✅ | 20 | 1910 ms |  |
| `coarena` | ✅ | 10 | 694 ms |  |
| `kiraai` | ✅ | 136 | 10371 ms |  |
| `mistral` | ✅ | 55 | 408 ms |  |
| `nara-router` | ✅ | 36 | 4107 ms |  |
| `numes` | ❌ | 320 | 357 ms | quota |
| `tiarina` | ❌ | 53 | 297 ms | quota |
| `unorouter` | ❌ | 231 | 227 ms | quota |
| `vengetic` | ❌ | 14 | 323 ms | quota |
| `xkiro` | ❌ | 145 | 260 ms | permission |
| `zro` | ✅ | 6 | 806 ms |  |
| `agentrouter` | ✅ | 1 | 2710 ms |  |
| `apmix` | ❌ | 0 | 19755 ms | quota |
| `openrouter` | ✅ | 457 | 964 ms |  |
| `huggingface` | ❌ | 110 | 190 ms | quota |
| `tokenharbor` | ❌ | 105 | 303 ms | quota |
| `deepseek` | ✅ | 2 | 1006 ms |  |
| `kimi` | ✅ | 5 | 3770 ms |  |
| `grok` | ❌ | 0 | 177 ms | the connection lists no chat-capable model |
| `tokenrouter` | ❌ | 181 | 190 ms | permission |
| `agnes-ai` | ✅ | 14 | 4791 ms |  |
| `custom-127-0-0-1-8788-122f51f8a1` | ✅ | 12 | 1580 ms |  |
| `custom-127-0-0-1-8789-d79299489e` | ❌ | 7 | 591 ms | auth |
| `opencode-go` | ❌ | 40 | 271 ms | permission |
| `nvidia` | ✅ | 33 | 332 ms |  |

