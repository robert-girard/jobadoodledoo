# LinkedIn Job Ingestion Notes

These notes capture what has worked while adding LinkedIn job postings to
Jobadoodledoo. The goal is to make future ingestion faster and more consistent.

## URL Handling

LinkedIn job URLs usually include a stable numeric job ID:

```text
https://www.linkedin.com/jobs/view/4418222065/?trk=...
```

Store the canonical URL without tracking params:

```text
https://www.linkedin.com/jobs/view/4418222065/
```

The repo skill script normalizes LinkedIn URLs this way:

```bash
node .codex/skills/add-job-application/scripts/upsert-job.js /tmp/job.json
```

Duplicate detection should be done against this canonical URL.

## Fetch Strategy

Start by opening the canonical LinkedIn URL:

```text
https://www.linkedin.com/jobs/view/<job-id>/
```

LinkedIn often exposes enough public content to capture:

- company
- role
- location
- salary range, if available
- work mode hints
- high-level description
- responsibilities
- qualifications
- benefits or perks
- hiring notes such as AI screening, sponsorship, assessments, or fraud warnings

If the canonical page is thin, blocked, region-specific, or inconsistent, search
by exact job ID plus company and role:

```text
"4418222065" "EvenUp" "Senior Software Engineer"
"Senior Systems Specialist" "General Motors" "Markham" "JR-202524215"
site:linkedin.com/jobs/view/4418222065 "qualifications"
```

Prefer sources in this order:

1. Employer careers page for the same role or requisition ID.
2. Public LinkedIn job page.
3. Reputable mirrored job page with matching company, role, location, and salary.

When sources disagree, preserve the ambiguity in `jobDetails.sourceNotes`.

## Scriptable Scrape Blueprint

A future scraper should work as a pipeline:

1. Accept a user-supplied URL.
2. Extract the LinkedIn job ID.
3. Build the canonical LinkedIn URL.
4. Fetch the canonical URL.
5. Parse structured metadata and visible HTML text.
6. If details are incomplete, run fallback discovery searches.
7. Fetch the best matching employer/mirror page.
8. Normalize extracted fields into Jobadoodledoo's schema.
9. Upsert via `.codex/skills/add-job-application/scripts/upsert-job.js`.

### 1. Input URL Parsing

LinkedIn job URLs commonly look like:

```text
https://www.linkedin.com/jobs/view/4418222065/?eBP=...&trk=...
https://ca.linkedin.com/jobs/view/senior-algorithm-developer-at-kinaxis-4410518443
```

Job ID extraction regex:

```js
const match = url.match(/linkedin\\.com\\/jobs\\/view\\/(?:[^/?#-]+-)?(\\d+)/i);
```

Canonical output:

