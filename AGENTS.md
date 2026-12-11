# Agent Notes

## Project

Jobadoodledoo is a private job application tracker intended for homelab hosting
behind NGINX Proxy Manager and/or Cloudflare Tunnel.

The current app is intentionally small:

- Node.js HTTP server with a small set of runtime dependencies.
- Static browser UI in `public/`.
- Local SQLite persistence in `data/jobadoodledoo.sqlite` by default.
- OIDC browser login through Keycloak when configured.
- Password-protected browser session as a local fallback when OIDC is not
  configured.
- User-scoped application data.
- Optional temporary bearer-token bridge and planned admin-managed API tokens
  for agent-created application records.
- Docker and Docker Compose support.

## Important Files

- `server.js`: HTTP server, auth, API routes, SQLite-backed application access,
  listing preview.
- `lib/`: auth, SQLite repository, and shared normalization helpers.
- `scripts/migrate-json-to-sqlite.js`: dry-run-by-default JSON migration tool.
- `public/index.html`: UI markup.
- `public/app.js`: browser state, form handling, API calls, filtering/sorting.
- `public/styles.css`: responsive UI styling.
- `data/jobadoodledoo.sqlite`: local private application data. `data/` is
  ignored by git and should not be committed.
- `data/applications.json`: legacy JSON data source for migration only.
- `.codex/skills/add-job-application/`: repo-local skill for adding or updating
  application records from job posting URLs.
- `deploy/docker/compose.yml` and `deploy/docker/Dockerfile`: Docker deployment entry point.
- `README.md`: user-facing run/deploy/API instructions.
- `doc/initial.md`: original product requirements.

## Run Commands

Development:

```bash
cp .env.development.example .env.development
# Fill in local-only values; never commit this file.
npm run dev
```

Password-only local staging (run on the same computer as the browser):

```bash
cp .env.local-staging.example .env.local-staging
# Replace APP_PASSWORD and SESSION_SECRET; use: openssl rand -hex 32
# Replace LLM_CREDENTIAL_ENCRYPTION_KEY; use: openssl rand -base64 32
npm run start:local-staging
```

Production-like local Docker:

```bash
cp .env.production.example .env.production
# Fill in production values; never commit this file.
npm run docker:production
```

Syntax checks:

```bash
npm run check
```

Docker build check:

```bash
docker build -f deploy/docker/Dockerfile -t jobadoodledoo:test .
```

Health check:

```bash
curl -s http://127.0.0.1:3000/api/health
```

## Required Environment

- `OIDC_ISSUER`: required for Keycloak/OIDC browser login.
- `OIDC_CLIENT_ID`: required for Keycloak/OIDC browser login.
- `OIDC_AUDIENCE`: required for API access-token audience checks; defaults to
  client id if unset.
- `OIDC_REDIRECT_URI`: browser login redirect URI.
- `OIDC_POST_LOGOUT_REDIRECT_URI`: browser logout redirect URI.
- `DATABASE_FILE`: optional, defaults to `./data/jobadoodledoo.sqlite` locally
  and `/data/jobadoodledoo.sqlite` in Docker.
- `APP_PASSWORD`: optional fallback browser login when OIDC is not configured.
- `SESSION_SECRET`: required only for stable fallback password sessions.
- `AGENT_TOKEN`: optional temporary bridge for `POST /api/agent/applications`.
- `AGENT_OWNER_USERNAME`: owner for temporary agent bridge, defaults to `robert`.
- `PORT`: optional, defaults to `3000`.
- `DATA_DIR`: optional, defaults to `./data` locally and `/data` in Docker.
- `LLM_CREDENTIAL_ENCRYPTION_KEY`: required, canonical base64 32-byte secret
  before users can store or use OpenRouter credentials.
- `LLM_JOB_ENTRY_CONCURRENCY`: optional, defaults to one persisted job-entry
  worker at a time.

Do not add secrets to tracked files. Use `.env.development` for OIDC local
development, `.env.local-staging` for password-only local browser staging, and
`.env.production` for the production-style Compose command.
The legacy `.env` remains supported by direct Docker Compose. Compose is defined
in `deploy/docker/compose.yml`; its build context is the repository root. Configure
`JOBADOODLEDOO_IMAGE`, `JOBADOODLEDOO_PORT`, and `JOBADOODLEDOO_DATA_MOUNT` in
the Compose environment when needed.

## Data Model

Each application record uses this shape:

```json
{
  "id": "uuid",
  "dateApplied": "YYYY-MM-DD",
  "source": "LinkedIn",
  "jobLink": "https://example.com/job",
  "sourceUrls": [
    "https://example.com/job",
    "https://ats.example.com/jobs/123"
  ],
  "company": "Example Co",
  "companySite": "https://example.com",
  "role": "Platform Engineer",
  "salary": "$120k-$150k",
  "workMode": "remote",
  "officeFrequency": "",
  "jobDescription": "",
  "resumeUsed": "",
  "coverLetterSubmitted": false,
  "coverLetterNotes": "",
  "status": "applied",
  "notes": "",
  "jobDetails": {
    "summary": [],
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
  "createdAt": "ISO timestamp",
  "updatedAt": "ISO timestamp"
}
```

Required fields enforced by the API:

- `dateApplied`
- `source`
- `jobLink`
- `company`
- `role`

