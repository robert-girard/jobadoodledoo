#!/usr/bin/env node
const { readFileSync } = require("node:fs");
const { getModel, OPENROUTER_MODELS } = require("../lib/llm/catalog");
const { extractionJsonSchema, validateExtraction } = require("../lib/llm/output-schema");
const { systemPrompt, userPrompt } = require("../lib/llm/prompt");
const openrouter = require("../lib/llm/providers/openrouter");
const openai = require("../lib/llm/providers/openai");
const { fetchPublicJobPage } = require("../lib/llm/safe-fetch");
const { createCliTelemetry, startCliRun, finishCliRun, scopeCliTelemetry } = require("../lib/llm/cli-tracing");

const liveProviders = new Map([
  ["openrouter", { extractJob: openrouter.extractJob, keyEnv: "JOBADOODLEDOO_OPENROUTER_DEV_KEY", defaultModel: OPENROUTER_MODELS[0].id }],
  ["openai", { extractJob: openai.extractJob, keyEnv: "JOBADOODLEDOO_OPENAI_DEV_KEY", defaultModel: "gpt-6-luna" }]
]);

async function main() {
  if (process.env.LLM_LIVE_TEST !== "1") return fail("Refusing live provider call: set LLM_LIVE_TEST=1.");
  const providerId = process.env.LLM_TEST_PROVIDER || "openrouter";
  const provider = liveProviders.get(providerId);
  if (!provider) return fail("LLM_TEST_PROVIDER must be openai or openrouter.");
  const apiKey = process.env[provider.keyEnv];
  const jobLink = process.env.LLM_TEST_JOB_URL;
  if (!apiKey || !jobLink) return fail(`Set ${provider.keyEnv} and LLM_TEST_JOB_URL for an opt-in live check.`);
  const requestedModel = process.env.LLM_TEST_MODEL || provider.defaultModel;
  const model = getModel(providerId, requestedModel);
  if (!model) return fail(`LLM_TEST_MODEL must be one of the curated ${providerId} IDs.`);

  const sourceMode = process.env.LLM_TEST_SOURCE_MODE || "fetched";
  if (!["fetched", "user_pasted"].includes(sourceMode)) return fail("LLM_TEST_SOURCE_MODE must be fetched or user_pasted.");
  if (sourceMode === "user_pasted" && !process.env.LLM_TEST_SOURCE_FILE) return fail("Set LLM_TEST_SOURCE_FILE for a pasted-source check.");
  const sourceText = sourceMode === "user_pasted" ? readFileSync(process.env.LLM_TEST_SOURCE_FILE, "utf8") : undefined;
  const telemetry = createCliTelemetry(process.env.LANGFUSE_TRACING_ENVIRONMENT || "ci-smoke");
  let checked;
  try { checked = await runLiveExtraction({ apiKey, jobLink, modelId: model.id, providerId, sourceMode, sourceText, telemetry }); }
  finally { try { await telemetry?.shutdown?.(); } catch { /* trace export must not change live result */ } }
  if (!checked.validation.valid) return fail(`Live result did not satisfy the local schema/quality gate (${checked.validation.errors.length} errors).`);
  if (!(checked.result.providerRequestIds || []).length) return fail("Live result did not include a provider request ID.");
  if (!Array.isArray(checked.result.sourceUrls) || !checked.result.sourceUrls.length) return fail("Live result did not retain a source URL.");
  if (Number(checked.result.usage?.cost || 0) < 0) return fail("Live result has an invalid negative cost.");
  console.log(JSON.stringify({ ok: true, provider: providerId, model: model.id, requestIds: checked.result.providerRequestIds.length, sourceUrls: checked.result.sourceUrls.length, usage: { promptTokens: checked.result.usage?.promptTokens, completionTokens: checked.result.usage?.completionTokens, totalTokens: checked.result.usage?.totalTokens, cost: checked.result.usage?.cost, costIsEstimated: checked.result.usage?.costIsEstimated === true } }));
}

async function runLiveExtraction({ apiKey, jobLink, modelId, providerId = "openrouter", sourceMode = "fetched", sourceText, telemetry }) {
  const startedAt = performance.now();
  let fetchedAt = null;
  const trace = startCliRun(telemetry, { sourceMode, provider: providerId, model: modelId, promptVersion: require("../lib/llm/prompt").PROMPT_VERSION });
  const runTelemetry = scopeCliTelemetry(telemetry, { ...trace, sourceMode, provider: providerId, model: modelId, promptVersion: require("../lib/llm/prompt").PROMPT_VERSION });
  try {
    const provider = liveProviders.get(providerId);
    if (!provider) throw new Error("Unknown live-check provider");
    if (!["fetched", "user_pasted"].includes(sourceMode)) throw new Error("sourceMode must be fetched or user_pasted");
    let content;
    if (sourceMode === "user_pasted") content = normalizedPastedSource(sourceText);
    else {
      let sourceSpan;
      try { sourceSpan = runTelemetry?.startSpan?.("llm.source", { parent: trace.root, attributes: { "langfuse.observation.type": "retriever" } }); } catch {}
      try {
        content = (await fetchPublicJobPage(jobLink)).content;
        try { sourceSpan?.setAttribute?.("jobadoodledoo.result", "ok"); sourceSpan?.setStatus?.({ code: 1 }); } catch {}
      } catch (error) {
        try { sourceSpan?.setAttribute?.("jobadoodledoo.result", "error"); sourceSpan?.setStatus?.({ code: 2, message: "source retrieval failed" }); } catch {}
        throw error;
      } finally { try { sourceSpan?.end?.(); } catch {} }
    }
    fetchedAt = performance.now();
    const result = await provider.extractJob({
      apiKey, modelId, prompt: { system: systemPrompt(), user: userPrompt({ jobLink }) }, schema: extractionJsonSchema(),
      limits: { jobLink, maxCompletionTokens: 2_000, timeoutMs: 60_000 }, sourceContent: content, sourceMode, telemetry: runTelemetry, parentSpan: trace.root, attempt: "initial"
    });
    const finishedAt = performance.now();
    const validation = validateExtraction(result.payload, jobLink);
    finishCliRun(trace.root, validation.valid ? "succeeded" : "failed", validation.valid ? "" : "validate");
    return { result, validation, timings: { acquisitionMs: rounded(fetchedAt - startedAt), providerMs: rounded(finishedAt - fetchedAt), totalMs: rounded(finishedAt - startedAt) } };
  } catch (error) {
    finishCliRun(trace.root, "failed", fetchedAt === null ? "source" : "provider");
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
if (require.main === module) main().catch((error) => {
  const code = typeof error.code === "string" && /^[A-Z_]{3,64}$/.test(error.code) ? ` (${error.code})` : "";
  fail(`Live provider check failed${code}.`);
});

module.exports = { runLiveExtraction };