```js
const canonical = `https://www.linkedin.com/jobs/view/${match[1]}/`;
```

If no LinkedIn job ID is present, treat the URL as a generic posting URL and
store it unchanged.

### 2. HTTP Fetch

Use a normal browser-like user agent and follow redirects.

Suggested request headers:

```http
User-Agent: Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome Safari/537.36
Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8
Accept-Language: en-CA,en;q=0.9
```

Persist the final response URL in `sourceNotes` if it differs from the canonical
URL.

Potential failure modes:

- HTTP 999 or anti-bot response.
- Login interstitial.
- Very thin public page.
- Region-specific content.
- Posting expired or redirected.

When this happens, fall back to search.

### 3. LinkedIn Page Parsing

Useful extraction targets from LinkedIn public job pages:

- `<title>`: often contains role, company, and location.
- `meta[property="og:title"]`
- `meta[name="description"]`
- `meta[property="og:description"]`
- JSON-LD blocks: `script[type="application/ld+json"]`
- Visible text under job description containers.

Likely JSON-LD fields if present:

```json
{
  "@type": "JobPosting",
  "title": "",
  "description": "",
  "hiringOrganization": { "name": "", "sameAs": "" },
  "jobLocation": {},
  "employmentType": "",
  "baseSalary": {}
}
```

Script should try JSON-LD first because it is structured, then fall back to meta
tags and visible text.

Potential CSS/text anchors for visible content:

```text
show-more-less-html__markup
description__text
jobs-description
jobs-box__html-content
```

Do not rely on only one selector. LinkedIn markup changes.

### 3a. Suggested Selectors And DOM Anchors

These are framework-neutral selector candidates. Treat them as a ranked list,
not a stable contract.

Primary structured data:

```text
script[type="application/ld+json"]
```

Primary metadata:

```text
title
meta[property="og:title"]
meta[name="description"]
meta[property="og:description"]
meta[property="og:url"]
link[rel="canonical"]
```

Likely public LinkedIn job shell:

```text
main
section
article
.top-card-layout
.top-card-layout__title
.top-card-layout__second-subline
.topcard__title
.topcard__org-name-link
.topcard__flavor
.topcard__flavor--bullet
.topcard__flavor-row
.jobs-unified-top-card
.jobs-unified-top-card__job-title
.jobs-unified-top-card__company-name
.jobs-unified-top-card__bullet
```

Likely description containers:

```text
.show-more-less-html
.show-more-less-html__markup
.description__text
.jobs-description
.jobs-description__content
.jobs-box__html-content
[class*="description"]
[class*="job-details"]
```

Likely compensation/location/work-mode anchors:

```text
[class*="salary"]
[class*="compensation"]
[class*="pay"]
[class*="location"]
[class*="workplace"]
[class*="remote"]
[class*="hybrid"]
```

Likely company anchors:

```text
a[href*="/company/"]
a[href*="/school/"]
a[href*="/organization-guest/"]
[class*="company"]
[class*="org-name"]
```

Generic fallback selector strategy:

```text
1. Read JSON-LD.
2. Read meta/title/canonical tags.
3. Read visible text from main/article/section.
4. Find the largest text block containing at least two job-section keywords:
   responsibilities, qualifications, requirements, benefits, compensation,
   about, role, work, location.
5. Use that block as the job description body.
```

### 3b. Interaction And JavaScript Requirements

LinkedIn public pages may hide part of the description behind expandable UI.
A scraper should account for:

- “Show more” / “See more” / “...more” buttons near the job description.
- Hidden content containers using collapsed CSS classes.
- Content loaded or hydrated after initial HTML response.
- Description content that appears only after client-side JavaScript runs.

Framework-neutral interaction flow:

```text
1. Load the canonical URL.
2. Wait until document ready state is complete or main content exists.
3. Collect JSON-LD and meta tags immediately.
4. Find buttons/links with text matching:
   show more, see more, more, expand
5. Click only buttons inside or near the job description area.
6. Wait briefly for DOM mutation or text length growth.
7. Extract visible text from candidate description containers.
8. If the extracted body is suspiciously short, collect full page visible text
   and run section-anchor parsing as fallback.
```

Suspiciously short body heuristic:

```text
description text < 800 characters
OR no responsibilities/requirements/qualifications-like headings
OR role/company found but no body sections found
```

Avoid interacting with:

```text
Sign in
Join now
Apply
Easy Apply
Save
Report
Share
```

Those actions are not needed for scraping and may trigger auth walls or stateful
account behavior.

### 3c. Text Normalization

Before section parsing:

```text
- Remove repeated navigation/header/footer text.
- Decode HTML entities.
- Convert non-breaking spaces to normal spaces.
- Preserve line breaks around headings and list items.
- Collapse repeated blank lines.
- Keep punctuation inside bullets.
- Remove tracking URLs from text.
```

Useful cleanup patterns:

```text
LinkedIn
Sign in to save
Join or sign in
Show more
Show less
Easy Apply
Be among the first
No longer accepting applications
```

Do not remove these if they are part of the actual job content:

```text
AI
screening
sponsorship
equal opportunity
remote
hybrid
salary
```

### 3d. Section Parser Heuristics

After normalizing text, split it into blocks.

Block boundaries:

```text
- HTML headings: h1-h6
- list boundaries: ul/ol/li
- blank lines
- heading-like lines followed by body text
- all-caps or title-case short lines ending without punctuation
```

Heading-like line heuristic:

```text
line length <= 80 characters
AND line has no terminal period
AND line contains a known section keyword
```

Known section keyword groups:

```text
summary:
  about, overview, role, team, mission, what we do, who we are

