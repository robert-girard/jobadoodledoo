# Langfuse Cloud implementation plan

**Status** — Phases 1–3 implemented and verified. Phase 4 remains open.

Use the task and exit-gate checklists to track implementation. Close a phase when its exit gates have passed. Record the command or scenario, result, and a link to the CI run or sanitized evidence in the [progress log](#progress-log).

## Scope and decisions

- Use Langfuse Cloud for developer observability. Jobadoodledoo sends traces directly from the server to the Cloud project. Deployment work covers Jobadoodledoo configuration and its Kubernetes Secret.
- Trace every LLM call in an enabled environment across all configured models and providers. One job-entry trace contains a generation for the initial extraction and each repair or retry that actually calls a model. The live smoke and evaluation scripts use the same instrumentation when enabled and carry a separate environment label.
- Capture the prompt and posting text actually sent to the model, the model output before local parsing, and the tool and reasoning details available from the provider. This applies to fetched and pasted postings, including real runs. Build trace payloads from explicit fields so provider keys, authorization headers, cookies, and session data stay out of telemetry.
- Langfuse Cloud is the intentional destination for developer copies of pasted text. Jobadoodledoo still encrypts its temporary copy and deletes it when the run ends, including after an interrupted run. Pasted text and full model transcripts stay out of the app API and ordinary logs.
- Jobadoodledoo owns user-facing run outcomes, usage, and cost history in SQLite. Langfuse holds the per-call developer trace. Tokens and costs can appear in both places. The app’s usage views and cost budgets operate independently of Langfuse.
- Export is optional and asynchronous. Langfuse downtime can leave gaps in developer traces. Job entry and user-facing usage work through an outage, and the initial implementation accepts gaps without a replay requirement.

## What you need to provide

Create or select a Langfuse Cloud development project. In **Project Settings → API Keys**, create a project key pair with **Ingestion** permission. Copy the secret when you create it. Supply both key values through the secret store for the selected environment, such as a local staging environment file, GitHub Actions secrets for a manually triggered check, or the existing `jobadoodledoo-secrets` Kubernetes Secret for a later cluster rollout. Share the base URL and, if helpful, the project name or dashboard link in the implementation thread. [Langfuse API key permissions](https://langfuse.com/docs/administration/rbac#api-keys)

| Setting | What to provide | Where it goes |
| --- | --- | --- |
| `LANGFUSE_BASE_URL` | The base URL for your project’s region, such as `https://us.cloud.langfuse.com` for US, `https://cloud.langfuse.com` for EU, or `https://jp.cloud.langfuse.com` for Japan | App environment or Helm-backed ConfigMap |
| `LANGFUSE_PUBLIC_KEY` | The project’s public ingestion key, beginning with `pk-lf-` | App server Secret |
| `LANGFUSE_SECRET_KEY` | The matching secret key, beginning with `sk-lf-` | App server Secret |
| `LANGFUSE_TRACING_ENVIRONMENT` | An environment label such as `local-staging`, `ci-smoke`, `k3s-dev`, or `evaluation` | App environment or Helm-backed ConfigMap |

Use the regional origin for `LANGFUSE_BASE_URL`. The tracing SDK adds the ingestion path. The optional project link helps you find the trace dashboard, and the key pair selects the project for ingestion. `LANGFUSE_ENABLED` is the planned Jobadoodledoo switch and defaults to off. The app continues using its existing OpenAI and OpenRouter credentials for model calls. Keep key values out of Git, Helm values, and chat. [Langfuse Cloud regions](https://langfuse.com/security/data-regions) · [JS exporter configuration](https://js.reference.langfuse.com/interfaces/_langfuse_otel.LangfuseSpanProcessorParams.html)

For the first Cloud smoke test, have one public listing and a sample pasted posting ready. If you later enable tracing in production, use a separate project and ingestion key pair to keep access and cleanup independent of development.

The Hobby plan currently includes 50,000 units per month, two users, and 30 days of data access. Traces and their observations count toward usage. The 30-day access window does not delete the trace. A developer with the appropriate project access can delete individual or grouped traces in Langfuse when needed. [Cloud pricing](https://langfuse.com/pricing) · [Access and retention](https://langfuse.com/faq/all/data-access-vs-data-retention) · [Trace deletion](https://langfuse.com/docs/administration/data-deletion)

## Trace coverage

| Observation | Capture |
| --- | --- |
| Job-entry run | Existing run ID for correlation, source mode, prompt version, outcome, and failure stage. Time the credential check, source acquisition, output validation, and application write with child spans. |
| Model generation | Provider, requested and returned model when available, reasoning effort, attempt type, provider request IDs, duration, full prompt and model output, token usage, and cost. Capture output even if it fails parsing or validation. |
| Reasoning | Counts where the API returns them. Record OpenAI reasoning summaries if requested and supported. Record readable OpenRouter reasoning fields when returned by the selected model and route. OpenAI’s private reasoning is unavailable through its API. |
| Tools | Record app-owned operations with their actual timings. For provider-hosted tools, record returned calls, results, citations, or counts according to what the response exposes. If the provider returns usage counts only, show them on the generation. |

[Langfuse Messages](https://langfuse.com/docs/observability/features/messages) · [OpenAI reasoning summaries](https://developers.openai.com/api/docs/guides/reasoning) · [OpenRouter reasoning fields](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens) · [OpenRouter server-tool usage](https://openrouter.ai/docs/guides/features/server-tools/overview)

## Branch and PR sequence

The exporter PR targets `ci/playwright-live-llm`, the branch for the CI prerequisite. The instrumentation PR targets `feat/langfuse-exporter`. The exporter PR extends test workflows to stacked pull requests. After each dependency merges, rebase the next branch onto `main`, retarget its PR, and verify GitHub shows only the intended changes and runs the standard checks.

| Review unit | Scope |
| --- | --- |
| [Langfuse PR 1](https://github.com/robert-girard/jobadoodledoo/pull/12) | Phase 1. Add the disabled-by-default exporter, configuration, and exporter lifecycle tests. |
| [Langfuse PR 2](https://github.com/robert-girard/jobadoodledoo/pull/13) | Phases 2 and 3 together. Include the instrumentation and the app-level regression tests that prove its payload, cost, and outage behavior in the same review. Base this on PR 1 or its merged commit. |
| Rollout | Phase 4 is environment verification and dashboard setup. Use a follow-up PR if rollout changes tracked configuration, documentation, or workflow files. |

Before Phase 1, record a baseline from the CI prerequisite with syntax checks, Node tests, Playwright, and Helm lint and render. Record representative mocked run outcomes, application writes, and exact cost totals so later phases can compare against them. Run the PR checks again for each implementation PR. The standard CI jobs use mocks for provider and telemetry tests. The manual live workflow checks the provider contract separately. [CI prerequisite PR #11](https://github.com/robert-girard/jobadoodledoo/pull/11)

## Phase 1 — Export configuration and lifecycle

- [x] Pin the OpenTelemetry JS API and trace SDK for the app’s Node.js runtime and CommonJS entry points. Verify native OTLP/HTTP v4 delivery to a local fake receiver before using Cloud credentials.
- [x] Add a server-side tracing interface with a no-op implementation when disabled or misconfigured. On configuration failure, emit a sanitized diagnostic and keep the server and worker available.
- [x] Add batched export with a bounded in-memory queue, a bounded serialized payload budget, and short exporter timeouts. Define behavior for full queues, oversized payloads, rejected exports, and prolonged outages. Surface dropped batches or spans in rate-limited diagnostics without including trace content.
- [x] Keep SDK initialization, enqueue errors, and export failures isolated from provider calls, application writes, and `/api/health`. Give the server and explicitly instrumented short-lived scripts a bounded shutdown flush.
- [x] Add optional Helm configuration for the enable switch, base URL, environment label, and key references. Use placeholders in environment examples and wire keys from the existing server Secret.

### Phase 1 exit gates

- [x] On the CI Node version, a valid test configuration exports to a fake OTLP receiver. With tracing disabled, the receiver sees zero requests. Missing keys or bad configuration leave `/api/health` healthy and a mocked extraction saves an application with its usual run and cost records.
- [x] Hold a fake exporter request open and assert that the application write and terminal run update finish before the request is released. Check queue saturation, a trace with a posting at the app’s supported input limit, and shutdown with export in flight. Verify the configured queue, byte, timeout, and shutdown bounds. Verify drop diagnostics contain no trace content or keys.
- [x] Helm lint and render pass with the default configuration and with the optional tracing settings and test Secret references enabled. [Exporter CI](https://github.com/robert-girard/jobadoodledoo/actions/runs/48360119935)

## Phase 2 — Instrument the job-entry run and provider calls

- [x] Create the root span when the worker claims a persisted run. Use the existing run ID to correlate trace data and structured logs. Close spans on success, failure, timeout, and duplicate outcomes. Runs that stop before extraction contribute zero generations.
- [x] Add a shared provider instrumentation boundary used by both adapters and the opt-in CLI paths. Capture prompt and response content where each adapter builds or receives it, before response parsing can discard malformed output. Trace credential validation as a separate span, including the Settings path if instrumented, using only operation, duration, and safe result fields.
- [x] Instrument the initial extraction, schema repair, and any separate provider invocation as individual generations. Keep per-call timing and usage before the worker combines results into a run total.
- [x] Map input, output, cached, and reasoning token counts where available without counting component tokens again in totals. Export OpenRouter’s reported cost and OpenAI’s estimate with the existing pricing version. Mark unavailable cost and distinguish any Langfuse-inferred amounts. Count dollars once per generation in developer metrics.
- [x] Verify representative response shapes for both providers. Add readable reasoning summaries and tool details where supported. Treat OpenAI summary requests as a provider behavior change and check model support and the effect on usage before enabling them.
- [x] Update [AGENTS.md](../AGENTS.md) and [README.md](../README.md) in the implementation change to document the deliberate Langfuse exception for pasted text, developer access, and local cleanup.

### Phase 2 exit gates

- [x] With equivalent provider fixtures, compare fetched and pasted runs for both providers against the baseline. The requests, repair decisions, saved application, terminal status, and exact SQLite token and cost totals match. Verify any intentional OpenAI reasoning-summary request separately before enabling it.
- [x] First-pass success produces one generation, repair produces two, and a duplicate that skips the provider produces zero. Malformed model output appears in its failed generation. Two concurrent jobs with distinct input markers keep their prompts, outputs, and costs on the correct traces.
- [x] Export inspection confirms the full agreed prompt and response capture, including pasted content. Sentinel credentials, headers, cookies, and session data stay outside telemetry. Pasted text stays out of stdout and app API responses and the local temporary row is removed on terminal outcomes and restart recovery.

## Phase 3 — Verify tracing, accounting, and outage behavior

- [x] With mocked providers and a fake OTLP receiver, verify fetched and pasted runs for OpenAI and OpenRouter. Exercise a successful first attempt, repair, terminal invalid JSON, provider timeout or error, and a duplicate that skips the model call.
- [x] Inspect outbound telemetry fixtures for complete prompt and output capture on received responses and correct parent-child relationships. Use sentinel values to verify credentials and session data stay out of telemetry and pasted text stays out of the app API and stdout.
- [x] Verify generation-level usage and cost against provider fixtures and the aggregated user-facing totals. Confirm failed attempts retain usage data when the provider supplies it.
- [x] Simulate a refused connection, a hanging exporter, rejected credentials or rate limits, and queue saturation. Verify the run finishes, an application is saved when extraction succeeds, SQLite accounting and pasted-source cleanup still work, and later traces arrive after service recovery.
- [x] Run `npm run ci`, `npm run test:browser`, and a local health/API smoke test. Ordinary tests use local fixtures and mocked services. Live provider checks use the manual GitHub workflow or the existing explicit CLI opt-in.

### Phase 3 exit gates

- [x] Automated fault cases cover connection refusal, a stalled receiver, invalid credentials, throttling, and saturated export buffering. Each case preserves the expected app outcome, including application creation, timeouts, repair budget enforcement, duplicate handling, accounting, and temporary-source cleanup. New traces reach the receiver after recovery. Gaps from the outage are accepted.
- [x] Reconcile each mock generation’s usage and cost with the expected run total, including reported OpenRouter costs, versioned OpenAI estimates, and failed attempts with billable usage. Verify that developer metrics count each generation’s cost once.
- [x] The PR passes CI and Playwright, and the local health/API smoke passes. [Instrumentation CI](https://github.com/robert-girard/jobadoodledoo/actions/runs/48361369383)

## Phase 4 — Roll out and establish developer dashboards

- [ ] Configure the development Cloud project in a disposable local app or a GitHub runner and verify app-to-Cloud connectivity. A later `jobadoodledoo-dev` deployment can use the verified Helm wiring.
- [ ] Run the live smoke cases with the test postings and inspect the resulting traces in Cloud. Confirm generation counts, displayed prompt and response content, tool and reasoning fields where available, cost provenance, and the matching job-entry result in the app. Record model and route coverage and any provider gaps.
- [ ] Add views for run outcomes by failure stage and source mode, latency by provider/model and reasoning effort, first-pass and repair rates by prompt version, and token use and cost per saved application. Check unit consumption after the first set of runs.
- [ ] Document how to disable export, rotate the ingestion key, and find or delete an individual Cloud trace by run ID. Verify the app can run with tracing disabled before any wider rollout.

### Phase 4 exit gates

- [ ] Inspect real Cloud traces for a fetched run and a pasted run, exercising both providers. Use a public listing or a controlled public fixture for the fetched run. Match each trace to its app run ID and record source mode, generation counts, prompt and response capture, and cost provenance. Document which reasoning and tool fields each tested model and route returned.
- [ ] Reconcile a repaired run in the developer dashboard as one run with two generations and cost equal to the sum of those generations. Verify the distinction between provider-reported and estimated costs and check consumption of Langfuse units.
- [ ] Disable export in the smoke environment, verify a new job saves and retains its usage data in the app, and re-enable export to verify a later trace arrives. Record sanitized results and the enable and disable commands in the progress log.

## Progress log

| Date | Phase | Status and evidence |
| --- | --- | --- |
| 2026-12-09 | Planning | Captured the hosted Cloud design, full prompt and response capture for fetched and pasted runs, independent user-facing accounting, and acceptance of trace gaps during an outage. |
| 2026-12-09 | Planning | Added exit gates for all four phases and opened the [CI prerequisite PR](https://github.com/robert-girard/jobadoodledoo/pull/11). Node tests, Playwright, and the Helm chart check passed in the [prerequisite CI run](https://github.com/robert-girard/jobadoodledoo/actions/runs/48353504192). The implementation gates remain open. |
| 2026-12-09 | Phase 1 | Opened the [exporter PR](https://github.com/robert-girard/jobadoodledoo/pull/12) on the CI prerequisite. A fake OTLP receiver verified span IDs, parent relationships, full Unicode content, queue limits, and outage recovery. A local HTTP smoke returned 200 from `/api/health` with tracing disabled and with tracing enabled but no keys. Node tests, Playwright, and both Helm configurations passed in [exporter CI](https://github.com/robert-girard/jobadoodledoo/actions/runs/48360119935). The app-level run comparisons continue in Phases 2 and 3. |
| 2026-12-09 | Phases 2–3 | Opened the [instrumentation PR](https://github.com/robert-girard/jobadoodledoo/pull/13) on the exporter PR. The fake OTLP receiver validated both source modes and providers, prompt and result capture, concurrent trace isolation, repair and failure costs, and outage behavior. Local Node 22 verification passed 96 Node tests and two runs of the seven browser scenarios. A local health smoke and mocked live and evaluation commands passed. Node tests, Playwright, and Helm validation also passed in [instrumentation CI](https://github.com/robert-girard/jobadoodledoo/actions/runs/48361369383). Cloud credentials and provider-backed smoke tests are tracked in Phase 4. |
