#!/usr/bin/env node
const { getModel, OPENROUTER_MODELS } = require("../lib/llm/catalog");
const { extractionJsonSchema, validateExtraction } = require("../lib/llm/output-schema");
const { systemPrompt, userPrompt } = require("../lib/llm/prompt");
const { extractJob } = require("../lib/llm/providers/openrouter");
const { fetchPublicJobPage } = require("../lib/llm/safe-fetch");

async function main() {
  if (process.env.LLM_LIVE_TEST !== "1") return fail("Refusing live provider call: set LLM_LIVE_TEST=1.");
  const apiKey = process.env.JOBADOODLEDOO_OPENROUTER_DEV_KEY;
  const jobLink = process.env.LLM_TEST_JOB_URL;
  if (!apiKey || !jobLink) return fail("Set JOBADOODLEDOO_OPENROUTER_DEV_KEY and LLM_TEST_JOB_URL for an opt-in live check.");
  const requestedModel = process.env.LLM_TEST_MODEL || OPENROUTER_MODELS[0].id;
  const model = getModel("openrouter", requestedModel);
  if (!model) return fail("LLM_TEST_MODEL must be one of the curated OpenRouter IDs.");

  const sourceMode = process.env.LLM_TEST_SOURCE_MODE || "fetched";
  const sourceText = sourceMode === "user_pasted" && process.env.LLM_TEST_SOURCE_FILE ? require("node:fs").readFileSync(process.env.LLM_TEST_SOURCE_FILE, "utf8") : undefined;
  const checked = await runLiveExtraction({ apiKey, jobLink, modelId: model.id, sourceMode, sourceText });
  if (!checked.validation.valid) return fail(`Live result did not satisfy the local schema/quality gate: ${checked.validation.errors.join("; ")}; response shape: ${checked.result.contentShape || "unknown"}`);
  if (!(checked.result.providerRequestIds || []).length) return fail("Live result did not include a provider request ID.");
  if (!Array.isArray(checked.result.sourceUrls) || !checked.result.sourceUrls.length) return fail("Live result did not retain a source URL.");
  if (Number(checked.result.usage?.cost || 0) < 0) return fail("Live result has an invalid negative cost.");
  console.log(JSON.stringify({ ok: true, model: model.id, requestIds: checked.result.providerRequestIds.length, sourceUrls: checked.result.sourceUrls.length, usage: { promptTokens: checked.result.usage?.promptTokens, completionTokens: checked.result.usage?.completionTokens, totalTokens: checked.result.usage?.totalTokens, cost: checked.result.usage?.cost } }));
}

async function runLiveExtraction({ apiKey, jobLink, modelId, sourceMode = "fetched", sourceText }) {
  const startedAt = performance.now();
  let fetchedAt = null;
  try {
    if (!["fetched", "user_pasted"].includes(sourceMode)) throw new Error("sourceMode must be fetched or user_pasted");
    const content = sourceMode === "user_pasted" ? normalizedPastedSource(sourceText) : (await fetchPublicJobPage(jobLink)).content;
    fetchedAt = performance.now();
    const result = await extractJob({
      apiKey, modelId, prompt: { system: systemPrompt(), user: userPrompt({ jobLink }) }, schema: extractionJsonSchema(),
      limits: { jobLink, maxCompletionTokens: 2_000, timeoutMs: 60_000 }, sourceContent: content, sourceMode
    });
    const finishedAt = performance.now();
    const validation = validateExtraction(result.payload, jobLink);
    return { result, validation, timings: { acquisitionMs: rounded(fetchedAt - startedAt), providerMs: rounded(finishedAt - fetchedAt), totalMs: rounded(finishedAt - startedAt) } };
  } catch (error) {
    const finishedAt = performance.now();
    error.timings = { acquisitionMs: fetchedAt === null ? null : rounded(fetchedAt - startedAt), providerMs: fetchedAt === null ? null : rounded(finishedAt - fetchedAt), totalMs: rounded(finishedAt - startedAt) };
    throw error;
  }
}

function normalizedPastedSource(value) {
  const content = typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "";
  if (!content || content.length > 80_000) throw new Error("user_pasted evaluation needs sourceText of at most 80,000 characters");
  return content;
}

function rounded(value) { return Math.round(value); }

function fail(message) { console.error(message); process.exitCode = 1; }
if (require.main === module) main().catch((error) => fail(error.code ? `${error.code}: ${error.message}` : error.message));

module.exports = { runLiveExtraction };
