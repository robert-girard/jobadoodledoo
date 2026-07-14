# LLM-assisted job entry decisions

Adopted implementation defaults, 2026-07-13. These follow the recommendation
column in the implementation plan unless noted otherwise.

| IDs | Outcome |
| --- | --- |
| DEC-01, DEC-19 | A server-owned exact-ID catalog is used. Models outside the catalog are rejected; availability can be changed centrally. |
| DEC-02, DEC-14 | OpenRouter server tools failed the credentialed spike (HTTP 500/404 despite a valid key), so v1 selects the application-owned bounded fetch fallback. No unrestricted preview endpoint remains. |
| DEC-03, DEC-17 | `LLM_CREDENTIAL_ENCRYPTION_KEY` is required for stored credentials. AES-256-GCM envelopes use user/provider AAD; keys are masked, replace-only, and removable. Lost keys require credential replacement. |
| DEC-04, DEC-16 | The toggle and active provider/model are per-user settings in the existing static SPA Settings view. |
| DEC-05 | Save validates the key and the worker validates again immediately before extraction. |
| DEC-06, DEC-15 | Runs persist, return `202`, poll by status endpoint, enforce idempotency and duplicate avoidance, and recover unspent interrupted work once. |
| DEC-07–10 | Create only after local validation; duplicate URLs never overwrite; date/status are user inputs; unknown work mode is explicit. |
| DEC-11–13 | Provider cost is stored as USD integer nano-units; failed billable attempts are included; fetch/token/time bounds and strict output validation apply. |
| DEC-18 | Store normalized result, source URLs, safe errors, and usage only. Do not store raw pages, prompts, keys, or raw provider responses. |
| DEC-20 | Release threshold remains the plan’s proposed threshold. It requires an approved corpus and factual review before production enablement. |

## Fallback fetch selection

The fallback resolves and rejects private/link-local/loopback/multicast and
documentation addresses, rechecks each redirect, restricts scheme, redirects,
content type, decompressed size, and timeout, strips active HTML content, and
passes compact text plus JSON-LD to the model as untrusted data. It never sends
browser cookies or credentials to job sites. Search fallback is intentionally
not enabled in v1.
