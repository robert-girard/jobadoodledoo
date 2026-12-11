# Jobadoodledoo

A small private job application tracker for a homelab. It runs as a Dockerized
Node app, stores data in SQLite, and supports OIDC login through Keycloak.

## Features

- OIDC login/logout with Keycloak using authorization code + PKCE.
- Server-side JWT verification for protected API routes.
- Per-user application storage; users only see their own applications.
- Add and edit job applications quickly.
- Track date applied, source, listing link, company, company site, role,
  compensation, work mode, office frequency, job description, resume used, cover
  letter, status, and notes.
- Store alternate source URLs for mirrored listings and agent deduping.
- Search, filter, and sort applications in the browser.
- SQLite persistence with a JSON migration command.
- Temporary single-owner agent bridge, with a planned admin-managed API token
  path for automation.
- Optional LLM-assisted URL entry through a user-owned OpenRouter or OpenAI API key.

## Environment files

Keep development and production configuration separate:

- `.env.development` is used by `npm run dev`.
- `.env.local-staging` is used by `npm run start:local-staging` for password-only
  staging on the same computer as the browser.
- `.env.production` is used by `npm run start:production` and
  `npm run docker:production`.
- Docker Compose without an explicit `--env-file` continues to use `.env` for
  backward compatibility.

Copy the corresponding committed template first. Real environment files are
ignored by Git and must never be committed:

```bash
cp .env.development.example .env.development
cp .env.local-staging.example .env.local-staging
cp .env.production.example .env.production
```

The development Keycloak client uses the loopback callback and must match the
Keycloak client exactly. The production file must use the public HTTPS URL.

For K3s, configure and install the application with the
[Helm deployment guide](deploy/k8s/dev/README.md). Keep the private values file
outside the repository; optional application credentials remain in a Kubernetes
Secret.

## Run Locally

Password fallback, useful before Keycloak is available:

```bash
APP_PASSWORD="change-me" \
SESSION_SECRET="$(openssl rand -hex 32)" \
DATABASE_FILE="./data/jobadoodledoo.sqlite" \
LLM_CREDENTIAL_ENCRYPTION_KEY="$(openssl rand -base64 32)" \
npm start
```

Password-only local staging, with a separate database and no Keycloak, HTTPS,
proxy, or SSH tunnel, is intended for running the app on the same computer as
the browser:

```bash
cp .env.local-staging.example .env.local-staging
# Edit APP_PASSWORD. Replace SESSION_SECRET with: openssl rand -hex 32
# Replace LLM_CREDENTIAL_ENCRYPTION_KEY with: openssl rand -base64 32
npm run start:local-staging
```

Then open <http://localhost:3000>. Do not use the template placeholders as real
credentials, and do not copy this file to a remote host expecting your browser's
`localhost` to reach it. This local command uses Node watch mode and restarts
the server when server-side files change; refresh the browser to load changes
to files under `public/`.

OIDC development mode:

```bash
cp .env.development.example .env.development
# Edit .env.development with local-only values.
npm run dev
```

This command also uses Node watch mode. Refresh the browser after frontend
changes under `public/`.

Open <http://localhost:3000>.

## Docker Compose

Create `.env.production`:

```bash
cp .env.production.example .env.production
# Edit .env.production; do not commit it.
```

It must include values such as:

```bash
OIDC_ISSUER=https://auth.example.com/realms/jobadoodledoo
OIDC_CLIENT_ID=jobadoodledoo
OIDC_AUDIENCE=jobadoodledoo
OIDC_REDIRECT_URI=https://jobs.example.com/
OIDC_POST_LOGOUT_REDIRECT_URI=https://jobs.example.com/
AGENT_TOKEN=optional-temporary-agent-token
AGENT_OWNER_USERNAME=robert
LLM_CREDENTIAL_ENCRYPTION_KEY=$(openssl rand -base64 32)
```

Start the production-style Compose deployment:

```bash
npm run docker:production
```