responsibilities:
  responsibilities, duties, what you'll do, what you will do, in this role,
  day to day, key tasks

requiredQualifications:
  requirements, qualifications, required, minimum, basic, must have,
  what you bring, skills required

preferredQualifications:
  preferred, nice to have, bonus, plus, ideal, asset

educationExperience:
  education, experience, degree, years of experience

benefits:
  benefits, perks, what we offer, total rewards, wellness, vacation

compensation:
  compensation, salary, pay range, base pay, bonus, equity

workMode:
  location, workplace, remote, hybrid, on-site, office, travel

hiringNotes:
  sponsorship, visa, assessment, background check, screening, AI, equal
  opportunity, accommodation, hiring process
```

If a line matches multiple groups:

```text
1. compensation
2. workMode
3. hiringNotes
4. benefits
5. preferredQualifications
6. requiredQualifications
7. responsibilities
8. summary
```

This priority prevents lines like “required salary information” or “hybrid work
requirements” from being misfiled.

### 3e. JSON-LD Parsing Notes

If JSON-LD contains `JobPosting`, map fields directly:

```text
title -> role
hiringOrganization.name -> company
hiringOrganization.sameAs -> companySite
description -> raw job body
jobLocation -> location/sourceNotes/workMode inference
applicantLocationRequirements -> workMode/sourceNotes
employmentType -> sourceNotes
baseSalary -> salary and jobDetails.compensation
datePosted -> sourceNotes
validThrough -> sourceNotes
directApply -> sourceNotes
```

JSON-LD `description` may contain HTML. Treat it as a job body candidate and run
the same text normalization and section parser over it.

Multiple JSON-LD scripts may exist. Use the one with:

```text
"@type": "JobPosting"
```

If `@graph` exists, search inside the graph for `JobPosting`.

### 3f. Confidence And Source Notes

The scraper should track confidence per source internally, even if it only stores
a plain `sourceNotes` array.

High confidence:

- JSON-LD JobPosting fields.
- Employer careers page with matching requisition ID.
- Visible LinkedIn job title/company/location with matching job ID.

Medium confidence:

- Meta title/description.
- Mirrored posting matching company, role, and location.
- Same role on employer careers page without visible LinkedIn ID.

Low confidence:

- Search snippets only.
- Similar role title but different location.
- Same company and role family but no requisition/job ID.

Store low-confidence decisions explicitly:

```text
Fallback page had matching role and company but different location metadata.
Exact office frequency was not found.
Salary was visible on fallback page, not on LinkedIn public page.
```

### 4. Extracting Role, Company, Location

Common title formats:

```text
Company hiring Role in Location | LinkedIn
Role at Company
Role - Company - LinkedIn
```

Parsing should be conservative:

- Prefer JSON-LD `title` for role.
- Prefer JSON-LD `hiringOrganization.name` for company.
- Prefer visible page/company links over title-string parsing.
- If title parsing is required, preserve uncertainty in `sourceNotes`.

### 5. Extracting Job Body Sections

The raw job description usually has headings embedded in HTML or plaintext.
Normalize to plain text while preserving line breaks around headings and bullets.

Headings to detect:

```text
About the role
About this role
What you'll do
Responsibilities
Key responsibilities
Duties
Requirements
Qualifications
Required qualifications
Minimum qualifications
Basic qualifications
Preferred qualifications
Bonus points
Nice to have
Education
Experience
Compensation
Salary
Benefits
Perks
Work arrangement
Work mode
Location
Hiring process
Sponsorship
Equal opportunity
```

Normalize heading variants into `jobDetails`:

```text
About / Role / Team context -> summary
Responsibilities / What you'll do -> responsibilities
Requirements / Required / Minimum / Basic -> requiredQualifications
Preferred / Bonus / Nice to have -> preferredQualifications
Education / Experience -> educationExperience
Benefits / Perks -> benefits
Compensation / Salary / Pay range -> compensation
Location / Work arrangement -> workMode
Sponsorship / Assessments / AI screening / EEO -> hiringNotes
Source quirks / page ambiguity -> sourceNotes
```

### 6. Bullet Extraction

When the page contains `<li>` elements, preserve each `<li>` as one array item.

When the page is plain text, split bullets on common markers:

```text
- item
* item
• item
● item
```

For paragraph-style sections, split into bullets only when sentence boundaries
represent distinct requirements or responsibilities. Avoid over-splitting long
technical clauses that belong together.

Keep bullets self-contained. Bad:

```text
Experience with these.
```

Better:

```text
Experience with observability tools such as logs, traces, and metrics.
```

### 7. Summary Generation

The scraper will not always get a ready-made summary. It should synthesize
`jobDetails.summary` from the source text.

Required shape:

```json
"summary": [
  "Team/product/business context and why this role exists.",
  "Technical scope, ownership, product area, and systems involved.",
  "Likely day-to-day operating mode, collaboration points, production/support expectations, and what the work will feel like."
]
```

Summary should use source-derived facts only. It can infer lightly from role
requirements, but if inference is used, write it as uncertainty:

```text
The role appears to...
The work likely involves...
The posting suggests...
```

Do not make unsupported claims about team size, manager, tech stack, or on-call
unless the posting says so.

### 8. Fallback Discovery Search

If LinkedIn is incomplete, search exact identifiers first:

```text
"<job-id>" "<company>" "<role>"
"<role>" "<company>" "<location>"
"<role>" "<company>" "careers"
site:<company-domain> "<role>"
```

If a requisition ID appears, search it:

```text
"JR-202524215" "General Motors"
```

A fallback page is likely the same job when at least three of these match:

- company
- exact or near-exact role title
- location/work mode
- salary range
- requisition ID
- LinkedIn job ID
- posting text snippets

Record fallback source use in `sourceNotes`.

### 9. Field Normalization

Work mode:

```text
remote -> "remote"
hybrid -> "hybrid"
on-site / onsite / in office -> "onsite"
unknown but Canada-wide remote-looking -> "remote" with uncertainty in officeFrequency/sourceNotes
unknown -> choose the least misleading value and explain uncertainty
```

Salary:

- Preserve currency and bonus/equity terms.
- If absent, use empty `salary` and put `"No salary range shown..."` in
  `jobDetails.compensation`.

Company site:

- Prefer `hiringOrganization.sameAs` from JSON-LD.
- Otherwise use the company careers/root domain when obvious.

Dates:

- `dateApplied` should be today's date unless the user specifies otherwise.
- Preserve job posting dates only in `sourceNotes`.

Status:

- New ingested jobs should default to `applied` if the user says they applied.
- If the user only says “track/list this job”, clarify or default conservatively
  based on the app workflow.

### 10. Output Payload

The scraper should emit a payload compatible with the upsert script:

```json
{
  "dateApplied": "YYYY-MM-DD",
  "source": "LinkedIn",
  "jobLink": "https://www.linkedin.com/jobs/view/<job-id>/",
  "company": "",
  "companySite": "",
  "role": "",
  "salary": "",
  "workMode": "remote",
  "officeFrequency": "",
  "jobDescription": "Dense fallback summary.",
  "notes": "Dense source and hiring notes.",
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
  "resumeUsed": "",
  "coverLetterSubmitted": false,
  "coverLetterNotes": "",
  "status": "applied"
}
```

### 11. Validation Rules

Fail or warn if:

- `company`, `role`, or `jobLink` is missing.
- `jobDetails.summary` has fewer than 2 items.
- `responsibilities` is empty.
- `requiredQualifications` is empty.
- both `salary` and `jobDetails.compensation` are empty.
- `sourceNotes` does not identify the source page used.

Warnings are acceptable when the posting truly lacks a field, but the absence
should be recorded explicitly.

## Storage Model

Keep the old text fields for compatibility:

- `jobDescription`: dense fallback summary
- `notes`: dense fallback source/hiring notes

Use `jobDetails` for readable UI display:

```json
{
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
}
```

The `summary` field is important. It should not be a one-liner. Capture 2-4
short paragraphs that explain:

- team, product, and business context
- why the role exists
- technical scope and ownership
- product area, systems, or platform involved
- likely day-to-day work
- collaboration points
- production, support, on-call, or customer-impact expectations

The other `jobDetails` fields should be arrays so the UI can render bullet lists.

## Extraction Checklist

For every LinkedIn job, capture:

- canonical LinkedIn URL
- company
- company site
- role title
- location
- source platform
- compensation
- work mode and office frequency
- role context summary
- responsibilities
- required qualifications
- preferred qualifications
- education or experience requirements
- benefits or perks
- hiring process notes
- source notes and uncertainties

If a field is not present, say that directly. Example:

```text
No salary range shown in the accessible posting.
```

## Copyright Handling

Do not store the full posting verbatim in the repo.

Instead:

- preserve source links
- capture exact requirements in structured, source-derived bullets
- keep short direct excerpts only when needed
- write enough context for later resume and cover-letter tailoring

## Known LinkedIn Patterns

LinkedIn pages may show different metadata depending on region, login state, or
posting mirror. Examples seen in this repo:

- A LinkedIn job URL may have a different public metadata URL than the supplied
  tracking URL.
- Some postings expose pay range and benefits directly.
- Some postings only expose pay range on a mirrored or employer careers page.
- Work mode may be explicit, implied by location text, or absent.
- Applicant count and posting age may be visible but should go in `sourceNotes`,
  not the main role summary.

## Observed Page Analysis From Current Data

This section records what was learned from the four LinkedIn postings already
ingested. It is intentionally concrete so a future scraper can be designed
without re-investigating the same page shapes from scratch.

### Kinaxis: Senior Algorithm Developer - Production Scheduling

Canonical LinkedIn URL:

```text
https://www.linkedin.com/jobs/view/4410515504/
```

Observed source behavior:

- The public LinkedIn posting exposed the role title, company, location text,
  compensation range, bonus note, work arrangement, responsibilities,
  requirements, preferred/nice-to-have items, benefits/perks, and AI-screening
  hiring note.
- Location metadata appeared as Waterloo, Ontario, Canada, while the body/work
  arrangement details indicated Ottawa and Toronto hybrid with other Canadian
  locations remote.
- Compensation was visible and included both salary range and bonus.

Fields captured:

- `company`: Kinaxis
- `companySite`: `https://www.kinaxis.com`
- `role`: Senior Algorithm Developer - Production Scheduling (Supply Chain)
- `salary`: `$102,000 - $150,000 CAD + discretionary 10% company bonus`
- `workMode`: `hybrid`
- `officeFrequency`: Ottawa/Toronto hybrid; other Canadian locations remote

