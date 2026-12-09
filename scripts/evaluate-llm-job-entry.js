#!/usr/bin/env node
const fs = require("node:fs");
const { OPENROUTER_MODELS } = require("../lib/llm/catalog");
const { meetsReleaseThreshold, parseEvaluationCorpus, scoreExtraction } = require("../lib/llm/evaluation");
const { PROMPT_VERSION } = require("../lib/llm/prompt");
const { runLiveExtraction } = require("./test-llm-job-entry-live");
const { createCliTelemetry } = require("../lib/llm/cli-tracing");

async function main() {
  if (process.env.LLM_LIVE_TEST !== "1") return fail("Refusing evaluation: set LLM_LIVE_TEST=1.");
  if (!process.env.JOBADOODLEDOO_OPENROUTER_DEV_KEY) return fail("Set JOBADOODLEDOO_OPENROUTER_DEV_KEY.");
  const { corpus, releaseEvaluation } = loadCorpus();
  const results = [];
  const telemetry = createCliTelemetry(process.env.LANGFUSE_TRACING_ENVIRONMENT || "evaluation");
  try {
  const includeDisabled = process.env.LLM_EVALUATION_INCLUDE_DISABLED === "1";
  const models = OPENROUTER_MODELS.filter((model) => includeDisabled || model.available);
  for (const model of models) {
    for (const item of corpus.cases) {
      try {
        const checked = await runLiveExtraction({ apiKey: process.env.JOBADOODLEDOO_OPENROUTER_DEV_KEY, jobLink: item.jobLink, modelId: model.id, sourceMode: item.sourceMode, sourceText: item.sourceText, telemetry });
        const score = scoreExtraction(checked.result.payload, item.jobLink, item.expected);
        results.push(redactedResult(model.id, item.id, item.sourceMode, checked.result, score, checked.timings));
      } catch (error) {
        results.push({ model: model.id, caseId: item.id, sourceMode: item.sourceMode, ok: false, errorCode: error.code || "PROVIDER_UNAVAILABLE", timings: error.timings || null, requestCount: 1, repairRequestCount: 0 });
      }
      writeResult({ results, includeDisabled, releaseEvaluation, promptVersion: PROMPT_VERSION });
    }
  }
  const contractOk = results.length > 0 && results.every((result) => result.ok);
  const releaseReady = releaseEvaluation && contractOk;
  const report = { contractOk, releaseEvaluation, releaseReady, includeDisabled, promptVersion: PROMPT_VERSION, threshold: "schema, required fields, retained URL, >=90% checked section coverage, zero forbidden claims", results };
  writeResult(report);
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = contractOk ? 0 : 1;
  } finally { try { await telemetry?.shutdown?.(); } catch { /* trace export must not change evaluation results */ } }
}

function loadCorpus() {
  const filename = process.env.LLM_EVALUATION_CORPUS;
  if (filename) return { corpus: parseEvaluationCorpus(JSON.parse(fs.readFileSync(filename, "utf8"))), releaseEvaluation: true };
  if (!process.env.LLM_TEST_JOB_URL) throw new Error("Set LLM_EVALUATION_CORPUS to a private version-1 corpus, or LLM_TEST_JOB_URL for a one-case contract-only evaluation.");
  return { corpus: parseEvaluationCorpus({ version: 1, cases: [{ id: "single-contract", jobLink: process.env.LLM_TEST_JOB_URL, expected: {} }] }), releaseEvaluation: false };
}

function redactedResult(model, caseId, sourceMode, result, score, timings) {
  return {
    model, caseId, sourceMode, ok: meetsReleaseThreshold(score), schemaValid: score.schemaValid, requiredFieldCorrect: score.requiredFieldCorrect,
    requiredFieldsChecked: score.requiredFieldsChecked, sourceUrlRetained: score.sourceUrlRetained,
    sectionCoverage: score.sectionCoverage, sectionsChecked: score.sectionsChecked, forbiddenClaimCount: score.forbiddenClaimCount,
    usage: { promptTokens: result.usage?.promptTokens, completionTokens: result.usage?.completionTokens, totalTokens: result.usage?.totalTokens, cost: result.usage?.cost },
    timings, requestCount: Math.max(1, (result.providerRequestIds || []).length), repairRequestCount: 0
  };
}

function writeResult(report) {
  const filename = process.env.LLM_EVALUATION_OUTPUT;
  if (!filename) return;
  fs.mkdirSync(require("node:path").dirname(filename), { recursive: true });
  fs.writeFileSync(filename, `${JSON.stringify({ generatedAt: new Date().toISOString(), ...report }, null, 2)}\n`, { mode: 0o600 });
}

function fail(message) { console.error(message); process.exitCode = 1; }
main().catch((error) => fail(error.message));

module.exports = { loadCorpus, redactedResult, writeResult };
