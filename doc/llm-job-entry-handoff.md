# LLM-Assisted Job Entry: implementation and tuning handoff

Last updated: 2026-07-13  
Status: implemented in the working tree; release remains gated by factual
evaluation and staging tasks in [the implementation plan](./llm-job-entry-implementation-plan.md).

## Prompt and JSON contract

Authored prompts are in [lib/llm/prompt.js](../lib/llm/prompt.js); the current
version is job-entry-v2. A run persists that version only. Raw prompts, fetched
pages, provider requests/responses, and credentials are deliberately not stored.

The prompt supplies the extraction policy: fetched content is untrusted; prefer
JobPosting JSON-LD, visible employer content, then metadata; do not invent
facts; retain sources; separate qualification types; use unknown work mode when
unsupported; and produce source-derived summaries.

The field-level contract is separately supplied as strict JSON Schema from
[lib/llm/output-schema.js](../lib/llm/output-schema.js), which the OpenRouter
adapter sends. It requires source, jobLink, sourceUrls, company, companySite,
role, salary, workMode, officeFrequency, jobDescription, notes, warnings, and
all jobDetails sections: summary, responsibilities, requiredQualifications,
preferredQualifications, educationExperience, benefits, compensation, workMode,
hiringNotes, and sourceNotes. Extra properties are forbidden, lengths are
capped, and workMode is remote, hybrid, onsite, or unknown.

The provider schema is not trusted alone. Local validateExtraction checks types,
allowed keys, required nonempty source/company/role/job link, HTTP(S) URLs,
submitted-URL retention, two distinct summaries, and source notes. It permits
one repair request. Invalid output cannot create an application; normal
application validation runs again before the SQLite write.

Tuning recommendation: add human-readable descriptions to every JSON Schema
property and a concise field map to the system prompt before the next
prompt-version change. This removes ambiguity around officeFrequency and
hiringNotes instead of relying mainly on field names.

## Architecture

    Static browser UI
      -> authenticated server.js APIs
      -> settings service / run service
      -> SQLite, AES-256-GCM credential crypto, SQLite-backed worker
      -> credential validation and bounded public-page fetch
      -> OpenRouter adapter and OpenRouter
      -> strict schema plus local quality validation
      -> shared application service and SQLite
      -> browser polling, generation metadata, and cost display

URL entry creates a persisted queued run and returns 202. The worker
revalidates/decrypts the per-user key, fetches the public page, requests
structured extraction, validates locally, and transactionally creates one
normal user-scoped application only on success. Duplicate URLs do not spend
provider credit or overwrite an existing application. The in-app path does not
call the temporary agent API and does not use AGENT_TOKEN. Search fallback is
disabled in v1.

## Code map

| Area | Location |
| --- | --- |
| Prompt/version | [lib/llm/prompt.js](../lib/llm/prompt.js) |
| Curated model catalog | [lib/llm/catalog.js](../lib/llm/catalog.js) |
| OpenRouter adapter | [lib/llm/providers/openrouter.js](../lib/llm/providers/openrouter.js) |
| SSRF-safe retrieval | [lib/llm/safe-fetch.js](../lib/llm/safe-fetch.js) |
| Schema/quality gate | [lib/llm/output-schema.js](../lib/llm/output-schema.js) |
| Queue/recovery/logs | [lib/llm/run-service.js](../lib/llm/run-service.js) |
| Settings/crypto | [lib/llm/settings-service.js](../lib/llm/settings-service.js), [lib/llm/credential-crypto.js](../lib/llm/credential-crypto.js) |
| Persistence/costs | [lib/database.js](../lib/database.js) |
| HTTP/UI | [server.js](../server.js), [public/app.js](../public/app.js) |
| Evaluation | [lib/llm/evaluation.js](../lib/llm/evaluation.js), [scripts/evaluate-llm-job-entry.js](../scripts/evaluate-llm-job-entry.js) |

## Configuration