The single Compose file is `deploy/docker/compose.yml`; it builds from the repository
root using `deploy/docker/Dockerfile`. By default it listens on host port `3000` and
stores data in `./data` on the host. Set `JOBADOODLEDOO_PORT` to change the
published and container port, and `JOBADOODLEDOO_DATA_MOUNT` to change the
volume mount (for example, `/srv/jobadoodledoo:/data`). Persisted data lives in
`/data/jobadoodledoo.sqlite` inside the container. Set
`JOBADOODLEDOO_IMAGE` to select a different image; the default is the published
GHCR `latest` image, while `npm run docker:production` builds it locally.

For Portainer, set `JOBADOODLEDOO_IMAGE` to the desired published GHCR tag and
set `JOBADOODLEDOO_DATA_MOUNT` to a named volume such as
`jobadoodledoo-data:/data`. Pull that image before deploying the stack, and
disable stack builds so Portainer uses the pulled image.

## LLM-assisted job entry

Set `LLM_CREDENTIAL_ENCRYPTION_KEY` to a canonical base64-encoded 32-byte
secret before enabling LLM support. Generate and retain it outside this
repository:

```bash
openssl rand -base64 32
```

`LLM_JOB_ENTRY_CONCURRENCY` is optional and defaults to `1`; values above `8`
are capped to keep the single-instance SQLite worker bounded.

After signing in, open **Settings**, choose OpenRouter or OpenAI, save and
validate that provider's API key, choose a curated model and thinking level,
and enable LLM-assisted entry. **Add via URL** queues a
job-entry run from the server-retrieved public page. **Paste posting text** is
the user-mediated fallback for pages blocked from server retrieval or rendered
only in the browser: provide the public URL and text you can already see. It
does not bypass job-board controls, automate a browser, or forward cookies.
Both paths create an application only after the structured result passes local
validation.

Pasted text is untrusted and limited to 80,000 normalized characters. Its raw
contents are AES-256-GCM encrypted with the existing encryption key while a
run is queued or processing, are bound to that user and run, are never returned
by APIs or normal logs, and are deleted when the run completes or is
interrupted. Optional Langfuse traces retain safe run context, generation
metadata, outcome, usage, and cost for pasted runs, but omit generation input
and output plus reasoning, tool, and citation payloads that could repeat pasted
content. Trace input/output contains only the source mode and other allowlisted
run context and a safe result status. Anyone with access to the configured
developer observability project can inspect or delete traces.
A backup made while a run is active can therefore contain only its
temporary encrypted payload. Created applications include safe provenance that
the source was user-provided; verify their facts against the submitted URL.

The provider key is encrypted with AES-256-GCM and is never returned to the
browser. Losing the encryption key makes saved provider keys and active pasted
source payloads unreadable; users must replace the key and any affected run
will fail safely. Back up the database and encryption key through separate
secure mechanisms.

Costs are stored as exact USD nano-units. OpenRouter amounts remain the
provider-reported cost. Costs for OpenAI GPT-6 Luna, GPT-5.6 Luna, and GPT-5.6
Terra are estimated from returned input, cached-input, cache-write, and output token usage using the
versioned Standard pricing table; the UI and API mark them as estimates and
retain the pricing version. Reasoning tokens are included in output tokens.
Requests above 272,000 input tokens use the documented long-context multipliers.
The Settings view keeps reported and estimated totals separate by provider,
model, status, estimate kind, and pricing version, including failed billable
attempts. Each user has a maximum accepted per-run cost, defaulting to $0.25.
It prevents a validation repair after known reported or estimated cost reaches
the budget and rejects a completed run above the budget. This is an app-side
safeguard rather than a hard provider-side cap; an OpenRouter API-key credit
limit remains the hard provider-spend backstop when using OpenRouter.
Each user can also set a whole-run time limit, defaulting to 60 seconds. It
covers credential validation, source retrieval, extraction, and any repair; a
timed-out run creates no application.

Authenticated LLM endpoints are:

- `GET` / `PUT` `/api/llm/settings`
- `PUT` / `DELETE` `/api/llm/providers/:provider/credential` (`openrouter` or `openai`)
- `POST` `/api/llm/job-entry-runs`, `GET` `/api/llm/job-entry-runs/:id`
- `GET` `/api/llm/costs`
- `GET` `/api/llm/metrics` (grouped by source mode, provider, model, reasoning level, and outcome)

Credential validation failures return a user-facing `error` and an app-owned
`code`. Settings shows the message next to the API key controls. Job entry
runs use the same provider codes in `errorCode` when a provider call fails.

| Cause | App codes |
| --- | --- |
| Setup | `API_KEY_REQUIRED`, `CREDENTIAL_KEY_UNAVAILABLE` |
| Access | `INVALID_API_KEY`, `INSUFFICIENT_PERMISSIONS`, `MODEL_UNAVAILABLE` |
| Billing and limits | `INSUFFICIENT_CREDIT`, `QUOTA_EXCEEDED`, `RATE_LIMITED` |
| Service or connection failure | `PROVIDER_TIMEOUT`, `PROVIDER_UNAVAILABLE` |
| Extraction | `FETCH_FAILED`, `OUTPUT_INVALID` |

Add shared codes in `lib/llm/provider-errors.js` and translate upstream
responses in each provider implementation. Write messages in the app so
credentials and raw provider responses stay private.

Job pages are retrieved by a bounded server-side fallback: only public HTTP(S)
addresses are allowed, redirects and response sizes are limited, private and
link-local networks are rejected, and compact untrusted page text is passed to
the model. Search fallback is not enabled in v1. Do not set the server
encryption key if you want the feature to remain unavailable by default.

### Opt-in provider verification

Normal tests never spend provider credit. To run one bounded live contract
check locally with the OpenRouter development key, set these variables:

```bash
LLM_LIVE_TEST=1 \
JOBADOODLEDOO_OPENROUTER_DEV_KEY="..." \
LLM_TEST_JOB_URL="https://public.example.com/job" \
npm run test:llm:live
```

For OpenAI, set `LLM_TEST_PROVIDER=openai` and use
`JOBADOODLEDOO_OPENAI_DEV_KEY` for the provider key. The command reports the
provider, model, request and source counts, and aggregate token and cost
metadata. Keys, prompts, posting text, and model responses stay out of the output.

To run on GitHub, add `JOBADOODLEDOO_OPENAI_DEV_KEY` for OpenAI and/or
`JOBADOODLEDOO_OPENROUTER_DEV_KEY` for OpenRouter in **Settings → Secrets and
variables → Actions**. The OpenAI secret needs an API Platform project key with
Responses API access and API billing. A ChatGPT subscription uses separate billing.
After the workflow lands on `main`, open **Actions → Live LLM contract check →
Run workflow**, keep the branch on `main`, and select the provider. Each run
sends one synthetic pasted posting with a 2,000-output-token cap and no
job-board request. CI reports this as a provider contract check.

For release evaluation, copy
[`doc/llm-evaluation-corpus.example.json`](doc/llm-evaluation-corpus.example.json)
to an ignored `data/` path, replace the example with approved public postings
and expected source facts, then run:

```bash
LLM_LIVE_TEST=1 \
JOBADOODLEDOO_OPENROUTER_DEV_KEY="..." \
LLM_EVALUATION_CORPUS="data/llm-evaluation-corpus.json" \
npm run evaluate:llm
```

For a diagnostic comparison that includes disabled curated models and persists
redacted timing/cost results plus a local HTML box-plot report, add
`LLM_EVALUATION_INCLUDE_DISABLED=1` and
`LLM_EVALUATION_OUTPUT=output/llm-benchmark.json`, then run:

```bash
LLM_BENCHMARK_INPUT=output/llm-benchmark.json \
LLM_BENCHMARK_REPORT=output/llm-benchmark-report.html \
npm run report:llm:benchmark
```

