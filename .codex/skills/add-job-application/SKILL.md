---
name: add-job-application
description: Add or update job application records in Jobadoodledoo from a job posting URL, especially LinkedIn job links. Use when the user asks to add a job/application/listing to data/applications.json, enrich an existing application with responsibilities/qualifications/benefits, or ingest job details into this repo's tracker.
---

# Add Job Application

Use this skill to add or update records in `data/applications.json`.

## Workflow

1. Read `AGENTS.md` and inspect `data/applications.json`.
2. Fetch the job posting details from the supplied URL.
   - If the URL is LinkedIn, normalize the stored link to `https://www.linkedin.com/jobs/view/<job-id>/`.
   - If LinkedIn blocks details, search the exact job ID, role, and company. Prefer the employer careers page or the same public LinkedIn posting.
3. Extract enough detail for later resume/cover-letter targeting:
   - company
   - role
   - source
   - canonical job link
   - company site if obvious
   - salary/compensation
   - work mode and office frequency
   - responsibilities
   - required qualifications
   - preferred/nice-to-have qualifications
   - education/experience
   - benefits/perks
   - hiring notes such as sponsorship, assessments, or AI screening
4. Copy as much data as possible from the source related to the job posting relating to. (Ideally copying verbatim from the source, but if not possible, then detailed notes with enough context to later write a targeted resume and cover letter). Store this in the `jobDescription` field. This should include:
   - Job Description
   - Role context or summary
   - Business initiatives products or solutions
   - Roles/Responsibilities (as bullet points)
   - Required Qualifications (as bullet points)
   - Bonus/Preferred Qualifications
   - Benefits/Perks
   - Hiring Notes (sponsorship, assessments, AI screening, etc)
   - Company culture, mission, values, or other relevant context
5. Use `scripts/upsert-job.js` to write the record.
6. Validate with:

```bash
node -e "JSON.parse(require('fs').readFileSync('data/applications.json','utf8')); console.log('ok')"
```

## Data Shape

Required fields for a new record:

```json
{
  "dateApplied": "YYYY-MM-DD",
  "source": "LinkedIn",
  "jobLink": "https://www.linkedin.com/jobs/view/123/",
  "company": "Company",
  "role": "Role"
}
```

Recommended fields:

```json
{
  "companySite": "https://company.example",
  "salary": "$100,000 - $150,000 CAD",
  "workMode": "remote",
  "officeFrequency": "Exact in-office requirement if known",
  "jobDescription": "SOURCE-DERIVED DETAIL. Role context: ... Responsibilities: ... Required qualifications: ... Preferred qualifications: ... Benefits: ...",
  "resumeUsed": "",
  "coverLetterSubmitted": false,
  "coverLetterNotes": "",
  "status": "applied",
  "notes": "Source checked: ... Compensation: ... Work mode: ... Hiring notes: ..."
}
```

Allowed `workMode`: `remote`, `hybrid`, `onsite`.

Allowed `status`: `applied`, `interviewing`, `offer`, `rejected`, `withdrawn`.

## Upsert Script

Write a payload to a temp file, then run:

```bash
node .codex/skills/add-job-application/scripts/upsert-job.js /tmp/job.json
```

Example payload:

```json
{
  "dateApplied": "2026-06-07",
  "source": "LinkedIn",
  "jobLink": "https://www.linkedin.com/jobs/view/1234567890/",
  "company": "Example Co",
  "companySite": "https://example.com",
  "role": "Senior Software Engineer",
  "salary": "$120,000 - $160,000 CAD",
  "workMode": "hybrid",
  "officeFrequency": "Toronto office 2 days/week",
  "jobDescription": "SOURCE-DERIVED DETAIL. Role context: ... Responsibilities: ... Required qualifications: ...",
  "notes": "Source checked: LinkedIn public posting and company careers page.",
  "status": "applied"
}
```

The script preserves existing `id`, `createdAt`, `resumeUsed`, `coverLetterSubmitted`, and `coverLetterNotes` unless the payload explicitly provides replacements.