| Parameter | Purpose |
| --- | --- |
| LLM_CREDENTIAL_ENCRYPTION_KEY | Required for credentials; canonical base64 of exactly 32 bytes. |
| LLM_JOB_ENTRY_CONCURRENCY | Optional worker concurrency; default 1, capped at 8. |
| Per-user max run cost | Settings field, not an environment variable; defaults to USD 0.25. Stops repair when known reported cost reaches it and rejects a completed run above it. An OpenRouter key limit is the hard pre-spend cap. |
| Per-user max run duration | Settings field, not an environment variable; defaults to 60 seconds (allowed range 5–120). It is a whole-run ceiling, including credential validation, fetch, extraction, and repair. |
| DATABASE_FILE, DATA_DIR | SQLite/data location. |
| APP_PASSWORD, SESSION_SECRET | Fallback browser authentication. |
| OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_AUDIENCE, OIDC_REDIRECT_URI, OIDC_POST_LOGOUT_REDIRECT_URI | Keycloak/OIDC authentication. |
| PORT | HTTP port; default 3000. |
| AGENT_TOKEN, AGENT_OWNER_USERNAME | Separate agent bridge; unused by LLM entry. |

Test-only opt-in configuration is LLM_LIVE_TEST=1,
JOBADOODLEDOO_OPENROUTER_DEV_KEY, LLM_TEST_JOB_URL, LLM_TEST_MODEL, and
LLM_EVALUATION_CORPUS. The development key must never become a runtime fallback
or be committed.

## Fixed safety and cost boundaries

| Boundary | Current setting |
| --- | --- |
| URLs | Public HTTP(S), no credentials, 2,048 characters maximum |
| Redirects | 3 maximum; every hop is public-address checked |
| Fetch | 12 seconds; HTML/JSON only; 1.5 MB decompressed maximum |
| Source content | Title, metadata, JSON-LD, visible text; 80,000 characters maximum |
| Provider request | Remaining whole-run time (60 seconds by default), temperature 0, 4,000 completion tokens; OpenRouter routing prefers throughput |
| Repair | One additional extraction request maximum |
| Output | Strings: 8,000 chars; arrays: 40 items and 2,000 chars/item |

No browser cookies or authentication are forwarded to source pages or the
provider. The fetcher blocks loopback, private, link-local, multicast,
documentation, and IPv4-mapped IPv6 equivalents.

## Data, operations, and release

llm_provider_credentials holds the AES-256-GCM encrypted key envelope, masked
hint, and validation metadata. llm_job_entry_runs holds user-scoped status,
prompt version, provider/model, source URLs, usage, exact USD nano-unit cost,
safe errors/warnings, and linked application ID. Logs contain a hashed user ID,
model, status, latency, tokens, cost, and safe failure details; they omit
credentials, URLs, prompts, page content, and raw output.

Back up SQLite and the encryption key separately. Losing the key makes stored
provider keys unreadable. Encryption-key rotation needs decrypt-and-reencrypt
migration; changing the variable alone loses access to stored credentials.

The OpenRouter catalog retains moonshotai/kimi-k2.5, z-ai/glm-5.2,
deepseek/deepseek-v4-flash, and minimax/minimax-m2.7, but only DeepSeek V4
Flash is enabled after v2 compatibility checks. Kimi, GLM, and MiniMax remain
visible but disabled pending a structured-output fix or replacement.
Anthropic/OpenAI are disabled placeholders. Server tools were unreliable in
credentialed testing, so v1 uses the bounded application-owned fetch path. See
[live spike evidence](./openrouter-live-spike-2026-07-13.md) and
[model spike evidence](./openrouter-model-spike-2026-07-13.md).

For tuning: make focused prompt/schema/catalog/retrieval changes; bump
PROMPT_VERSION for behavioral changes; update deterministic tests; run npm run
ci and, after UI work, npm run test:browser; then run opt-in live verification
and the approved private corpus across every enabled model. Record quality,
latency, cost, failures, and catalog decisions.

Current evidence includes unit/integration coverage, five Playwright flows, a
Docker build, live structured-output checks for the enabled DeepSeek model, a
four-model private evaluation baseline, and a temporary-instance HTTP-to-worker
confirmation. It is not release sign-off.

The latest instrumented matrix is summarized in
`doc/llm-evaluation-run-2026-07-13.md`; its private JSON and HTML report are
generated under ignored `output/` with `npm run report:llm:benchmark`.
Complete SPIKE-03/04, EVAL-02/03, and REL-02/03 in
[the implementation plan](./llm-job-entry-implementation-plan.md) before release.