The evaluator reports only case IDs, release metrics, and aggregate
token/cost metadata; it never prints URLs, page text, API keys, or model
output. Without `LLM_EVALUATION_CORPUS`, it accepts `LLM_TEST_JOB_URL` for a
single contract-only case, not a factual-quality release evaluation.

To create a reviewable local corpus draft from the approved legacy application
export, run `npm run build:llm:corpus`. It writes an ignored
`data/llm-evaluation-corpus.draft.json`; review every expected fact and reserve
a holdout split before using it for release evaluation.

To prepare only currently retrievable cases whose historical company and role
still appear in fetched source text, run `npm run prepare:llm:review`. It
writes `data/llm-evaluation-corpus.review.json` with conservative company/role
expectations only; it is still a review input, not an approved release corpus.

Completed LLM runs emit one JSON log event containing a hashed user identifier,
provider/model, status, timing, token counts, cost, and an error code when
applicable. Logs intentionally omit credentials, URLs, prompts, page text, and
raw model output.

## Keycloak Requirements

- Public OIDC client for the browser PKCE flow.
- Standard authorization code flow enabled.
- Valid redirect URI for the app URL.
- Valid post-logout redirect URI for the app URL.
- Web origin for the app URL.
- Access tokens include stable `iss`, `sub`, `email`, `preferred_username`, and
  `name` claims.
- Configure an audience value that matches `OIDC_AUDIENCE`.
- Optional admin role such as `jobadoodledoo:admin` for future in-app settings
  and API token management. Keycloak remains responsible for human identity and
  admin authorization; Jobadoodledoo will manage automation tokens itself.

## JSON Migration

Dry-run migration from the old JSON file:

```bash
npm run migrate:json -- \
  --json-file data/applications.json \
  --database-file data/jobadoodledoo.sqlite \
  --owner-username robert
```

Confirmed migration:

```bash
npm run migrate:json -- \
  --json-file data/applications.json \
  --database-file data/jobadoodledoo.sqlite \
  --owner-username robert \
  --confirm
```

Prefer `--owner-email` or `--owner-sub` once Robert's durable Keycloak identity
is known. The migration does not delete the JSON file. If the SQLite file already
exists, the script writes a timestamped `.bak` copy before importing.

## Agent API

Temporary bridge until admin-managed API tokens are implemented:

```bash
curl -X POST http://localhost:3000/api/agent/applications \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "dateApplied": "2026-06-07",
    "source": "LinkedIn",
    "jobLink": "https://example.com/job",
    "sourceUrls": [
      "https://example.com/job",
      "https://ats.example.com/jobs/123"
    ],
    "company": "Example Co",
    "role": "Platform Engineer",
    "salary": "$120k-$150k",
    "workMode": "hybrid",
    "officeFrequency": "2 days / week",
    "resumeUsed": "backend-resume.pdf",
    "coverLetterSubmitted": true
  }'
```

With the temporary bridge, records are assigned to `AGENT_OWNER_USERNAME`, which
defaults to `robert`.

The preferred final model is admin-managed Jobadoodledoo API tokens. An admin
authenticated through Keycloak will be able to create and revoke scoped tokens
from a settings page. Tokens will be stored hashed in SQLite, shown only once at
creation time, and resolved to exactly one local user for agent writes. Agent
upserts will use the same user-scoped storage path as browser requests.

Required application fields are `dateApplied`, `source`, `jobLink`, `company`,
and `role`. `sourceUrls` is optional. The agent endpoint upserts by any known
listing URL for the resolved user only.

Allowed `workMode` values are `remote`, `hybrid`, `onsite`, and `unknown`.
Use `unknown` when a listing does not state a work arrangement; do not guess.

## Development Checks

The Container workflow runs `npm run ci` and the headless Chromium suite on
pull requests targeting `main` and on pushes to `main`. Playwright starts
the app on the runner with a temporary SQLite database and a test password.
Both test jobs and the Helm chart check must pass before publishing.

```bash
npm run check
npm test
npm run test:browser
```
