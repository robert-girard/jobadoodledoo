const crypto = require("crypto");

function normalizeApplication(input, existing = {}) {
  const now = new Date().toISOString();
  const workMode = ["remote", "hybrid", "onsite", "unknown"].includes(input.workMode)
    ? input.workMode
    : "unknown";
  const status = ["applied", "interviewing", "offer", "rejected", "withdrawn"].includes(input.status)
    ? input.status
    : "applied";

  return {
    id: existing.id || crypto.randomUUID(),
    dateApplied: String(input.dateApplied || existing.dateApplied || new Date().toISOString().slice(0, 10)),
    source: String(input.source || existing.source || ""),
    jobLink: String(input.jobLink || existing.jobLink || ""),
    sourceUrls: normalizeSourceUrls(input, existing),
    company: String(input.company || existing.company || "").trim(),
    companySite: String(input.companySite || existing.companySite || ""),
    role: String(input.role || existing.role || "").trim(),
    salary: String(input.salary || existing.salary || ""),
    workMode,
    officeFrequency: String(input.officeFrequency || existing.officeFrequency || ""),
    jobDescription: String(input.jobDescription || existing.jobDescription || ""),
    resumeUsed: String(input.resumeUsed || existing.resumeUsed || ""),
    coverLetterSubmitted: Boolean(input.coverLetterSubmitted ?? existing.coverLetterSubmitted ?? false),
    coverLetterNotes: String(input.coverLetterNotes || existing.coverLetterNotes || ""),
    status,
    notes: String(input.notes || existing.notes || ""),
    jobDetails: normalizeJobDetails(input.jobDetails ?? existing.jobDetails ?? {}),
    createdAt: existing.createdAt || now,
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
  return uniqueUrls(urls);
}

function uniqueUrls(values) {
  const seen = new Set();
  const urls = [];
  for (const value of values) {
    const url = String(value || "").trim();
    if (!url) continue;
    const key = normalizeUrlForMatch(url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    urls.push(url);
  }
  return urls;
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

function normalizeUrlForMatch(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const linkedIn = raw.match(/linkedin\.com\/jobs\/view\/(?:[^/?#]*-)?(\d+)/i);
  if (linkedIn) return `linkedin:jobs:${linkedIn[1]}`;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    const pathname = url.pathname.replace(/\/+$/, "");
    return `${host}${pathname}`.toLowerCase();
  } catch {
    return raw.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
  }
}

function extractUrls(value) {
  return String(value || "").match(/https?:\/\/[^\s),;\]"']+/g) || [];
}

function applicationMatchUrls(app) {
  const urls = [
    app.jobLink,
    ...(Array.isArray(app.sourceUrls) ? app.sourceUrls : []),
    ...extractUrls(app.notes),
    ...extractUrls(app.jobDescription)
  ];
  const details = app.jobDetails && typeof app.jobDetails === "object" ? app.jobDetails : {};
  for (const value of Object.values(details)) {
    if (Array.isArray(value)) {
      value.forEach((item) => urls.push(...extractUrls(item)));
    } else {
      urls.push(...extractUrls(value));
    }
  }
  return new Set(urls.map(normalizeUrlForMatch).filter(Boolean));
}

function validateApplication(app) {
  const missing = [];
  if (!app.dateApplied) missing.push("dateApplied");
  if (!app.source) missing.push("source");
  if (!app.jobLink) missing.push("jobLink");
  if (!app.company) missing.push("company");
  if (!app.role) missing.push("role");
  if (missing.length) {
    const err = new Error(`Missing required fields: ${missing.join(", ")}`);
    err.status = 400;
    throw err;
  }
}

module.exports = {
  normalizeApplication,
  normalizeSourceUrls,
  normalizeJobDetails,
  normalizeUrlForMatch,
  extractUrls,
  applicationMatchUrls,
  validateApplication
};
