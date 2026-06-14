---
name: add-job-application-api
description: Add or update Jobadoodledoo application records through the running app API instead of writing data/applications.json directly. Use when ingesting job postings into this repo and the app is running with AGENT_TOKEN configured, especially when mirrored listing URLs may differ across job boards and employer ATS pages.
---

# Add Job Application via API

Use this skill to add or update records through the running Jobadoodledoo agent
API.

## Workflow

1. Read `AGENTS.md` and inspect `data/applications.json` for context.
2. Fetch the job posting details from the supplied URL.
3. If the same job is available from multiple sources, keep all known URLs:
   - set `jobLink` to the user-supplied or preferred clickable listing URL
   - set `sourceUrls` to every known URL for the same listing, including
     `jobLink`, employer ATS URLs, LinkedIn/Monster/Indeed mirrors, etc.
   - also mention alternate URLs in `jobDetails.sourceNotes` or `notes`
4. Extract enough detail for later resume/cover-letter targeting:
   company, role, source, company site, salary, work mode/frequency,
   responsibilities, required/preferred qualifications, education/experience,
   benefits, compensation, hiring notes, and source notes.
5. Store detailed source-derived information in both fallback text fields and
   structured `jobDetails` arrays.
6. Write the payload to a temporary JSON file and submit it through:

```bash
node .codex/skills/add-job-application-api/scripts/post-job.js /tmp/job.json
```

The helper defaults to `http://127.0.0.1:3000` and requires `AGENT_TOKEN` in the
environment. Override the app URL with `JOBADOODLEDOO_API_BASE` if needed.

## API Behavior

`POST /api/agent/applications` upserts by known source URLs. It compares URLs
from `jobLink`, `sourceUrls`, `notes`, `jobDescription`, and `jobDetails`, so
the same job can be updated even when one source uses Monster and another uses
Lever, Greenhouse, LinkedIn, etc.

If the API is unavailable or `AGENT_TOKEN` is not configured, use the
file-based `add-job-application` skill as a fallback and say that the API path
could not be used.

## Payload Shape

Required fields:

```json
{
  "dateApplied": "2026-06-14",
  "source": "Monster / Lever",
  "jobLink": "https://www.monster.com/job-openings/example",
  "sourceUrls": [
    "https://www.monster.com/job-openings/example",
    "https://jobs.lever.co/example/example-id"
  ],
  "company": "Example Co",
  "role": "Senior Software Engineer"
}
```

Recommended fields:

```json
{
  "companySite": "https://example.com",
  "salary": "$140,000 - $170,000 CAD",
  "workMode": "hybrid",
  "officeFrequency": "Toronto office two days/week",
  "jobDescription": "SOURCE-DERIVED DETAIL. Role context: ... Responsibilities: ...",
  "jobDetails": {
    "summary": [
      "Team/product/business context and why this role exists.",
      "Technical scope, ownership, product area, and systems involved.",
      "Likely day-to-day operating mode, collaboration points, and production/support expectations."
    ],
    "responsibilities": ["Responsibility bullet."],
    "requiredQualifications": ["Required qualification bullet."],
    "preferredQualifications": ["Preferred qualification bullet."],
    "educationExperience": ["Education or experience requirement."],
    "benefits": ["Benefit bullet."],
    "compensation": ["Compensation note."],
    "workMode": ["Work mode note."],
    "hiringNotes": ["Hiring process, sponsorship, assessment, or AI-screening note."],
    "sourceNotes": ["Primary listing and alternate source URLs checked."]
  },
  "notes": "Source checked: ... Alternate URL retained: ...",
  "status": "applied"
}
```

Allowed `workMode`: `remote`, `hybrid`, `onsite`.
Allowed `status`: `applied`, `interviewing`, `offer`, `rejected`, `withdrawn`.

## Final Check

After posting, validate:

```bash
node -e "JSON.parse(require('fs').readFileSync('data/applications.json','utf8')); console.log('ok')"
```

Also confirm the saved record has the expected `jobLink`, `sourceUrls`, and
at least two meaningful `jobDetails.summary` entries.
