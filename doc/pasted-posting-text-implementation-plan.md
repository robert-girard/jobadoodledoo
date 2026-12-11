# Pasted posting text: implementation plan

Status: implemented on `feature/pasted-posting-text-entry`; pending final verification
Branch: `feature/pasted-posting-text-entry`  
Purpose: allow a user to create an LLM-assisted entry from visible job-posting
text they paste themselves when the URL cannot be fetched reliably (for example,
JavaScript-rendered, Cloudflare-blocked, login-gated, or bot-protected boards).

## Product boundary

This is a user-mediated fallback, not a scraper and not an access-control
bypass. The app will not automate a browser, forward cookies, evade Cloudflare,
or retrieve content that the server cannot access. The user supplies text they
can already see, together with the public source URL.

## User flow

1. In Quick add, the user selects **Paste posting text** next to Manual entry
   and Add via URL.
2. They provide the source URL, pasted visible posting text, date applied, and
   status.
3. The browser submits an asynchronous run and receives the existing queued-run
   status/polling experience.
4. The worker uses the pasted text instead of server retrieval, submits the
   normal strict structured extraction, validates it locally, and creates an
   application only on success.
5. The created entry identifies the submitted URL and states that its source
   content was user-provided. Users can edit the normal application afterward.

## Security and retention

Pasted text is untrusted input. It must receive the same prompt-injection
instructions and output validation as fetched content.

- Require a public HTTP(S) source URL and visible pasted text.
- Limit text to 80,000 characters after normalization; reject oversized JSON
  bodies before parsing.
- Encrypt the raw text at rest using the existing server-managed AES-256-GCM
  encryption key, bound to the local user and run ID.
- Store it only while a queued or running run may need recovery.
- Delete the encrypted raw text immediately on terminal success, failure,
  duplicate, or cancellation. Never include it in API responses, normal logs,
  benchmark output, generated application fields, or documentation.
- Backups may contain the transient encrypted data only if taken while a run is
  active; document that operational limitation.

## Architecture

```text
Browser pasted text + URL
  -> authenticated POST /api/llm/job-entry-runs
  -> persisted run + encrypted temporary source payload
  -> SQLite worker
  -> decrypt temporary source payload (no web fetch)
  -> OpenRouter structured extraction
  -> strict schema + local quality validation
  -> application transaction + terminal run update + temporary payload deletion
```

The existing URL-fetch path remains unchanged. Each run records a safe source
mode (`fetched` or `user_pasted`) but never returns the pasted text. Optional
Langfuse traces for pasted runs retain safe run context, generation metadata,
outcome, usage, and cost, but omit generation input/output and reasoning, tool,
or citation payloads that could echo pasted content. Root input/output uses
allowlisted source mode and safe result status only. Project members can
inspect or delete traces; pasted source text is never exported.

## Data and API changes

### Database

Add an additive migration for a `llm_job_entry_run_sources` table keyed by run
ID and user ID. It holds only:

- encrypted source payload;
- source mode;
- timestamps needed for lifecycle cleanup.

Use a separate table so `llm_job_entry_runs` stays safe to return through the
existing status API. Foreign-key/cascade behavior and terminal cleanup must be
verified explicitly.

### Run submission

Extend the existing request with a discriminated source input:

```json
{ "jobLink": "https://example.com/job", "sourceMode": "user_pasted", "sourceText": "..." }
```

`sourceText` is required only for `user_pasted`; URL-only submission continues
to mean `fetched`. Reject source-text fields in URL-fetch mode to prevent
ambiguous behavior.

### Worker

- `fetched`: retain the current SSRF-safe public fetch.
- `user_pasted`: decrypt the temporary source text and skip retrieval entirely.
- Feed both modes into the same prompt/schema/provider/repair/cost path.
- Include safe provenance warnings/source notes, without copying the pasted
  body into run events or API responses.
- Clean up temporary source rows in a `finally` path after every terminal
  transition and during stale-run recovery.

## UI and error behavior

- Add an accessible tab/panel with URL, textarea, date, and status controls.
- Explain when to use it: “Use when the job board blocks retrieval or only
  renders the posting in your browser.”
- Keep the normal unavailable-configuration message from the URL flow.
- Render stable, actionable errors for missing text, oversized text,
  configuration gaps, timeouts, invalid model output, and cost limits.
- Avoid claiming that pasted text verifies the listing; label it accurately as
  user-provided source content.

## Configuration

No new secret or provider configuration is needed. The feature requires the
existing `LLM_CREDENTIAL_ENCRYPTION_KEY`; if it is absent, pasted text cannot be
safely persisted for asynchronous recovery and the feature remains unavailable.

Existing per-user limits still apply:

- maximum run cost: default USD 0.25;
- whole-run timeout: default 60 seconds, configurable 5–120;
- one structured-output repair maximum;
- source text maximum: 80,000 characters (new fixed v1 limit).

## Test plan

1. Database migration and user-scoped encrypted temporary-source lifecycle.
2. Request validation: mode/text combinations, character/body limits, and no
   source-text leakage in error/API/log payloads.
3. Worker success, failure, repair, timeout, duplicate, restart recovery, and
   terminal cleanup for user-pasted source mode.
4. Regression tests proving fetched URL mode remains unchanged.
5. Browser tests for tab selection, required-field feedback, successful queued
   run, configuration-unavailable feedback, and mobile layout.
6. Manual smoke: paste a Workopolis browser-visible listing and confirm the
   source URL/provenance and no raw text is retained after completion.

## Evaluation impact

Do not tune prompts until this path lands. Extend the private evaluation corpus
with a `sourceMode` label and report fetched versus user-pasted results
separately. Keep the current holdout untouched. Tune against a fixed expanded
evaluation split only after there are 15–30 independently source-reviewed
cases across both modes.

## Implementation checklist

- [x] Define migration and temporary-source repository methods.
- [x] Encrypt/decrypt temporary payloads and enforce cleanup lifecycle.
- [x] Extend authenticated submission API and safe public run representation.
- [x] Branch worker behavior by source mode while reusing the extraction path.
- [x] Add pasted-text UI and actionable feedback.
- [x] Add unit, API, worker, and Playwright coverage.
- [x] Update README, AGENTS.md, and LLM handoff.
- [x] Run syntax, full tests, browser tests, and a local-staging smoke. The
  staging smoke reached the encrypted pasted-source worker and did not return
  raw source text; provider-output repair behavior is covered by automated
  tests. Keep collecting real posting samples before treating it as release
  evidence.
