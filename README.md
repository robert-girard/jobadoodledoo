# Jobadoodledoo

A small private job application tracker for a homelab. It runs as a single
Dockerized Node app, stores data locally in JSON, and requires a password before
showing any application data.

## Features

- Add and edit job applications quickly.
- Track date applied, source, listing link, company, company site, role,
  compensation, work mode, office frequency, job description, resume used, cover
  letter, status, and notes.
- Store alternate source URLs for mirrored listings and agent deduping.
- Search, filter, and sort applications in the browser.
- Password-protected UI with local file storage.
- Optional bearer-token API for an AI agent or skill to add applications.

## Run Locally

```bash
APP_PASSWORD="change-me" SESSION_SECRET="$(openssl rand -hex 32)" npm start
```

Open <http://localhost:3000>.

## Docker Compose

Create `.env`:

```bash
APP_PASSWORD=change-me
SESSION_SECRET=replace-with-openssl-rand-hex-32
AGENT_TOKEN=optional-token-for-agent-ingest
```

Start the app:

```bash
docker compose up -d --build
```

Expose port `3000` through NGINX Proxy Manager or Cloudflare Tunnel. Persisted
data lives in `./data/applications.json`.

## Agent API

When `AGENT_TOKEN` is set, an external assistant can add an application without
using the browser session:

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

Required fields are `dateApplied`, `source`, `jobLink`, `company`, and `role`.
`sourceUrls` is optional. The agent endpoint upserts by any known listing URL,
including `jobLink`, `sourceUrls`, and URLs found in notes/details, so the same
job from different boards can update one record.