Optional `sourceUrls` stores all known URLs for the same listing. The agent API
uses `jobLink`, `sourceUrls`, and URLs found in notes/details to upsert records,
so mirrored listings from Monster, LinkedIn, Lever, Greenhouse, etc. can update
the same application instead of creating duplicates. URL upserts are scoped by
user.

Allowed `workMode` values:

- `remote`
- `hybrid`
- `onsite`
- `unknown`

Allowed `status` values:

- `applied`
- `interviewing`
- `offer`
- `rejected`
- `withdrawn`

## Agent API

Temporary bridge when `AGENT_TOKEN` is set:

```bash
curl -X POST http://localhost:3000/api/agent/applications \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"dateApplied":"2026-06-07","source":"LinkedIn","jobLink":"https://example.com/job","sourceUrls":["https://example.com/job","https://ats.example.com/jobs/123"],"company":"Example Co","role":"Platform Engineer"}'
```

Use this endpoint for AI-assisted job ingestion when the app is running.
Temporary bridge records are assigned to `AGENT_OWNER_USERNAME`, which defaults
to `robert`. The preferred final model is admin-managed Jobadoodledoo API
tokens. Keycloak identifies human users and admin privileges; Jobadoodledoo
stores hashed automation tokens, scopes each token, and resolves each token to
exactly one local user for agent writes.

If the app is not running, prefer importing through
`scripts/migrate-json-to-sqlite.js` or a future CLI path instead of editing the
SQLite database manually.

## LLM-assisted entry

`/api/llm/*` routes require browser authentication and are always scoped to the
authenticated user. API keys are encrypted at rest, never returned by settings
responses, and may only be submitted to the credential endpoint. URL entry
runs persist status, source URLs, provider/model, reasoning effort, prompt version, token usage,
elapsed duration, failure stage, safe failure description, and USD nano-unit cost. `user_pasted` runs additionally hold the raw posting
text only in the encrypted, user/run-bound `llm_job_entry_run_sources` table
while queued or running. Optional Langfuse traces for pasted runs retain safe
run context, generation metadata, outcomes, usage, and costs, while omitting
generation input/output and reasoning, tool, or citation payloads that could
echo pasted content. Root input/output is allowlisted and contains no source
text, URL, identity, or sensitive text. Delete that temporary row at every terminal outcome,
including restart-interrupted runs; never return or log the raw text. Never use
`AGENT_TOKEN` or the external agent endpoint for in-process LLM entry. The
curated providers are OpenRouter and OpenAI; OpenAI uses the Responses API and
maps the UI's `max` thinking level to the API's `xhigh` effort. OpenAI Luna and
Terra USD costs are estimated with exact nano-unit arithmetic from returned
token usage and a versioned Standard pricing table. Persist and expose the
estimate marker and pricing version; keep OpenRouter's provider-reported cost
behavior distinct.

Normal tests must not call model providers. `npm run test:llm:live` is an
explicit opt-in command requiring `LLM_LIVE_TEST=1`, `LLM_TEST_JOB_URL`, and
`JOBADOODLEDOO_OPENROUTER_DEV_KEY` for the default OpenRouter check. For OpenAI,
set `LLM_TEST_PROVIDER=openai` and use `JOBADOODLEDOO_OPENAI_DEV_KEY`. The manual
GitHub Actions live check on `main` uses a checked-in synthetic posting in
pasted-source mode. For a release evaluation, `npm run evaluate:llm` requires
`LLM_LIVE_TEST=1`, `JOBADOODLEDOO_OPENROUTER_DEV_KEY`, and an ignored
`LLM_EVALUATION_CORPUS` JSON file. Its example schema is in
`doc/llm-evaluation-corpus.example.json`. `LLM_TEST_JOB_URL` alone runs one
provider contract case. Release evidence requires the corpus evaluation.

The v1 fallback fetcher is the only app-owned scraping path: keep its SSRF
controls (scheme, DNS/private-address rejection, redirect, MIME, byte, and
timeout limits) intact. It may never forward browser cookies, API keys, or
authorization headers to a job site.

## Development Guidelines

- Keep the app dependency-light unless a new dependency clearly pays for itself.
- Preserve private-by-default behavior. Do not expose application data without
  OIDC auth, fallback session auth, or scoped agent auth checks.
- Do not commit `data/`, `.env`, `output/`, `.playwright-cli/`, or generated
  browser artifacts.
- Prefer focused edits over framework rewrites.
- After frontend changes, do at least one browser smoke test when practical.
- After server/API changes, run syntax checks and a health/API smoke test.
- If changing the data model, update `normalizeApplication`, UI form handling,
  rendering, README examples, and this file together.
- For job posting content, prefer structured `jobDetails` arrays so the UI can
  render readable sections and bullet lists. Keep `jobDescription` and `notes`
  as backward-compatible fallback summaries.

## Current Product Scope

MVP includes:

- Fast manual add/edit/delete.
- Job listing source, links, company, role, salary, work mode/frequency,
  description, resume, cover letter, status, and notes.
- Search, filter, and sort.
- OIDC login/logout and user-scoped local storage.
- Agent-created listings through temporary bridge or admin-managed API tokens.

Out of scope for now:

- Analytics dashboards.
- Job recommendations.
- Apply automation.
- Full LinkedIn/Indeed scraping pipeline.