Useful scraper mapping:

- Text around Enterprise Scheduling and production planning maps to
  `jobDetails.summary`.
- Algorithm/model/testing/collaboration/support content maps to
  `jobDetails.responsibilities`.
- 5+ years algorithm development, OO languages, testing, design patterns,
  mathematical modeling, algorithms/data structures, SDLC, and communication map
  to `jobDetails.requiredQualifications`.
- Supply chain/manufacturing, automation/infrastructure, commercial solvers, and
  ML/AI map to `jobDetails.preferredQualifications`.
- Industrial Engineering, Operations Research, Computer Science, or related
  degree maps to `jobDetails.educationExperience`.
- Flexible vacation, Kinaxis Days, well-being programs, mentorship/training,
  recognition, referrals, and hackathons map to `jobDetails.benefits`.
- AI initial screening note maps to `jobDetails.hiringNotes`.
- Location ambiguity maps to `jobDetails.sourceNotes`.

Scraper caution:

- Do not treat the top-level LinkedIn location as the whole work-mode story.
  Search the body for hybrid/remote details and preserve conflicting location
  signals in `sourceNotes`.

### General Motors: Senior Systems Specialist

Canonical LinkedIn URL:

```text
https://www.linkedin.com/jobs/view/4414950369/
```

Observed source behavior:

- The public LinkedIn posting exposed company, role, Markham location, salary
  range, hybrid/on-site expectation, responsibilities, qualifications, preferred
  qualifications, AI-hiring-process note, assessment/pre-employment-screening
  note, and sponsorship limitation.
- The employer careers page or mirrored GM careers content exposed or confirmed
  requisition `JR-202524215` and more formal job metadata.
- Benefits were more clearly available from the employer/mirrored posting than
  from the brief LinkedIn metadata.

Fields captured:

- `company`: General Motors
- `companySite`: `https://www.gm.ca`
- `role`: Senior Systems Specialist
- `salary`: `$115,000 - $164,600 CAD`
- `workMode`: `hybrid`
- `officeFrequency`: Markham Elevation Center, at least 3 times per week

Useful scraper mapping:

- Software and Services Group, autonomous platforms, sensors, and embedded
  compute systems map to `jobDetails.summary`.
- Requirements ownership, interface definitions, traceability, architecture
  reviews, cross-team integration, mentoring, and technical communication map to
  `jobDetails.responsibilities`.
- 3+ years systems engineering, safety-critical systems ownership, relevant
  degree/equivalent experience, platform-domain experience, ambiguity handling,
  communication, and cross-disciplinary teamwork map to
  `jobDetails.requiredQualifications`.
