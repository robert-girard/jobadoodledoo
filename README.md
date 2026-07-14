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
- Optional LLM-assisted URL entry through a user-owned OpenRouter API key.

## Run Locally

Password fallback, useful before Keycloak is available:

```bash
APP_PASSWORD="change-me" \
SESSION_SECRET="$(openssl rand -hex 32)" \
DATABASE_FILE="./data/jobadoodledoo.sqlite" \
LLM_CREDENTIAL_ENCRYPTION_KEY="$(openssl rand -base64 32)" \
npm start
```

OIDC mode with local placeholder values:

```bash
DATABASE_FILE="./data/jobadoodledoo.sqlite" \
OIDC_ISSUER="http://192.168.0.72:8081/realms/jobadoodledoo" \
OIDC_CLIENT_ID="jobadoodledoo" \
OIDC_AUDIENCE="jobadoodledoo" \
OIDC_REDIRECT_URI="http://localhost:3000/" \
OIDC_POST_LOGOUT_REDIRECT_URI="http://localhost:3000/" \
AGENT_TOKEN="dev-agent-token" \
AGENT_OWNER_USERNAME="robert" \
npm run dev
```

Open <http://localhost:3000>.

## Docker Compose

Create `.env`:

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

Start the app:

```bash
docker compose up -d --build
```

Expose port `3001` through NGINX Proxy Manager or Cloudflare Tunnel. Persisted
data lives in `/data/jobadoodledoo.sqlite` inside the container and in
`${JOBADOODLEDOO_DATA_DIR:-./data}` on the host.

## LLM-assisted job entry

Set `LLM_CREDENTIAL_ENCRYPTION_KEY` to a canonical base64-encoded 32-byte
secret before enabling LLM support. Generate and retain it outside this
repository:

```bash
openssl rand -base64 32
```

`LLM_JOB_ENTRY_CONCURRENCY` is optional and defaults to `1`; values above `8`
are capped to keep the single-instance SQLite worker bounded.

After signing in, open **Settings**, save and validate an OpenRouter API key,
choose a curated model, and enable LLM-assisted entry. The URL tab then queues
a job-entry run and creates an application only after its structured result
passes local validation. The key is encrypted with AES-256-GCM and is never
returned to the browser. Losing the encryption key makes saved provider keys
unreadable; users must replace them. Back up the database and encryption key
through separate secure mechanisms.

Costs are stored exactly as OpenRouter-reported USD nano-units. The Settings
view groups costs by model and status, including failed billable attempts. The
app does not estimate OpenRouter costs.

Authenticated LLM endpoints are:

- `GET` / `PUT` `/api/llm/settings`
- `PUT` / `DELETE` `/api/llm/providers/openrouter/credential`
- `POST` `/api/llm/job-entry-runs`, `GET` `/api/llm/job-entry-runs/:id`
- `GET` `/api/llm/costs`

Job pages are retrieved by a bounded server-side fallback: only public HTTP(S)
addresses are allowed, redirects and response sizes are limited, private and
link-local networks are rejected, and compact untrusted page text is passed to
the model. Search fallback is not enabled in v1. Do not set the server
encryption key if you want the feature to remain unavailable by default.

### Opt-in provider verification

Normal tests never spend provider credit. To run one bounded live contract
check with the local development key, explicitly set every variable below:

```bash
LLM_LIVE_TEST=1 \
JOBADOODLEDOO_OPENROUTER_DEV_KEY="..." \
LLM_TEST_JOB_URL="https://public.example.com/job" \
npm run test:llm:live
```

The command reports only model/request-count and aggregate token/cost metadata;
it never prints the key or fetched page content. For release evaluation, copy
[`doc/llm-evaluation-corpus.example.json`](doc/llm-evaluation-corpus.example.json)
to an ignored `data/` path, replace the example with approved public postings
and expected source facts, then run:

```bash
LLM_LIVE_TEST=1 \
JOBADOODLEDOO_OPENROUTER_DEV_KEY="..." \
LLM_EVALUATION_CORPUS="data/llm-evaluation-corpus.json" \
npm run evaluate:llm
```

The evaluator reports only case IDs, release metrics, and aggregate
token/cost metadata; it never prints URLs, page text, API keys, or model
output. Without `LLM_EVALUATION_CORPUS`, it accepts `LLM_TEST_JOB_URL` for a
single contract-only case, not a factual-quality release evaluation.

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

```bash
npm run check
npm test
npm run test:browser
```
