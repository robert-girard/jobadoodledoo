#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { parseEvaluationCorpus } = require("../lib/llm/evaluation");

const input = process.argv[2] || "applications_latest.json";
const output = process.argv[3] || "data/llm-evaluation-corpus.draft.json";
const records = JSON.parse(fs.readFileSync(input, "utf8"));
const applications = Array.isArray(records) ? records : records.applications;
if (!Array.isArray(applications)) throw new Error("Expected an application array or an object with applications");

const cases = applications.map((application, index) => {
  const details = application.jobDetails || {};
  const required = compact({
    company: application.company,
    role: application.role,
    source: application.source,
    workMode: application.workMode
  });
  const sections = compact(Object.fromEntries([
    "responsibilities", "requiredQualifications", "preferredQualifications",
    "educationExperience", "benefits", "compensation"
  ].map((name) => [name, Array.isArray(details[name]) ? details[name].length : 0]).filter(([, count]) => count > 0)));
  return {
    id: safeId(application.id || `${application.company || "job"}-${index + 1}`, index),
    jobLink: application.jobLink,
    expected: { required, sections, forbiddenPhrases: [] }
  };
}).filter((item) => item.jobLink);

const corpus = parseEvaluationCorpus({ version: 1, cases });
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${JSON.stringify(corpus, null, 2)}\n`, { mode: 0o600 });
console.log(JSON.stringify({ input, output, cases: cases.length, status: "draft-requires-factual-review-and-holdout-split" }));

function compact(value) { return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== "" && item != null)); }
function safeId(value, index) { return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 58).replace(/-$/, "") || `job-${index + 1}`; }