- 5+ years systems/embedded/sensor integration, ISO 26262, C/C++ reading,
  Automotive Ethernet/TSN, and AV/Tier 1 experience map to
  `jobDetails.preferredQualifications`.
- Paid time off, vision, dental, life insurance, holidays, and extended health
  care map to `jobDetails.benefits`.
- AI use, assessments/pre-employment screening, and no immigration sponsorship
  map to `jobDetails.hiringNotes`.

Scraper caution:

- If the LinkedIn page is not complete, search the role plus company plus
  requisition ID. For this job, `JR-202524215` is a strong matching key.
- Preserve “new head count, not existing vacancy” as a source/hiring note rather
  than a role responsibility.

### EvenUp: Senior Software Engineer, Builders

Canonical LinkedIn URL:

```text
https://www.linkedin.com/jobs/view/4418222065/
```

Observed source behavior:

- The supplied LinkedIn listing was for Toronto, Ontario, Canada.
- An accessible public page with the same/similar role also appeared with San
  Francisco metadata. The salary range matched the tracked Canadian posting.
- The posting exposed the role's unusual operating mode: high-priority
  escalations, reliability, customer-impact fixes, root cause analysis, and a
  direct reporting line to the CPO.
- The posting exposed benefits/perks in more detail than some other jobs.

Fields captured:

- `company`: EvenUp
- `companySite`: `https://www.evenuplaw.com`
- `role`: Senior Software Engineer, Builders
- `salary`: `$184,728 - $249,926 CAD`
- `workMode`: `hybrid`
- `officeFrequency`: Toronto hub; exact in-office frequency not specified

Useful scraper mapping:

- Builders team, CPO reporting line, escalation/reliability/customer-impact
  framing map to `jobDetails.summary`.
- Triage, production debugging, reliable fixes, root cause analysis,
  customer-facing updates, cross-functional coordination, systemic improvements,
  runbooks, observability, escalation workflows, on-call, and post-mortems map
  to `jobDetails.responsibilities`.
- 5+ years software engineering, debugging/investigation, full-stack or backend
  systems, unfamiliar codebases, calm communication, observability, production
  debugging, ownership through resolution, product mindset, and product calls
  without embedded PM map to `jobDetails.requiredQualifications`.
- Reliability/platform/infrastructure, Python, TypeScript, AI/ML stack,
  customer-facing SaaS, regulated industries, on-call, incident management, and
  escalation workflows map to `jobDetails.preferredQualifications`.
- Medical/dental/vision, life/accident/critical illness, PTO, sick leave,
  disability, holidays, home office stipend, 401(k)/RRSP, parental leave,
  meetups, and hubs map to `jobDetails.benefits`.
- Recruiting fraud/domain warning maps to `jobDetails.hiringNotes`.

Scraper caution:

- Treat same-role pages with different locations carefully. Match by LinkedIn job
  ID first; if fallback pages have different location metadata, preserve that
  ambiguity in `sourceNotes`.
- This role's summary needs more than a product description. It should explain
  that the operating model is escalation/reliability/customer-impact work.

### Cattron Global: Embedded Software Engineer II

Canonical LinkedIn URL:

