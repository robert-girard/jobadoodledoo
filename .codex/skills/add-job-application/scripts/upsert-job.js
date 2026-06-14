#!/usr/bin/env node
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const root = process.cwd();
const dataFile = path.join(root, "data", "applications.json");
const inputPath = process.argv[2];

if (!inputPath) {
  console.error("Usage: node .codex/skills/add-job-application/scripts/upsert-job.js <payload.json>");
  process.exit(1);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function normalizeJobLink(value) {
  const raw = String(value || "").trim();
  const match = raw.match(/linkedin\.com\/jobs\/view\/(?:[^/?#-]+-)?(\d+)/i);
  if (match) return `https://www.linkedin.com/jobs/view/${match[1]}/`;
  return raw;
}

function normalizeWorkMode(value) {
  const mode = String(value || "remote").toLowerCase().replace(/[-\s]/g, "");
  if (mode === "onsite" || mode === "on site") return "onsite";
  if (mode === "hybrid") return "hybrid";
  return "remote";
}

function normalizeStatus(value) {
  const status = String(value || "applied").toLowerCase();
  return ["applied", "interviewing", "offer", "rejected", "withdrawn"].includes(status) ? status : "applied";
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function normalizeApplication(input, existing = {}) {
  const now = new Date().toISOString();
  return {
    id: existing.id || input.id || crypto.randomUUID(),
    dateApplied: String(input.dateApplied || existing.dateApplied || today()),
    source: String(input.source || existing.source || "LinkedIn"),
    jobLink: normalizeJobLink(input.jobLink || existing.jobLink),
    sourceUrls: normalizeSourceUrls(input, existing),
    company: String(input.company || existing.company || "").trim(),
    companySite: String(input.companySite ?? existing.companySite ?? ""),
    role: String(input.role || existing.role || "").trim(),
    salary: String(input.salary ?? existing.salary ?? ""),
    workMode: normalizeWorkMode(input.workMode || existing.workMode),
    officeFrequency: String(input.officeFrequency ?? existing.officeFrequency ?? ""),
    jobDescription: String(input.jobDescription ?? existing.jobDescription ?? ""),
    resumeUsed: String(input.resumeUsed ?? existing.resumeUsed ?? ""),
    coverLetterSubmitted: Boolean(input.coverLetterSubmitted ?? existing.coverLetterSubmitted ?? false),
    coverLetterNotes: String(input.coverLetterNotes ?? existing.coverLetterNotes ?? ""),
    status: normalizeStatus(input.status || existing.status),
    notes: String(input.notes ?? existing.notes ?? ""),
    jobDetails: normalizeJobDetails(input.jobDetails ?? existing.jobDetails ?? {}),
    createdAt: existing.createdAt || input.createdAt || now,
    updatedAt: now
  };
}

function normalizeSourceUrls(input, existing = {}) {
  const urls = [
    existing.jobLink,
    ...(Array.isArray(existing.sourceUrls) ? existing.sourceUrls : []),
    input.jobLink,
    ...(Array.isArray(input.sourceUrls) ? input.sourceUrls : []),
    ...(Array.isArray(input.alternateJobLinks) ? input.alternateJobLinks : []),
    ...(Array.isArray(input.sourceLinks) ? input.sourceLinks : [])
  ];
  if (typeof input.sourceUrls === "string") urls.push(...extractUrls(input.sourceUrls));
  if (typeof input.alternateJobLinks === "string") urls.push(...extractUrls(input.alternateJobLinks));
  if (typeof input.sourceLinks === "string") urls.push(...extractUrls(input.sourceLinks));
  const seen = new Set();
  return urls
    .map((url) => normalizeJobLink(url))
    .map((url) => String(url || "").trim())
    .filter((url) => {
      if (!url) return false;
      const key = url.toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function extractUrls(value) {
  return String(value || "").match(/https?:\/\/[^\s),;\]"']+/g) || [];
}

function normalizeJobDetails(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      Array.isArray(item) ? item.map((entry) => String(entry)).filter(Boolean) : String(item || "")
    ])
  );
}

function validate(app) {
  const missing = ["dateApplied", "source", "jobLink", "company", "role"].filter((field) => !app[field]);
  if (missing.length) throw new Error(`Missing required field(s): ${missing.join(", ")}`);
  const summary = app.jobDetails && Array.isArray(app.jobDetails.summary) ? app.jobDetails.summary : [];
  if (summary.length < 2) {
    console.warn("Warning: jobDetails.summary should include at least 2 role-context paragraphs, ideally 3.");
  }
}

const payload = readJson(inputPath);
const store = fs.existsSync(dataFile) ? readJson(dataFile) : { applications: [] };
if (!Array.isArray(store.applications)) store.applications = [];

const canonicalLink = normalizeJobLink(payload.jobLink);
const index = store.applications.findIndex((app) => normalizeJobLink(app.jobLink) === canonicalLink);
const app = normalizeApplication({ ...payload, jobLink: canonicalLink }, index >= 0 ? store.applications[index] : {});
validate(app);

if (index >= 0) {
  store.applications[index] = app;
  console.log(`Updated ${app.company} - ${app.role}`);
} else {
  store.applications.push(app);
  console.log(`Added ${app.company} - ${app.role}`);
}

writeJson(dataFile, store);
JSON.parse(fs.readFileSync(dataFile, "utf8"));
console.log(`${store.applications.length} application(s) in ${path.relative(root, dataFile)}`);
