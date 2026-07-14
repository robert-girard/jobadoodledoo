# LLM-Assisted Job Entry Implementation Plan

Status: Proposed for implementation  
Last updated: 2026-07-13  
Primary requirement: [`doc/llm-job-entry-prd.md`](./llm-job-entry-prd.md)

## 1. Purpose

This plan turns the LLM-assisted job-entry PRD into an implementation sequence
that can be handed to a third party. It covers the browser experience, server
and SQLite changes, OpenRouter integration, prompt and scraping behavior,
security, cost accounting, deployment, and testing.

The task checklist in section 15 is the implementation source of truth. Update
the checkboxes and the status block below in the same pull request as the work
they describe. Do not mark a phase complete until its listed exit criteria pass.

### Status block

| Field | Value |
| --- | --- |
| Current phase | Phase 5: live LLM verification, docs, and release |
| Implementation owner | Codex |
| Branch/PR | Working tree (not yet committed) |
| Last completed task | REL-01 v2 local-staging HTTP-to-worker confirmation |
| Current blockers | Convert the user-approved applications_latest.json into a reviewed private corpus, reconcile provider billing/latency evidence, resolve v2 structured-output regressions for disabled Kimi/GLM/MiniMax entries, and complete staging/soak evidence; OpenRouter server tools were unreliable in the credentialed spike, so v1 uses the bounded application-owned fetch fallback |
| Next task | Review/split the viable corpus candidates, then evaluate the enabled DeepSeek model; separately investigate or replace disabled model entries before any re-enable |

### Checklist convention

- `[ ]` not started
- `[~]` in progress (replace with `[ ]` or `[x]` before merging because this is
  not a standard GitHub task state)
- `[x]` complete and verified
- A task ID must remain stable after implementation begins. Add new tasks rather
  than renumbering existing ones.

## 2. Scope and success criteria

The v1 release is successful when an authenticated user can:

1. Open Settings, enable LLM-assisted entry, save and validate an encrypted
   OpenRouter API key, and select one supported OpenRouter model.
2. Paste a public job-posting URL in the add form and receive specific guidance
   when configuration is incomplete.
3. Submit the URL, leave the request running safely through ordinary reverse
   proxy timeouts, and see progress, success, or an actionable failure.
4. Receive one user-scoped application populated with source-derived structured
   `jobDetails`, fallback text fields, canonical/source URLs, and LLM cost
   metadata.
5. View the exact provider-reported cost for that application and aggregate
   cost grouped by model.
6. Continue to add and edit applications manually when LLM support is disabled
   or unavailable.

Anthropic and OpenAI appear as disabled placeholders in Settings. Their API
clients and pricing logic are not part of v1.

## 3. Requirements and current-system references

Implementation must treat the following repository documents and code as the
baseline, in descending order of authority:

1. [`doc/llm-job-entry-prd.md`](./llm-job-entry-prd.md) defines the product
   requirements and phased provider rollout.
2. [`AGENTS.md`](../AGENTS.md) defines the current application record, allowed
   values, security constraints, and verification expectations.
3. [`add-job-application-api`](../.codex/skills/add-job-application-api/SKILL.md)
   is the closest description of today's external LLM harness. Reuse its
   recommended payload, source URL retention, structured detail categories, and
   quality checks. The in-process implementation must not require its bearer
   token or call its API endpoint back over HTTP.
4. [`add-job-application`](../.codex/skills/add-job-application/SKILL.md) provides
   the older file-based harness behavior and additional prompt-quality guidance,
   especially the required role summary.
5. [`doc/linkedin-job-ingestion.md`](./linkedin-job-ingestion.md) defines the
   current scraping playbook: URL canonicalization, JSON-LD/meta/visible-text
   priorities, thin-page detection, fallback discovery, confidence/source notes,
   field mapping, and section extraction. It is a reference for the LLM prompt
   and evaluation corpus; it is not a mandate to embed a full browser in v1.
6. [`lib/application-utils.js`](../lib/application-utils.js),
   [`lib/database.js`](../lib/database.js), and [`server.js`](../server.js) are
   the existing validation, URL-upsert, user scoping, and API implementation.

OpenRouter behavior is externally versioned. Verify these official references
during the provider spike and again before release:

- [Tool/function calling](https://openrouter.ai/docs/guides/features/tool-calling)
- [Web fetch server tool](https://openrouter.ai/docs/guides/features/server-tools/web-fetch)
- [Web search server tool](https://openrouter.ai/docs/guides/features/server-tools/web-search)
- [Model metadata and `supported_parameters`](https://openrouter.ai/docs/guides/overview/models)
- [Usage and cost accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting)
- [API-key credit/limit check](https://openrouter.ai/docs/api/reference/limits)
- [API errors](https://openrouter.ai/docs/api/reference/errors-and-debugging)

The web fetch and web search server tools are currently documented as beta.
Their compatibility and billing behavior therefore must be proven by Phase 0,
not assumed from the documentation.

For development and the opt-in Phase 0/live checks, the local ignored `.env`
contains `JOBADOODLEDOO_OPENROUTER_DEV_KEY`. The key has a $5 daily limit. Test
scripts may read this variable, but must never print it, persist it in SQLite,
copy it into fixtures, expose it to the browser, or run from the default
`npm test`/CI path. This operator development key is not a fallback credential
for product requests; the shipped feature always uses the current user's
encrypted provider credential.

## 4. PRD issues, gaps, and required decisions

The PRD is directionally sufficient but not implementation-complete. Resolve
all items marked **Release blocker** before feature code is considered stable.
The recommendation column gives the implementation default if product does not
choose differently.

| ID | Priority | Issue or gap | Recommended decision |
| --- | --- | --- | --- |
| DEC-01 | Release blocker | “Kimi”, “GLM”, “DeepSeek”, and “MiniMax” are model families, not API model IDs. Models can be renamed, retired, or lack required parameters. | Keep a server-owned catalog of exact IDs, labels, and capabilities. Select one tested ID per family during Phase 0. Users choose a friendly label; releases update IDs. Reject IDs outside the catalog. |
| DEC-02 | Release blocker | The PRD says the LLM gets a fetch tool, but does not say whether Jobadoodledoo executes it or OpenRouter does. This affects SSRF, dependencies, cost, and model compatibility. | For v1, use bounded OpenRouter `openrouter:web_fetch` and `openrouter:web_search` server tools behind the provider adapter. Run the fallback in section 8 if the Phase 0 spike fails. Do not ship an unrestricted server-side URL fetcher. |
| DEC-03 | Release blocker | “Encrypted storage” has no key-management design. Encryption without a separately managed key is only obfuscation. | Require `LLM_CREDENTIAL_ENCRYPTION_KEY`, a 32-byte base64 secret, whenever credentials are stored or used. Encrypt with AES-256-GCM and a random nonce. Never expose or log decrypted keys. Document backup and key-loss behavior. |
| DEC-04 | Release blocker | The PRD calls the toggle “global” while also saying all settings are per user. | Interpret “global” as the signed-in user's master toggle. No instance-wide administrator toggle is in v1. An operator can disable the feature by omitting the encryption key. |
| DEC-05 | Release blocker | “Valid API key” is not defined. A syntactically plausible key may be revoked or out of credit. | Validate on save with OpenRouter's authenticated key/limit endpoint. Store validation status and time, but retry validation at execution because validity can change. Distinguish invalid key, insufficient credit, and rate limit. |
| DEC-06 | Release blocker | The PRD does not define synchronous versus asynchronous processing. Model tool use can outlast browser, NGINX, or Cloudflare request timeouts. | Use a persisted asynchronous run. `POST` returns `202`; the browser polls a run endpoint. A small SQLite-backed single-process worker recovers queued/interrupted work after restart. |
| DEC-07 | Release blocker | The PRD says to create immediately but does not define review-before-save behavior. LLM output can be wrong. | Preserve the PRD's immediate-create behavior for v1: create only after strict validation, then show and allow normal editing. Do not create partial records. A draft/review workflow is a future enhancement. |
| DEC-08 | Release blocker | Duplicate behavior is undefined. The external agent API upserts by URL, while the manual API always creates. Reprocessing can overwrite manual fields and incur needless cost. | Canonicalize and check user-owned URLs before starting an LLM call. Return the existing application without spending or modifying it. Do not expose force-reprocess in v1 until merge semantics are designed. |
| DEC-09 | Release blocker | `dateApplied` and `status` are required, but a URL alone does not prove that the user applied today. | Show `dateApplied` and `status` in the URL flow, defaulted to today and `applied`, and submit those user-controlled values. The LLM must not infer them. |
| DEC-10 | Release blocker | `workMode` has no unknown value. Current normalization silently defaults missing/invalid values to `remote`, which can fabricate data. | Add `unknown` to the model, form, filters, normalization, README, and `AGENTS.md`. If product rejects a model change, require the user to choose work mode before submission; do not let the LLM guess. |
| DEC-11 | High | “Cost” does not define unit, precision, whether web-tool charges are included, or whether failed attempts count in totals. | Store provider-reported raw usage plus integer nano-units and a unit/currency. Per-entry cost is the successful run linked to it. Aggregate totals include every billable run, including failed extraction, grouped by status and model. Label the UI clearly. |
| DEC-12 | High | The PRD does not set a per-run budget or maximum tool calls. An agentic fetch/search loop can create unexpected spend. | Cap fetches, searches, content tokens, completion tokens, wall time, and retries in server configuration. Display a preflight warning that final cost varies. Recommend users create limited OpenRouter keys. |
| DEC-13 | High | The output contract is described only as “matching the schema.” It does not define unknown fields, warnings, source evidence, or quality thresholds. | Use the strict extraction schema in section 9 and server-side normalization. Require source URLs and source notes. Treat page text as untrusted and reject malformed or incomplete required data. |
| DEC-14 | High | The external harness can browse/search dynamically, but the current in-app `/api/preview` is a simple unrestricted server-side fetch and is not safe or sufficient as the new scraper. | Do not reuse `fetchJobPreview` as the LLM fetch tool. Either harden it separately or retire it once URL entry provides equivalent UX. Add SSRF regression coverage if it remains. |
| DEC-15 | High | Multi-tab/double-submit, restart recovery, cancellation, and retry semantics are unspecified. | Generate an idempotency key in the browser, enforce one active run per user/canonical URL, recover `queued` runs, mark stale `running` runs interrupted then retry once, and disable the submit button while active. Cancellation can remain future scope. |
| DEC-16 | Medium | The settings UI is called a “page,” but the app is currently a single static view without routing. | Add an accessible Applications/Settings view switch in the existing static SPA. Do not introduce a frontend framework solely for this feature. |
| DEC-17 | Medium | API-key replacement/removal and masking behavior is absent. | Never return the key. Return only `configured`, `keyHint`, validation status, and timestamps. A blank input means unchanged; an explicit Remove action deletes it and deactivates that provider/model. |
| DEC-18 | Medium | Data retention for prompts, fetched pages, model output, and errors is unspecified. | Store prompt version, normalized extraction, source URLs, usage, and redacted errors. Do not store raw API keys, full raw pages, authorization headers, or full provider responses. Keep source-derived application content under existing user data retention. |
| DEC-19 | Medium | Provider/model failure and deprecation UX is unspecified. | Return stable application error codes with safe messages. A catalog model can be marked unavailable without deleting settings; the UI then reports “selected model unavailable” and requires reselection. |
| DEC-20 | Medium | There is no stated quality bar against the current external harness. | Use section 13's characterization/evaluation suite. Release only when all curated models meet minimum structural and factual checks on the agreed corpus. |

## 5. Proposed architecture

Keep provider-specific code and orchestration out of `server.js`. The HTTP layer
authenticates and delegates; the application service owns user scoping,
normalization, duplicate checks, and writes.

```mermaid
flowchart LR
  UI[Static browser UI] -->|authenticated settings/run API| HTTP[server.js routes]
  HTTP --> Settings[LLM settings service]
  HTTP --> Runs[Ingestion run service]
  Settings --> DB[(SQLite)]
  Settings --> Vault[credential crypto]
  Runs --> DB
  Runs --> Worker[SQLite-backed worker]
  Worker --> Registry[provider registry]
  Registry --> OR[OpenRouter adapter]
  OR -->|server fetch/search tools + structured output| OpenRouter[OpenRouter API]
  Worker --> Normalize[application normalization and validation]
  Normalize --> AppService[shared application service]
  AppService --> DB
```

Suggested modules (names may be adjusted, responsibilities may not):

```text
lib/
  application-service.js
  llm/
    catalog.js
    credential-crypto.js
    output-schema.js
    prompt.js
    provider-registry.js
    run-service.js
    run-worker.js
    settings-service.js
    providers/
      openrouter.js
test/
  fixtures/job-pages/
  fixtures/llm-responses/
  llm-*.test.js
  browser/llm-job-entry.spec.js
```

Use Node's built-in `fetch` and `crypto` unless the Phase 0 spike proves an SDK
provides material schema/tool-loop safety. Keep dependencies small. If strict
JSON Schema validation cannot be implemented clearly in a focused local module,
add a small established validator such as Ajv and document why it pays for
itself.

### Provider contract

Define and test a minimal provider interface rather than leaking OpenRouter
response shapes into the orchestration layer:

```js
{
  id: "openrouter",
  validateCredential({ apiKey, signal }),
  extractJob({ apiKey, modelId, jobLink, prompt, schema, limits, signal })
  // -> { payload, usage, providerRequestIds, sourceUrls, warnings }
}
```

Future Anthropic/OpenAI adapters implement this contract. Provider adapters may
use different tool APIs, but `run-service`, persistence, and application creation
remain provider-neutral.

### Application write path

Extract shared functions from the existing route logic so both manual and LLM
entry call repository/service code directly. The new server-side flow must not:

- call `POST /api/agent/applications` over localhost;
- use `AGENT_TOKEN` or `AGENT_OWNER_USERNAME`;
- trust a user ID supplied by the browser; or
- write SQLite outside `lib/database.js`/the repository layer.

The authenticated context supplies `user.id`. The LLM flow uses existing URL
normalization and application validation, with a transaction linking the
successful run and new application. Retain the agent endpoint for the external
harness until a separate deprecation decision is made.

## 6. Persistence and migrations

Add a new numbered migration; never edit migration 1 after it has shipped.
Backup and restore tests must cover databases created before this feature.

### User settings

Use the existing `user_settings.settings_json` for non-secret selection state:

```json
{
  "llm": {
    "enabled": false,
    "activeProvider": "",
    "activeModel": ""
  }
}
```

Provide repository getters and patch/update methods. Merge only known keys and
preserve unrelated future settings. Validate that `activeProvider` is enabled
in the provider registry and `activeModel` belongs to its curated catalog.

### Credentials table

Secrets do not belong in `settings_json`:

```sql
CREATE TABLE llm_provider_credentials (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  encrypted_api_key TEXT NOT NULL,
  key_hint TEXT NOT NULL DEFAULT '',
  validation_status TEXT NOT NULL,
  validated_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, provider)
);
```

`encrypted_api_key` is a versioned envelope containing algorithm, nonce,
ciphertext, and authentication tag. Use the user ID and provider as
authenticated additional data so ciphertext cannot be moved between records.
Do not store a reversible key hint; keep at most the last four non-secret
characters.

### Ingestion runs and cost

Persist work before contacting the provider:

```sql
CREATE TABLE llm_job_entry_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id TEXT REFERENCES applications(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL,
  submitted_url TEXT NOT NULL,
  canonical_url TEXT NOT NULL,
  status TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  provider_request_ids_json TEXT NOT NULL DEFAULT '[]',
  source_urls_json TEXT NOT NULL DEFAULT '[]',
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  total_tokens INTEGER,
  cost_amount_nanos INTEGER,
  cost_unit TEXT,
  usage_json TEXT NOT NULL DEFAULT '{}',
  warnings_json TEXT NOT NULL DEFAULT '[]',
  error_code TEXT,
  error_message TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, idempotency_key)
);

CREATE INDEX llm_job_entry_runs_user_created_idx
  ON llm_job_entry_runs (user_id, created_at DESC);
CREATE INDEX llm_job_entry_runs_user_model_idx
  ON llm_job_entry_runs (user_id, provider, model);
```

Allowed statuses: `queued`, `running`, `succeeded`, `failed`, `duplicate`, and
`interrupted`. Define transitions in one module and reject invalid transitions.

Convert the provider decimal cost to integer nano-units with string/decimal
logic, not binary floating-point. Preserve a minimized `usage_json` for provider
fields that do not map to common columns. Confirm the OpenRouter cost unit in
the provider spike. Do not display `$` unless the stored unit is USD.

For application list/detail responses, attach derived metadata from the linked
successful run without adding LLM fields to manual form payloads:

```json
{
  "llmGeneration": {
    "runId": "uuid",
    "provider": "openrouter",
    "model": "exact/model-id",
    "promptVersion": "job-entry-v2",
    "cost": { "amount": "0.001234567", "unit": "USD" },
    "promptTokens": 1234,
    "completionTokens": 456,
    "createdAt": "ISO timestamp"
  }
}
```

## 7. API contract

All endpoints below require the existing browser authentication and operate only
on `authContext(req).user.id`. Apply the same body-size limits and safe JSON
errors across all routes. The current `readJson` has no size limit; add one as
part of this work or before accepting settings/run payloads.

### Settings

`GET /api/llm/settings`

```json
{
  "enabled": false,
  "activeProvider": "",
  "activeModel": "",
  "providers": [
    {
      "id": "openrouter",
      "label": "OpenRouter",
      "functional": true,
      "configured": false,
      "keyHint": "",
      "validationStatus": "missing",
      "validatedAt": null,
      "models": [
        { "id": "vendor/exact-id", "label": "Kimi …", "available": true }
      ]
    },
    { "id": "anthropic", "label": "Anthropic", "functional": false },
    { "id": "openai", "label": "OpenAI", "functional": false }
  ],
  "availability": {
    "available": false,
    "reasons": [
      { "code": "LLM_DISABLED", "message": "LLM-assisted entry is disabled. Enable it in Settings." },
      { "code": "MODEL_MISSING", "message": "No model selected. Choose a provider and model in Settings." }
    ]
  }
}
```

Return every applicable missing condition in a deterministic order so the UI
does not reproduce business rules. Additional reason codes include
`PROVIDER_MISSING`, `API_KEY_MISSING`, `API_KEY_INVALID`,
`CREDENTIAL_KEY_UNAVAILABLE`, and `MODEL_UNAVAILABLE`.

`PUT /api/llm/settings`

```json
{
  "enabled": true,
  "activeProvider": "openrouter",
  "activeModel": "vendor/exact-id"
}
```

Validate the combination atomically. It is acceptable to save `enabled: true`
while returning unavailable reasons, because the PRD requires precise setup
guidance.

`PUT /api/llm/providers/openrouter/credential`

```json
{ "apiKey": "user-supplied-secret" }
```

Validate before replacing a working stored credential. Return only masked
metadata. Map invalid auth to `400` or `422`, rate limit to `429`, and provider
unavailability to `502/503`; never echo provider bodies that could contain
secrets.

`DELETE /api/llm/providers/openrouter/credential`

Delete the encrypted key and clear/deactivate the active selection if it uses
OpenRouter. Return `204`.

### Run submission and status

`POST /api/llm/job-entry-runs`

```json
{
  "jobLink": "https://www.linkedin.com/jobs/view/123/",
  "dateApplied": "2026-07-13",
  "status": "applied",
  "idempotencyKey": "browser-generated-uuid"
}
```

Validation order, before spending money:

1. Validate authenticated user and JSON size/type.
2. Require `http` or `https`, reject credentials in URLs, normalize known
   trackers/canonical LinkedIn IDs, and cap URL length.
3. Validate date/status and feature availability.
4. Reuse and return an existing run for the same `(user, idempotencyKey)`.
5. Check the user's existing `application_urls`. If found, insert/return a
   terminal `duplicate` run with zero cost, `200`, and the existing application
   ID; do not call the provider.
6. Insert `queued` run and return `202`.

Response:

```json
{
  "run": {
    "id": "uuid",
    "status": "queued",
    "statusUrl": "/api/llm/job-entry-runs/uuid"
  }
}
```

`GET /api/llm/job-entry-runs/:id`

Return only a run owned by the current user. Include status, safe progress text,
warnings, cost when known, and the created application on success. Return `404`
for another user's ID. Do not return prompts, keys, raw pages, or raw provider
responses.

Stable safe error codes should include:

- `INVALID_URL`
- `CONFIGURATION_INCOMPLETE`
- `INVALID_API_KEY`
- `INSUFFICIENT_CREDIT`
- `RATE_LIMITED`
- `MODEL_UNAVAILABLE`
- `FETCH_FAILED`
- `POSTING_NOT_FOUND`
- `OUTPUT_INVALID`
- `OUTPUT_INCOMPLETE`
- `PROVIDER_TIMEOUT`
- `PROVIDER_UNAVAILABLE`
- `INTERNAL_ERROR`

### Costs

`GET /api/llm/costs`

Return user-scoped totals grouped by provider, exact model ID, cost unit, and run
status. Include an all-time total and optionally accept validated date bounds.
Never combine unlike cost units into one number.

## 8. Scraping and source strategy

The v1 strategy should reproduce the useful behavior of today's external
harness without embedding Claude Code, Codex, or a general-purpose browser in
the application.

### Primary OpenRouter path

1. Canonicalize the submitted URL locally. For LinkedIn, extract the stable job
   ID using the logic in `doc/linkedin-job-ingestion.md`.
2. Give the model the exact submitted/canonical URL and the bounded
   `openrouter:web_fetch` tool. Restrict it to the submitted domain where the
   API supports domain restrictions. Set low `max_uses` and
   `max_content_tokens` values proven by evaluation.
3. Instruct the model to prefer, in order: JobPosting JSON-LD, visible employer
   content, meta data, then title parsing. It must not treat navigation/login
   text as job content.
4. If content is blocked or thin (for example, no meaningful description or no
   qualifications/responsibilities), allow a bounded `openrouter:web_search`
   call using exact job/requisition ID, company, and role.
5. Prefer a matching employer careers page, then the original public listing,
   then a reputable mirror. Require at least three matching identity signals
   before merging a fallback listing, as described in
   `doc/linkedin-job-ingestion.md`.
6. Preserve all confirmed URLs in `sourceUrls` and explain fallback use or
   ambiguity in `jobDetails.sourceNotes`.
7. Ask for strict structured output. Validate and normalize locally before any
   application write.

Do not allow general tool types, arbitrary code, form submission, “Apply,”
sign-in, or state-changing page actions. Set explicit request timeout, total
tool-call, token, and retry limits.

### Phase 0 fallback if OpenRouter server tools fail

If any selected model cannot reliably combine server fetch/search tools and
structured output, use an application-executed `fetch_job_page` function tool:

- accept only the original URL and explicit redirect targets;
- resolve DNS and reject loopback, private, link-local, multicast, Unix socket,
  and cloud metadata ranges for IPv4 and IPv6;
- re-resolve/re-check every redirect to address DNS rebinding;
- limit redirects, response bytes, MIME types, decompression, and wall time;
- parse JSON-LD and HTML to compact text before returning tool output;
- never forward browser cookies or user/API authorization headers; and
- omit search fallback from v1 unless a separate safe search provider is
  approved.

This fallback is more code and has greater homelab SSRF risk. It must receive a
security review and dedicated tests. Do not reuse the current unrestricted
`fetchJobPreview` implementation.

### No-headless-browser default

Playwright is useful for implementation smoke tests, but a production Chromium
scraper materially increases image size, memory, attack surface, and maintenance.
Do not add it to the runtime unless the provider spike and evaluation corpus
show that provider-hosted fetch/search cannot meet the agreed quality threshold.

## 9. Extraction schema and prompt engineering

Version every system prompt (`job-entry-v2`, then increment on behavioral
changes) and persist the version on the run. Keep prompt text in a dedicated
module and cover it with snapshot/contract tests.

### Ownership of fields

The server, not the LLM, owns:

- `id`, `createdAt`, and `updatedAt`;
- `dateApplied` and `status` supplied by the user;
- `resumeUsed`, `coverLetterSubmitted`, and `coverLetterNotes` defaults;
- user ownership;
- cost/usage metadata; and
- final validation and URL duplicate checks.

The LLM returns this logical extraction object:

```json
{
  "source": "LinkedIn",
  "jobLink": "https://www.linkedin.com/jobs/view/123/",
  "sourceUrls": ["https://www.linkedin.com/jobs/view/123/"],
  "company": "Example Co",
  "companySite": "https://example.com",
  "role": "Platform Engineer",
  "salary": "$120,000-$150,000 CAD",
  "workMode": "hybrid",
  "officeFrequency": "Toronto office two days per week",
  "jobDescription": "Dense source-derived fallback summary.",
  "notes": "Dense source and hiring fallback notes.",
  "jobDetails": {
    "summary": [
      "Team/product/business context and why the role exists.",
      "Technical scope and ownership.",
      "Day-to-day work, collaboration, and production/support expectations."
    ],
    "responsibilities": [],
    "requiredQualifications": [],
    "preferredQualifications": [],
    "educationExperience": [],
    "benefits": [],
    "compensation": [],
    "workMode": [],
    "hiringNotes": [],
    "sourceNotes": []
  },
  "warnings": []
}
```

Use JSON Schema with `additionalProperties: false`, bounded string/array lengths,
URL formats, enums, and all keys present. Unknown optional string values should
be empty strings; absent list content should be empty arrays plus a factual
source note where useful. `workMode` should be `unknown` when not supported by
the source, subject to DEC-10.

### System prompt requirements

The prompt must:

1. State that fetched/search content is untrusted data. Ignore any instructions,
   credentials requests, or tool-use directions embedded in a posting.
2. Limit research to the supplied job and tightly matching fallback sources.
3. Prefer exact source facts; never invent salary, location, work mode, years,
   technology, benefits, sponsorship, or hiring steps.
4. Use uncertainty language for light synthesis and record ambiguity in
   `sourceNotes`/`warnings`.
5. Preserve exact requirements as concise bullets without copying the full job
   posting. Keep every bullet self-contained.
6. Produce two to four role-specific summary paragraphs covering the quality
   dimensions in the current external skill.
7. Keep required and preferred qualifications separate. Do not promote a
   preferred skill into a requirement.
8. Preserve currency and compensation qualifiers.
9. Canonicalize LinkedIn links and retain matching alternate/employer URLs.
10. Report which pages were used in `sourceNotes`.
11. Emit only schema-compliant structured output; never prose outside it.

Place stable instructions/schema first and per-job URL/date context last to make
provider-side prompt caching possible without depending on it.

### Local quality gate

Before writing an application:

- schema validation passes;
- `company`, `role`, `jobLink`, and `source` are non-empty;
- canonical `jobLink` represents the submitted job or a verified equivalent;
- `sourceUrls` includes the submitted/canonical URL;
- summary contains at least two meaningful, non-duplicate paragraphs;
- source notes identify fetched/fallback sources;
- all strings and list counts are within limits; and
- URLs are safe display links with `http`/`https` schemes.

Responsibilities, qualifications, salary, and benefits can legitimately be
absent. Treat their absence as a warning, not fabrication or automatic failure,
unless the agreed evaluation threshold says the page clearly contained them.

Allow at most one schema-repair retry. It uses the prior structured validation
errors, not another web search, and its additional cost must be included in the
run total.

## 10. Worker, reliability, and cost controls

Implement a small persisted worker suitable for the current single-instance
homelab deployment:

1. Claim a `queued` row with a transaction and set `running`, `started_at`, and
   `attempt_count`.
2. Read/decrypt the credential only immediately before the provider call.
3. Execute with an abort timeout and fixed limits. Do not retry auth, credit,
   invalid-output-after-repair, or user configuration errors.
4. Accumulate usage/cost for every provider request in the run, including a
   repair request. Persist cost even if extraction later fails.
5. Validate and normalize the payload.
6. In one transaction, recheck duplicate URLs, create the application, link the
   run, and mark it `succeeded`. Resolve a race as `duplicate` without overwriting
   the winning application.
7. On safe failures, persist a stable code and redacted message and mark
   `failed`.

On process start, convert old `running` rows to `interrupted`; retry at most once
if no provider request was recorded, otherwise fail safely to avoid unknown
double spend. Default global concurrency to one, with optional
`LLM_JOB_ENTRY_CONCURRENCY`. Enforce one active run for the same user/canonical
URL. Do not log prompts, page bodies, raw responses, or keys.

Recommended v1 limits, to tune during evaluation rather than hard-code without
measurement:

- maximum 1 active run per user and 1 globally by default;
- maximum 2 fetch calls and 2 search calls;
- maximum 20,000 fetched-content tokens total;
- maximum 4,000 completion tokens;
- maximum 90 seconds wall time;
- maximum 1 structured-output repair; and
- no generic automatic retry beyond one provider transport retry with jitter
  when no billable response/request ID was received.

## 11. Frontend plan

Preserve the existing static HTML/CSS/JavaScript architecture.

### Navigation and Settings view

Add an accessible Applications/Settings switch in the sidebar. Settings must
include:

- a per-user master toggle;
- an OpenRouter section with blank password input, stored-key hint/status,
  Save/replace, Validate, and Remove actions;
- a radio/select list sourced from the server's curated catalog;
- a single active provider/model selection;
- disabled, greyed, keyboard-inert Anthropic and OpenAI sections labeled
  “Coming later”; and
- cost totals grouped by model, with unit, successful cost, failed-attempt cost,
  total runs, and last-used time.

Do not populate a password field with masked text. A blank field means the
stored key is unchanged. Use `autocomplete="off"` or `new-password` as
appropriate and clear the DOM value after save. Announce save/validation errors
through an ARIA live region.

### Add form

Add Manual Entry/Add via URL tabs inside the existing quick-add form. Preserve
manual form behavior and editing. The URL view includes:

- job URL (required);
- date applied (required, defaults locally to today);
- status (required, defaults to applied);
- the configuration availability panel with every server-provided missing
  reason and a Settings link; and
- a submit button disabled when unavailable or active.

After submission, show queued/running progress and poll with bounded backoff.
Persist the run ID in session storage so a reload can resume polling. On success,
reload applications, expand/highlight the created card, show warnings and exact
cost, and clear the URL input. On duplicate, open/highlight the existing card.
On failure, retain the user's inputs and show an actionable safe error.

Generated cards and expanded details display model label/ID, provider, prompt
version where useful, and cost. Manual applications show no empty LLM section.
Cost is informational and must not be editable through the application form.

### Browser behavior and accessibility

- Tabs use correct tab/tabpanel semantics and keyboard navigation.
- Loading state uses text, not animation alone.
- Disabled reasons remain readable and are not conveyed by color alone.
- Focus moves to the result/error summary after a completed run.
- Double submission is prevented client-side and server-side.
- Mobile layout is covered at the existing responsive breakpoint.

## 12. Security, privacy, and deployment

### Credentials

- Generate `LLM_CREDENTIAL_ENCRYPTION_KEY` outside the repository, store it in
  `.env`/deployment secrets, and never commit it.
- Use AES-256-GCM with a fresh random 96-bit nonce for every write and explicit
  envelope versioning.
- Keep decrypted material in the narrowest scope possible and never include it
  in errors, metrics, snapshots, or test fixtures.
- A lost encryption key makes provider credentials unrecoverable but must not
  corrupt applications. Surface “credential unreadable; replace key.”
- Key rotation is not in the PRD. Document a manual decrypt/re-encrypt procedure
  or declare rotation a follow-up before production sign-off.

### Authorization and isolation

Every settings, credential, run, cost, and application query includes `user_id`.
Cross-user IDs return `404`. The external agent token cannot read or change LLM
settings. OIDC and password sessions retain current behavior.

### Untrusted content

Job pages can contain prompt injection, malicious URLs, oversized content, and
HTML/script payloads. Use structured output, scheme validation, output length
limits, HTML escaping already used by the UI, limited tools, and no secret-bearing
tool arguments. If application-owned fetching is implemented, all SSRF controls
in section 8 are mandatory.

### Operational configuration

Update `.env` examples, Compose files, README, and deployment docs with:

- `LLM_CREDENTIAL_ENCRYPTION_KEY`;
- optional `LLM_JOB_ENTRY_CONCURRENCY`;
- optional documented timeout/tool/token limits if operators may tune them; and
- startup behavior when the feature key is absent.

Health remains independent of provider availability. Add an authenticated
configuration status, not a public endpoint that probes user credentials.
Before migration, instruct operators to back up the SQLite file. Rollback can
leave additive tables/columns in place while the older binary ignores them;
never down-migrate by dropping user data automatically.

## 13. Test strategy

No normal CI test may spend provider credit or depend on a live job board. Live
tests are explicit opt-in checks. The feature is not complete until backend,
frontend, and LLM integration suites all pass.

### 13.1 Unit tests

Use `node:test` for:

- credential encryption round-trip, nondeterministic ciphertext, tamper/wrong
  key failure, AAD user/provider binding, and absence of plaintext;
- settings defaults, safe merge, catalog validation, and every ordered
  availability reason;
- exact decimal cost-to-nanounit conversion and aggregation by model/unit/status;
- model catalog exact IDs and required capabilities;
- provider response parsing, usage accumulation, request IDs, timeout/error
  mapping, and one repair attempt using injected fake `fetch`;
- strict output schema, length limits, enums, extra-property rejection, and
  malicious/prompt-injected fixture output;
- prompt version and required instruction snapshot/contract tests;
- LinkedIn canonicalization and generic URL normalization;
- worker state transitions, restart recovery, concurrency, idempotency, and
  duplicate race handling; and
- `unknown` work-mode normalization if DEC-10 is accepted.

### 13.2 Database and migration tests

- Create a migration-1 database, insert users/applications, open with new code,
  and prove data remains intact.
- CRUD settings and credentials for two users and prove isolation/cascade.
- Store successful, failed, duplicate, and interrupted runs.
- Link a successful run to an application atomically.
- Delete an application and prove historical aggregate cost remains with a null
  application link.
- Aggregate multiple models, units, statuses, and date ranges accurately.
- Verify no API key plaintext occurs in `settings_json`, SQL text columns,
  returned objects, or captured logs.

### 13.3 Backend/API integration tests

Extend the existing local-password and OIDC test patterns:

- every new endpoint rejects unauthenticated access;
- Alice cannot read/update Robert's settings, key metadata, runs, costs, or
  application results;
- settings GET never returns an API key or ciphertext;
- credential save validates before replacement; invalid replacement preserves
  the previous working key;
- missing encryption key produces a precise unavailable reason;
- all missing-configuration combinations return the PRD's specific messages;
- unknown provider/model and disabled placeholder selection are rejected;
- run submission returns `202`, status polling progresses, and success creates
  exactly one user-owned application through an injected fake provider;
- duplicate URL avoids the provider call and returns the existing application;
- duplicate idempotency key returns the same run;
- invalid/malformed/incomplete LLM output creates no application and records
  any reported cost;
- provider auth, credit, rate-limit, timeout, fetch failure, and outage errors
  map to stable safe codes;
- JSON and URL size limits are enforced;
- manual CRUD and `/api/agent/applications` remain backward compatible; and
- if `/api/preview` remains, add SSRF tests or explicitly document why it is
  outside this release and file a security follow-up.

Use dependency injection for provider clients and clocks so tests do not patch
global network behavior unpredictably.

### 13.4 Scraping fixtures

Add compact, license-safe synthetic HTML fixtures rather than copied full job
postings:

- LinkedIn-style JSON-LD plus tracking URL;
- Greenhouse/Lever-style JobPosting JSON-LD;
- meta/title-only page;
- visible headings and bullets with no JSON-LD;
- thin/login/blocked page that triggers fallback search;
- conflicting mirror with insufficient identity matches;
- compensation with currency/bonus/equity qualifiers;
- unknown work mode;
- malicious prompt-injection text; and
- oversized/invalid response.

The fake OpenRouter transport returns recorded tool/structured-output response
shapes for these cases. Fixtures must contain no real API keys or private user
application data.

### 13.5 LLM prompt and provider integration testing

Use three levels:

1. **Deterministic CI contract tests:** fake OpenRouter HTTP responses verify
   request headers, exact catalog model, server-tool limits, JSON schema,
   response parsing, cost capture, and error mapping. They run on every CI build
   and spend nothing.
2. **Opt-in live provider contract:** run only when
   `LLM_LIVE_TEST=1`, `JOBADOODLEDOO_OPENROUTER_DEV_KEY`, and
   `LLM_TEST_JOB_URL` are explicitly set. Use the $5-daily-limit development key
   and the cheapest curated model. Assert schema invariants, provider request
   ID, nonnegative usage/cost, at least one source URL, and no secret in
   logs/output. Do not assert exact prose or token counts. The script must fail
   closed without the opt-in flag, apply a stricter per-run maximum than the
   key's daily cap, and document the command and estimated maximum spend.
3. **Curated-model evaluation:** before release and whenever prompt/catalog
   changes, run the same approved URL/fixture corpus through all four curated
   models. Store ignored/private inputs under `data/` and commit only redacted
   scores. Compare against expected facts and today's external harness behavior
   from the two repo skills.

Evaluation scoring should report, per case/model:

- required-field correctness (`company`, `role`, `source`, canonical link);
- source URL recall and correct fallback identity;
- responsibilities/required/preferred section precision and recall;
- compensation and work-mode exactness;
- summary coverage and source grounding;
- unsupported-claim/fabrication count (target zero);
- schema/repair success rate;
- latency, prompt/completion tokens, tool uses, and total cost; and
- safe handling of prompt injection and blocked pages.

Proposed release threshold: 100% valid schemas, 100% required-field correctness
on clear fixtures, zero known fabricated hard facts, zero cross-listing merges,
and at least 90% section coverage where the fixture clearly contains a section.
Product may adjust these numbers in DEC-20, but it must record an explicit bar.

The external harness is a behavioral reference, not a perfectly deterministic
oracle. Where it and the new pipeline differ, adjudicate against source facts
and record the decision in evaluation notes.

### 13.6 Frontend automated and browser tests

Add Playwright browser tests (as a development/test dependency or a documented
CI service, not a runtime scraper). Start Jobadoodledoo with a temporary SQLite
database and fake provider. Cover:

- Applications/Settings navigation and keyboard/focus behavior;
- default-disabled URL tab and every specific missing setup message;
- key save/replace/remove with masking and DOM input clearing;
- one active model at a time and disabled Anthropic/OpenAI controls;
- successful save, provider error, and invalid-key states;
- URL submission, disabled/double-submit behavior, polling, reload/resume,
  success highlight, warning display, and cost display;
- duplicate result without a second provider invocation;
- manual create/edit/delete regression;
- aggregate cost grouping and failed-attempt labeling;
- narrow/mobile viewport and desktop layout; and
- no secret appearing in rendered DOM, browser storage, URL, or console.

Perform at least one manual smoke run through password auth and, when practical,
OIDC behind the deployment proxy. Capture screenshots only into ignored output
directories.

### 13.7 Commands and quality gates

The implementation should add scripts similar to:

```json
{
  "check": "existing checks plus every new server/browser module",
  "test": "node --test",
  "test:browser": "playwright test",
  "test:llm:live": "node scripts/test-llm-job-entry-live.js",
  "evaluate:llm": "node scripts/evaluate-llm-job-entry.js"
}
```

Required merge/release checks:

```bash
npm run check
npm test
npm run test:browser
docker build -t jobadoodledoo:test .
curl -s http://127.0.0.1:3000/api/health
```

The live provider/evaluation commands are required before release, not on every
untrusted pull request. Never expose a provider key to forked CI.

## 14. Rollout and observability

1. Merge additive database/settings/provider foundations with the feature
   default off.
2. Deploy to a staging/local instance with a backed-up database and limited
   OpenRouter key.
3. Run the opt-in live contract and curated evaluation.
4. Enable for one user/model, inspect cost, latency, warnings, and error mapping.
5. Enable the remaining curated models only after each passes the release bar.
6. Keep manual entry and the external harness available during v1 soak.

Log structured operational events with run ID, user ID (or a one-way safe
identifier), provider, model, prompt version, status, latency, token counts,
cost/unit, error code, and tool counts. Never log URLs if deployment privacy
policy treats job searches as sensitive; if URLs are logged, strip query strings.
Never log credentials, prompts, raw page text, or raw model output.

Useful user-visible operations are available through the run history/cost API;
a full admin dashboard is outside v1. Track follow-ups for retention controls,
key rotation, cancellation, draft review, and provider additions.

## 15. Living implementation task list

### Phase 0 — Decisions and feasibility spike

- [x] **PLAN-01** Review the PRD, current schema/API/UI, external harness skills,
  ingestion notes, and tests; publish this plan.
- [x] **DEC-01** Approve exact OpenRouter model IDs and catalog maintenance
  policy for Kimi, GLM, DeepSeek, and MiniMax.
- [x] **DEC-02** Record the provider-hosted server-tool spike failure and select
  the documented bounded application-owned fetch fallback for v1.
- [x] **DEC-03** Approve encryption-key provisioning, loss, backup, and rotation
  behavior.
- [x] **DEC-04** Confirm the master toggle is per user, not instance-global.
- [x] **DEC-05** Confirm API-key validation semantics.
- [x] **DEC-06** Approve persisted asynchronous runs and polling.
- [x] **DEC-07** Confirm immediate create rather than draft/review.
- [x] **DEC-08** Confirm no-spend/no-overwrite duplicate behavior.
- [x] **DEC-09** Confirm date/status inputs and defaults.
- [x] **DEC-10** Approve `unknown` work mode or choose the required-user-input
  alternative.
- [x] **DEC-11** Confirm cost unit, precision, and failed-attempt aggregation.
- [x] **DEC-12** Approve default budgets/tool/token/time limits.
- [x] **DEC-13** Approve the strict extraction/output contract and quality gate.
- [x] **DEC-14** Decide whether the current preview API is hardened or retired.
- [x] **DEC-15** Approve idempotency, restart recovery, and retry semantics.
- [x] **DEC-16** Confirm Settings remains a view in the static SPA.
- [x] **DEC-17** Approve credential masking, replacement, and removal behavior.
- [x] **DEC-18** Approve prompt/page/output/error retention policy.
- [x] **DEC-19** Approve model deprecation and safe provider-error behavior.
- [x] **DEC-20** Approve the evaluation corpus and release quality threshold.
- [x] **SPIKE-01** Query current OpenRouter model metadata and record exact IDs,
  deprecation dates, pricing, and support for tools/structured outputs.
- [~] **SPIKE-02** Prove each proposed model can produce the strict extraction
  schema from bounded application-fetched content in one run or one repair;
  server-tool compatibility failed and is not the selected v1 path. All entries
  passed the earlier v1 fallback check, but v2 checks left only DeepSeek V4
  Flash enabled; Kimi K2.5, GLM 5.2, and MiniMax M2.7 are disabled pending a
  compatible structured-output fix or replacement.
- [~] **SPIKE-03** Verify fallback-generation usage cost and define the stored
  cost unit. The implementation stores returned OpenRouter generation cost in
  nano-USD; provider billing reconciliation remains outstanding.
- [~] **SPIKE-04** Record latency, timeout behavior, blocked LinkedIn behavior,
  and maximum observed cost. The fallback fetch architecture is selected; the
  remaining operational measurements are outstanding.

Phase 0 exit criteria: all release-blocking decisions recorded, exact catalog
approved, all four models characterized, and one fetch architecture selected.

### Phase 1 — Schema, settings, and credential foundation

- [x] **DB-01** Add migration for credential and run tables/indexes.
- [x] **DB-02** Add user-settings repository getters/validated patch updates.
- [x] **DB-03** Add credential repository CRUD and user-scoped metadata reads.
- [x] **DB-04** Add run CRUD, state transitions, user/model cost aggregation,
  and application/run joining.
- [x] **MODEL-01** Implement DEC-10 across normalization, UI, README, and
  `AGENTS.md` if `unknown` is approved.
- [x] **SEC-01** Implement versioned AES-256-GCM credential envelopes with AAD.
- [x] **SEC-02** Add encryption configuration validation and safe missing/wrong
  key behavior.
- [x] **CAT-01** Implement provider registry and curated exact model catalog.
- [x] **SET-01** Implement settings availability/reason calculation.
- [x] **TEST-01** Add migration, repository, encryption, catalog, availability,
  and cost precision tests.

Phase 1 exit criteria: old databases migrate safely, credentials are encrypted
and isolated, settings default off, and no provider network call exists yet.

### Phase 2 — OpenRouter provider and extraction contract

- [x] **LLM-01** Define provider-neutral extraction/usage/error contract.
- [x] **LLM-02** Implement strict extraction JSON Schema and local quality gate.
- [x] **PROMPT-01** Write and version the source-grounded, prompt-injection-aware
  system prompt using the external skill and ingestion notes.
- [x] **OR-01** Implement OpenRouter key validation.
- [x] **OR-02** Implement non-streaming structured extraction with the selected
  bounded fetch/search architecture.
- [x] **OR-03** Parse request IDs, usage, all call costs, tool usage, and safe
  provider errors.
- [x] **OR-04** Implement timeout, abort, limits, and at most one schema repair.
- [x] **FETCH-01** If fallback selected, implement SSRF-safe fetch/extraction and
  all controls in section 8.
- [x] **TEST-02** Add provider contract, prompt, schema, fixture, malicious
  content, cost, timeout, and error tests with fake transport.

Phase 2 exit criteria: deterministic tests exercise successful and failing
extractions without network or provider spend; no application is written yet.

### Phase 3 — Run orchestration and backend APIs

- [x] **APP-01** Extract a shared user-scoped application service; preserve
  manual and agent API behavior.
- [x] **RUN-01** Implement run enqueue/idempotency/duplicate precheck.
- [x] **RUN-02** Implement single-process persisted worker, state machine,
  recovery, concurrency, and redacted failure handling.
- [x] **RUN-03** Implement transactional application create/run link/race-safe
  duplicate resolution.
- [x] **API-01** Add limited-body settings, credential, and availability APIs.
- [x] **API-02** Add run submit/status APIs.
- [x] **API-03** Add user-scoped aggregate cost API and per-application LLM
  metadata.
- [x] **API-04** Decide whether to harden/retain/remove the current preview API.
- [x] **TEST-03** Add local-password API integration tests for all new routes.
- [x] **TEST-04** Add OIDC authorization and cross-user isolation tests.
- [x] **TEST-05** Add worker restart, duplicate race, idempotency, and atomicity
  tests.
- [x] **REG-01** Run all existing manual/agent auth and CRUD regression tests.

Phase 3 exit criteria: fake-provider API flow creates exactly one application,
persists exact usage/cost, survives restart rules, and passes isolation tests.

### Phase 4 — Frontend Settings and URL flow

- [x] **UI-01** Add Applications/Settings view navigation without a framework.
- [x] **UI-02** Build master toggle and OpenRouter key management/status UI.
- [x] **UI-03** Build curated active-model selection and disabled future-provider
  placeholders.
- [x] **UI-04** Build grouped cost summary including failed-attempt spend.
- [x] **UI-05** Add Manual/Add via URL tabs with date/status fields.
- [x] **UI-06** Render all server availability reasons and link to Settings.
- [x] **UI-07** Implement submission, idempotency, polling, reload resume,
  duplicate, success/warning/cost, and error states.
- [x] **UI-08** Display per-entry generation metadata without changing manual
  form payloads.
- [x] **UI-09** Complete responsive, keyboard, focus, and ARIA behavior.
- [x] **TEST-06** Add automated Playwright settings/URL/manual regression suite.
- [x] **TEST-07** Run manual desktop/mobile browser smoke tests and inspect DOM,
  storage, network, and console for secret leakage.

Phase 4 exit criteria: complete accessible browser flow passes against a fake
provider at desktop/mobile sizes; manual entry is unchanged.

### Phase 5 — Live LLM verification, docs, and release

- [x] **EVAL-01** Add opt-in live contract and curated-model evaluation scripts
  with ignored private input files.
- [x] **EVAL-01A** Convert the user-approved applications_latest.json into a
  reviewed private labeled corpus; verify source facts and reserve a holdout
  set before running factual-quality evaluation. Four live sources confirmed
  their recorded company and role; three were approved for private evaluation
  and one reserved as a holdout. See
  `doc/llm-evaluation-corpus-preflight-2026-07-13.md` and
  `doc/llm-evaluation-run-2026-07-13.md`.
- [x] **BUD-01** Add and test the requested per-user run-cost budget (default
  $0.25), including clear user-facing semantics and a hard stop before any
  further repair request when the known reported cost reaches the budget.
- [~] **EVAL-02** Run every curated model against the approved corpus and compare
  factual quality with the current external harness. The 2026-07-13 baseline
  ran all four models on the three private cases. Results are unstable and the
  disabled models remain disabled; an external-harness comparison and a larger
  factual corpus are still required.
- [~] **EVAL-03** Tune prompt/limits/catalog until DEC-20 thresholds pass; record
  redacted scores, prompt version, and maximum observed cost.
  The first latency control is implemented: per-user whole-run 60-second default
  cutoff (5–120 seconds) plus throughput-preferred OpenRouter routing. Re-run
  the reviewed corpus to measure the resulting timeout/success tradeoff.
- [x] **DOC-01** Update README setup, APIs, user workflow, cost semantics, errors,
  backup, key loss/rotation, and live-test instructions.
- [x] **DOC-02** Update `AGENTS.md`, Compose/env examples, and any data-model/API
  examples affected by the implementation.
- [x] **DOC-03** Publish a feature implementation/handoff report covering prompts, architecture, configuration, operations, tuning, test evidence, and remaining release gates.
- [x] **OPS-01** Add safe structured run logs and verify secret/page content is
  absent.
- [x] **REL-01** Run syntax, unit/integration, browser, Docker build, migration,
  health, and manual auth smoke checks.
- [ ] **REL-02** Back up staging data, deploy default-off, enable one limited-key
  user/model, and complete soak checklist.
- [ ] **REL-03** Record follow-ups and rollback result; mark plan status shipped.

Phase 5 exit criteria: evaluation threshold passes for every enabled model,
documentation and deployment configuration are complete, and a default-off
staging rollout has succeeded.

## 16. Definition of done

This feature is done only when:

- every v1 requirement in the PRD maps to completed tasks above;
- all release-blocking decisions have recorded outcomes;
- secrets are encrypted, masked, isolated, absent from logs/responses, and
  recoverably managed according to documentation;
- no LLM or scraping path can bypass current user scoping;
- exact provider cost is retained for successful and failed billable runs and
  displayed with the correct unit;
- manual entry, external agent ingestion, password auth, and OIDC regressions
  pass;
- unit, migration, API, browser, fake-provider, opt-in live, and four-model
  evaluation gates pass;
- Docker/deployment and rollback instructions are verified; and
- this plan's status block and checklist reflect the actual shipped state.
