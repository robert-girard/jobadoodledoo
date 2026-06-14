# Agent Notes

## Project

Jobadoodledoo is a private job application tracker intended for homelab hosting
behind NGINX Proxy Manager and/or Cloudflare Tunnel.

The current app is intentionally small:

- Node.js HTTP server with no external runtime dependencies.
- Static browser UI in `public/`.
- Local JSON persistence in `data/applications.json`.
- Password-protected browser session.
- Optional bearer-token API for agent-created application records.
- Docker and Docker Compose support.

## Important Files

- `server.js`: HTTP server, auth, API routes, JSON persistence, listing preview.
- `public/index.html`: UI markup.
- `public/app.js`: browser state, form handling, API calls, filtering/sorting.
- `public/styles.css`: responsive UI styling.
- `data/applications.json`: local private application data. This is ignored by
  git and should not be committed.
- `.codex/skills/add-job-application/`: repo-local skill for adding or updating
  application records from job posting URLs.
- `docker-compose.yml`: homelab deployment entry point.
- `README.md`: user-facing run/deploy/API instructions.
- `doc/initial.md`: original product requirements.

## Run Commands

Development:

```bash
APP_PASSWORD="test-password" \
SESSION_SECRET="$(openssl rand -hex 32)" \
AGENT_TOKEN="dev-agent-token" \
PORT=3000 \
npm run dev
```

Production-like local Docker:

```bash
docker compose up -d --build
```

Syntax checks:

```bash
node --check server.js
node --check public/app.js
```

Docker build check:

```bash
docker build -t jobadoodledoo:test .
```

Health check:

```bash
curl -s http://127.0.0.1:3000/api/health
```

## Required Environment

- `APP_PASSWORD`: required for browser login.
- `SESSION_SECRET`: required for stable signed session cookies.
- `AGENT_TOKEN`: optional; enables `POST /api/agent/applications`.
- `PORT`: optional, defaults to `3000`.
- `DATA_DIR`: optional, defaults to `./data` locally and `/data` in Docker.

Do not add secrets to tracked files. Use `.env` locally for Docker Compose.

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
the same application instead of creating duplicates.

Allowed `workMode` values:

- `remote`
- `hybrid`
- `onsite`

Allowed `status` values:

- `applied`
- `interviewing`
- `offer`
- `rejected`
- `withdrawn`

## Agent API

When `AGENT_TOKEN` is set:

```bash
curl -X POST http://localhost:3000/api/agent/applications \
  -H "Authorization: Bearer $AGENT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"dateApplied":"2026-06-07","source":"LinkedIn","jobLink":"https://example.com/job","sourceUrls":["https://example.com/job","https://ats.example.com/jobs/123"],"company":"Example Co","role":"Platform Engineer"}'
```

Use this endpoint for AI-assisted job ingestion when the app is running. If the
app is not running, update `data/applications.json` carefully and validate it
with `node -e "JSON.parse(require('fs').readFileSync('data/applications.json'))"`.
`POST /api/agent/applications` upserts by known source URLs when `AGENT_TOKEN`
is configured. Browser-created applications remain create-only.

## Development Guidelines

- Keep the app dependency-light unless a new dependency clearly pays for itself.
- Preserve private-by-default behavior. Do not expose application data without
  auth or agent token checks.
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
- Password-protected local storage.
- Agent-created listings through API.

Out of scope for now:

- Analytics dashboards.
- Job recommendations.
- Apply automation.
- Full LinkedIn/Indeed scraping pipeline.
