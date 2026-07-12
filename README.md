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

## Run Locally

Password fallback, useful before Keycloak is available:

```bash
APP_PASSWORD="change-me" \
SESSION_SECRET="$(openssl rand -hex 32)" \
DATABASE_FILE="./data/jobadoodledoo.sqlite" \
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
```

Start the app:

```bash
docker compose up -d --build
```

Expose port `3001` through NGINX Proxy Manager or Cloudflare Tunnel. Persisted
data lives in `/data/jobadoodledoo.sqlite` inside the container and in
`${JOBADOODLEDOO_DATA_DIR:-./data}` on the host.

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

## Development Checks

```bash
npm run check
npm test
```
