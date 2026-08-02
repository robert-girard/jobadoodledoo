const DETAIL_KEYS = Object.freeze([
  "summary", "responsibilities", "requiredQualifications", "preferredQualifications", "educationExperience",
  "benefits", "compensation", "workMode", "hiringNotes", "sourceNotes"
]);
const STRING_KEYS = Object.freeze(["source", "jobLink", "company", "companySite", "role", "salary", "workMode", "officeFrequency", "jobDescription", "notes"]);
const MAX_STRING_LENGTH = 8000;
const MAX_ARRAY_ITEMS = 40;
const MAX_ARRAY_ITEM_LENGTH = 2000;

function extractionJsonSchema() {
  const string = { type: "string", maxLength: MAX_STRING_LENGTH };
  const list = { type: "array", maxItems: MAX_ARRAY_ITEMS, items: { type: "string", maxLength: MAX_ARRAY_ITEM_LENGTH } };
  const descriptions = { source: "Named listing source.", jobLink: "Canonical matching job-posting URL.", company: "Hiring company named by the source.", companySite: "Confirmed company website or empty string.", role: "Source-grounded job title.", salary: "Published salary or compensation text, or empty string.", workMode: "Source-supported work arrangement; unknown when absent.", officeFrequency: "Explicit office attendance cadence, or empty string.", jobDescription: "Concise source-grounded job description.", notes: "Only extraction caveats or ambiguity." };
  return {
    name: "job_entry_extraction",
    strict: true,
    schema: {
      type: "object", additionalProperties: false,
      required: [...STRING_KEYS, "sourceUrls", "jobDetails", "warnings"],
      properties: {
        ...Object.fromEntries(STRING_KEYS.map((key) => [key, key === "workMode" ? { type: "string", enum: ["remote", "hybrid", "onsite", "unknown"], description: descriptions[key] } : { ...string, description: descriptions[key] }])),
        sourceUrls: { type: "array", maxItems: MAX_ARRAY_ITEMS, description: "Submitted URL plus confirmed matching source URLs.", items: { type: "string", maxLength: 2048 } },
        jobDetails: { type: "object", additionalProperties: false, required: DETAIL_KEYS, properties: Object.fromEntries(DETAIL_KEYS.map((key) => [key, { ...list, description: `Source-grounded ${key} entries.` }])) },
        warnings: { ...list, description: "Safe extraction warnings for the user." }
      }
    }
  };
}

function validateExtraction(payload, submittedUrl) {
  try {
    return validateExtractionUnsafe(payload, submittedUrl);
  } catch {
    return { valid: false, errors: ["Extraction contains invalid field values"] };
  }
}

function validateExtractionUnsafe(payload, submittedUrl) {
  const errors = [];
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { valid: false, errors: ["Extraction must be an object"] };
  const expected = new Set([...STRING_KEYS, "sourceUrls", "jobDetails", "warnings"]);
  for (const key of Object.keys(payload)) if (!expected.has(key)) errors.push(`Unexpected property: ${key}`);
  for (const key of STRING_KEYS) {
    if (typeof payload[key] !== "string") errors.push(`${key} must be a string`);
    else if (payload[key].length > MAX_STRING_LENGTH) errors.push(`${key} is too long`);
  }
  if (!["remote", "hybrid", "onsite", "unknown"].includes(payload.workMode)) errors.push("workMode is invalid");
  validateStringArray(payload.sourceUrls, "sourceUrls", errors, 2048);
  validateStringArray(payload.warnings, "warnings", errors);
  if (!payload.jobDetails || typeof payload.jobDetails !== "object" || Array.isArray(payload.jobDetails)) errors.push("jobDetails must be an object");
  else {
    for (const key of Object.keys(payload.jobDetails)) if (!DETAIL_KEYS.includes(key)) errors.push(`Unexpected jobDetails property: ${key}`);
    for (const key of DETAIL_KEYS) validateStringArray(payload.jobDetails[key], `jobDetails.${key}`, errors);
  }
  for (const key of ["source", "jobLink", "company", "role"]) if (!String(payload[key] || "").trim()) errors.push(`${key} is required`);
  for (const url of [payload.jobLink, ...(Array.isArray(payload.sourceUrls) ? payload.sourceUrls : [])]) if (!isHttpUrl(url)) errors.push(`Invalid source URL: ${url}`);
  if (submittedUrl && !(Array.isArray(payload.sourceUrls) && payload.sourceUrls.some((url) => normalizeUrl(url) === normalizeUrl(submittedUrl)))) errors.push("sourceUrls must include submitted URL");
  const summary = Array.isArray(payload.jobDetails?.summary) ? payload.jobDetails.summary : [];
  const normalizedSummary = summary.filter((value) => typeof value === "string").map((value) => value.trim().toLowerCase()).filter(Boolean);
  if (normalizedSummary.length < 2 || new Set(normalizedSummary).size < 2) errors.push("summary must contain two distinct paragraphs");
  if (!(payload.jobDetails?.sourceNotes || []).length) errors.push("jobDetails.sourceNotes must identify sources used");
  return { valid: errors.length === 0, errors };
}

function validateStringArray(value, name, errors, maxLength = MAX_ARRAY_ITEM_LENGTH) {
  if (!Array.isArray(value)) return errors.push(`${name} must be an array`);
  if (value.length > MAX_ARRAY_ITEMS) errors.push(`${name} has too many items`);
  for (const item of value) if (typeof item !== "string" || item.length > maxLength) errors.push(`${name} contains an invalid item`);
}
function isHttpUrl(value) { try { const url = new URL(value); return url.protocol === "https:" || url.protocol === "http:"; } catch { return false; } }
function normalizeUrl(value) { try { const url = new URL(value); url.hash = ""; return url.toString().replace(/\/$/, ""); } catch { return String(value); } }

module.exports = { DETAIL_KEYS, extractionJsonSchema, validateExtraction };
