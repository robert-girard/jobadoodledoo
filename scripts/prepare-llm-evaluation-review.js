#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { fetchPublicJobPage } = require("../lib/llm/safe-fetch");
const { parseEvaluationCorpus } = require("../lib/llm/evaluation");

const input = process.argv[2] || "applications_latest.json";
const output = process.argv[3] || "data/llm-evaluation-corpus.review.json";
const source = JSON.parse(fs.readFileSync(input, "utf8"));
const applications = Array.isArray(source) ? source : source.applications;
if (!Array.isArray(applications)) throw new Error("Expected an application array or an object with applications");

(async () => {
  const candidates = [];
  for (const [index, application] of applications.entries()) {
    try {
      const page = await fetchPublicJobPage(application.jobLink);
      const text = page.content.toLowerCase();
      const company = String(application.company || "").trim();
      const role = String(application.role || "").trim();
      if (!company || !role || !text.includes(company.toLowerCase()) || !text.includes(role.toLowerCase())) continue;
      candidates.push({
        id: safeId(application.id || `job-${index + 1}`),
        jobLink: application.jobLink,
        expected: { required: { company, role }, sections: {}, forbiddenPhrases: [] }
      });
    } catch { /* Expired/blocked pages are intentionally excluded from review. */ }
  }
  const corpus = parseEvaluationCorpus({ version: 1, cases: candidates });
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, `${JSON.stringify(corpus, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify({ input, output, candidates: candidates.length, status: "review-company-role-and-add-holdout-before-live-evaluation" }));
})().catch((error) => { console.error(error.message); process.exit(1); });

function safeId(value) { return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 64) || "job"; }
