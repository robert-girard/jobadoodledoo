# OpenRouter model metadata spike — 2026-07-13

Source: public `https://openrouter.ai/api/v1/models` response queried on
2026-07-13. This records the server-owned v1 catalog only; it does not prove
live fetch/search behavior or output quality.

| Family | Exact ID | Expiration | Prompt USD/token | Completion USD/token | Required metadata |
| --- | --- | --- | ---: | ---: | --- |
| Kimi | `moonshotai/kimi-k2.5` | none | 0.000000375 | 0.000002025 | `response_format` |
| GLM | `z-ai/glm-5.2` | none | 0.00000093 | 0.000003 | `tools`, `tool_choice`, `response_format`, `structured_outputs` |
| DeepSeek | `deepseek/deepseek-v4-flash` | none | 0.00000009 | 0.00000018 | `tools`, `tool_choice`, `response_format`, `structured_outputs` |
| MiniMax | `minimax/minimax-m2.7` | none | 0.00000024 | 0.00000096 | `tools`, `tool_choice`, `response_format`, `structured_outputs` |

All four responses also advertised `max_tokens`. The production catalog in
`lib/llm/catalog.js` pins these exact IDs instead of mutable family aliases.

`moonshotai/kimi-k2.6` was removed from the v1 catalog after a 2026-07-13
fallback contract run returned no structured message content. K2.5 is a pinned
stable replacement selected from current OpenRouter metadata; it must pass the
same live contract before the catalog is treated as release-ready.

`minimax/minimax-m3` returned `MODEL_UNAVAILABLE` during the 2026-07-13
credentialed contract attempt, despite its public metadata. It is deliberately
not in the catalog; `minimax/minimax-m2.7` is the next tested candidate.

This spike does not resolve the live-provider release gates: run
`npm run evaluate:llm` only with the explicit opt-in environment specified in
the README and record results against an approved corpus before enabling the
catalog for production users.
