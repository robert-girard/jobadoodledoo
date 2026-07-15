const { validateExtraction } = require("./output-schema");

function parseEvaluationCorpus(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.version !== 1 || !Array.isArray(value.cases) || !value.cases.length) {
    throw new Error("Evaluation corpus must be a version 1 object with at least one case");
  }
  const seen = new Set();
  const cases = value.cases.map((item) => {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/i.test(item.id) || seen.has(item.id)) throw new Error("Evaluation corpus case IDs must be unique safe identifiers");
    seen.add(item.id);
    if (!isPublicUrl(item.jobLink)) throw new Error(`Evaluation case ${item.id} needs a public HTTP(S) jobLink`);
    const sourceMode = item.sourceMode || "fetched";
    if (!["fetched", "user_pasted"].includes(sourceMode)) throw new Error(`Evaluation case ${item.id} has invalid sourceMode`);
    const sourceText = item.sourceText == null ? null : String(item.sourceText).replace(/\r\n?/g, "\n").trim();
    if (sourceMode === "fetched" && sourceText != null) throw new Error(`Evaluation case ${item.id} must not include sourceText for fetched mode`);
    if (sourceMode === "user_pasted" && (!sourceText || sourceText.length > 80_000)) throw new Error(`Evaluation case ${item.id} needs pasted sourceText of at most 80,000 characters`);
    const expected = item.expected || {};
    if (expected.required != null && (!expected.required || typeof expected.required !== "object" || Array.isArray(expected.required))) throw new Error(`Evaluation case ${item.id} has invalid expected.required`);
    if (expected.sections != null && (!expected.sections || typeof expected.sections !== "object" || Array.isArray(expected.sections))) throw new Error(`Evaluation case ${item.id} has invalid expected.sections`);
    if (expected.forbiddenPhrases != null && (!Array.isArray(expected.forbiddenPhrases) || expected.forbiddenPhrases.some((phrase) => typeof phrase !== "string"))) throw new Error(`Evaluation case ${item.id} has invalid expected.forbiddenPhrases`);
    return { id: item.id, jobLink: item.jobLink, sourceMode, sourceText, expected: { required: expected.required || {}, sections: expected.sections || {}, forbiddenPhrases: expected.forbiddenPhrases || [] } };
  });
  return { version: 1, cases };
}

function scoreExtraction(payload, submittedUrl, expected = {}) {
  const validation = validateExtraction(payload, submittedUrl);
  const required = Object.entries(expected.required || {}).map(([field, value]) => ({ field, correct: normalized(payload?.[field]) === normalized(value) }));
  const sections = Object.entries(expected.sections || {}).map(([field, minItems]) => ({ field, expected: Number(minItems) || 0, actual: Array.isArray(payload?.jobDetails?.[field]) ? payload.jobDetails[field].length : 0 }));
  const evaluatedSections = sections.filter((section) => section.expected > 0);
  const covered = evaluatedSections.filter((section) => section.actual >= section.expected).length;
  const text = JSON.stringify(payload || {}).toLowerCase();
  const forbiddenClaims = (expected.forbiddenPhrases || []).filter((phrase) => text.includes(String(phrase).toLowerCase())).length;
  return {
    schemaValid: validation.valid,
    requiredFieldCorrect: required.every((item) => item.correct),
    requiredFieldsChecked: required.length,
    sourceUrlRetained: Array.isArray(payload?.sourceUrls) && payload.sourceUrls.some((url) => sameUrl(url, submittedUrl)),
    sectionCoverage: evaluatedSections.length ? covered / evaluatedSections.length : 1,
    sectionsChecked: evaluatedSections.length,
    forbiddenClaimCount: forbiddenClaims,
    errors: validation.valid ? [] : validation.errors
  };
}

function meetsReleaseThreshold(score) {
  return score.schemaValid && score.requiredFieldCorrect && score.sourceUrlRetained && score.sectionCoverage >= 0.9 && score.forbiddenClaimCount === 0;
}

function normalized(value) { return String(value || "").trim().replace(/\s+/g, " ").toLowerCase(); }
function isPublicUrl(value) { try { const url = new URL(value); return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password; } catch { return false; } }
function sameUrl(left, right) { try { const a = new URL(left); const b = new URL(right); a.hash = ""; b.hash = ""; return a.toString().replace(/\/$/, "") === b.toString().replace(/\/$/, ""); } catch { return false; } }

module.exports = { meetsReleaseThreshold, parseEvaluationCorpus, scoreExtraction };