```text
https://www.linkedin.com/jobs/view/4384353012/
```

Observed source behavior:

- The public LinkedIn posting exposed company, role, Canada location, embedded
  responsibilities, required technical skills, education/experience, employment
  type, seniority, job function, industry, applicant count, and EEO statement.
- No salary range was shown.
- No specific benefits/perks were shown in the accessible posting.
- Work mode was not explicit beyond Canada-wide location context, so the stored
  record marks the uncertainty.

Fields captured:

- `company`: Cattron Global
- `companySite`: `https://www.cattron.com`
- `role`: Embedded Software Engineer II
- `salary`: empty string
- `workMode`: `remote`
- `officeFrequency`: Canada; exact remote/on-site expectations not specified

Useful scraper mapping:

- Embedded product software, firmware/drivers, hardware validation, sensors, BLE,
  LTE, Wi-Fi, MCU/SoC, RTOS/Linux/bare-metal context maps to
  `jobDetails.summary`.
- Formal software projects, design/development, code/hardware reviews, testing
  frameworks, debugging, maintenance, firmware integration, target validation,
  drivers/interfaces/TCP/IP/SDK/API/application work, documentation, and new
  technology investigation map to `jobDetails.responsibilities`.
- Project scope/deliverables, C/C++, MCU/SoC tooling, JTAG/oscilloscope/logic
  analyzer, RTOS, Linux/drivers, secure boot, OTA, TLS, debugging, fast-paced
  teamwork, adaptability, problem solving, presenting to groups, and attention
  to detail map to `jobDetails.requiredQualifications`.
- Agile/Scrum maps to `jobDetails.preferredQualifications`.
- Computer Science or related degree preferred, experience substitute, and
  minimum 3 years software development map to `jobDetails.educationExperience`.
- No salary shown maps to both empty `salary` and
  `jobDetails.compensation: ["No salary range shown..."]`.
- EEO note maps to `jobDetails.hiringNotes`.
- Employment type, seniority, job function, industry, applicant count, and
  missing salary/benefits map to `jobDetails.sourceNotes`.

Scraper caution:

- Do not infer concrete office frequency from Canada-wide location text.
- Applicant count is useful context but should not affect role matching or main
  role summary.

## Current Workflow

1. Open or search the supplied LinkedIn URL.
2. Normalize the LinkedIn job URL.
3. Collect job details into a JSON payload.
4. Include a thorough `jobDetails.summary`.
5. Put responsibilities and qualifications into arrays.
6. Run the upsert script.
7. Validate JSON.
8. Check the UI expanded card if formatting changed.

Minimal payload:

```json
{
  "dateApplied": "2026-06-07",
  "source": "LinkedIn",
  "jobLink": "https://www.linkedin.com/jobs/view/1234567890/",
  "company": "Example Co",
  "role": "Senior Software Engineer",
  "jobDescription": "SOURCE-DERIVED DETAIL. Dense fallback summary...",
  "notes": "Source checked: LinkedIn public posting.",
  "jobDetails": {
    "summary": [
      "Team/product/business context and why the role exists.",
      "Technical scope, ownership, product area, and systems involved.",
      "Likely day-to-day operating mode, collaboration points, production/support expectations, and what the work will feel like."
    ],
    "responsibilities": ["Responsibility bullet."],
    "requiredQualifications": ["Required qualification bullet."],
    "preferredQualifications": ["Preferred qualification bullet."],
    "educationExperience": ["Education or experience requirement."],
    "benefits": ["Benefit or perk bullet."],
    "compensation": ["Compensation detail or absence."],
    "workMode": ["Remote/hybrid/on-site detail."],
    "hiringNotes": ["Sponsorship, assessment, AI screening, or hiring-process note."],
    "sourceNotes": ["Source checked and ambiguity notes."]
  }
}
```

## Validation Commands

```bash
node -e "JSON.parse(require('fs').readFileSync('data/applications.json','utf8')); console.log('json ok')"
node --check .codex/skills/add-job-application/scripts/upsert-job.js
python3 /home/robert/.codex/skills/.system/skill-creator/scripts/quick_validate.py .codex/skills/add-job-application
```
