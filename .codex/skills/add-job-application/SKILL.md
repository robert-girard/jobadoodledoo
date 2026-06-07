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
4. Store detailed source-derived information in both backward-compatible text
   fields and the structured `jobDetails` object.
   - Keep `jobDescription` as a dense fallback summary for old UI/API paths.
   - Keep `notes` as a dense fallback source/hiring note.
   - Populate `jobDetails` with arrays so the UI can display readable sections
     and bullet lists.
   - Make `jobDetails.summary` thorough enough to understand the role being
     stepped into. This is required for useful future review. Prefer 3 short
     paragraphs covering:
     - team/product/business context and why the role exists
     - technical scope, ownership, product area, and systems involved
     - likely day-to-day operating mode, collaboration points, production/support
       expectations, and what the work will feel like
   - Do not store a full posting verbatim. Capture exact requirements and
     qualifications in structured, source-derived bullets. Short direct excerpts
     are acceptable when needed.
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
  "jobDetails": {
    "summary": [
      "Team/product/business context and why this role exists.",
      "Technical scope, ownership, product area, and systems involved.",
      "Likely day-to-day operating mode, collaboration points, production/support expectations, and what the work will feel like."
    ],
    "responsibilities": ["Responsibility bullet."],
    "requiredQualifications": ["Required qualification bullet."],
    "preferredQualifications": ["Preferred or nice-to-have bullet."],
    "educationExperience": ["Education or experience requirement."],
    "benefits": ["Benefit or perk bullet."],
    "compensation": ["Salary, bonus, equity, or pay transparency note."],
    "workMode": ["Remote/hybrid/on-site and office frequency details."],
    "hiringNotes": ["Sponsorship, assessment, AI screening, or hiring process note."],
    "sourceNotes": ["Source URL/page checked and any ambiguity."]
  },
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
  "jobDetails": {
    "summary": [
      "This role sits on the product engineering team building customer-facing workflow software for Example Co.",
      "The role appears to own backend service design, implementation, production support, and cross-functional product tradeoffs.",
      "Day to day, expect design reviews, implementation, debugging, observability work, customer-impact triage, and collaboration with product and support."
    ],
    "responsibilities": ["Own backend services from design through production support."],
    "requiredQualifications": ["5+ years professional software engineering experience."],
    "preferredQualifications": ["Experience with regulated SaaS products."],
    "educationExperience": ["Computer Science degree or equivalent experience."],
    "benefits": ["Health, dental, vision, and retirement plan."],
    "compensation": ["$120,000 - $160,000 CAD."],
    "workMode": ["Hybrid; Toronto office 2 days/week."],
    "hiringNotes": ["No sponsorship statement found."],
    "sourceNotes": ["Source checked: LinkedIn public posting and company careers page."]
  },
  "notes": "Source checked: LinkedIn public posting and company careers page.",
  "status": "applied"
}
```

The script preserves existing `id`, `createdAt`, `resumeUsed`,
`coverLetterSubmitted`, `coverLetterNotes`, and `jobDetails` unless the payload
explicitly provides replacements.

## Final Quality Check

Before finishing, verify:

- `jobDetails.summary` has at least 2 meaningful paragraphs, ideally 3.
- Each summary paragraph is specific to the role, not generic.
- Summary explains what the role is stepping into: team/product, problem space,
  ownership/scope, day-to-day work, collaboration, and production/support context.
- Responsibilities and qualifications are in arrays, not buried only in prose.
- `jobDescription` and `notes` remain present as fallback text.
