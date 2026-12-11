const { decryptCredential, decryptRunSourceText, encryptRunSourceText, encryptionKeyFromEnv } = require("./credential-crypto");
const crypto = require("crypto");
const { getModel } = require("./catalog");
const { availability, normalizeLlmSettings } = require("./settings-service");
const { extractionJsonSchema, validateExtraction } = require("./output-schema");
const { PROMPT_VERSION, systemPrompt, userPrompt } = require("./prompt");
const { extractJob, validateCredential } = require("./providers/openrouter");
const openaiProvider = require("./providers/openai");
const { fetchPublicJobPage } = require("./safe-fetch");
const { normalizeUrlForMatch, validateApplication } = require("../application-utils");
const { createApplicationForUser } = require("../application-service");

const MAX_PASTED_SOURCE_CHARS = 80_000;

function decimalToNanos(value) {
  const raw = String(value ?? "0").trim();
  if (!/^\d+(?:\.\d+)?$/.test(raw)) throw new Error("Provider cost is not a non-negative decimal");
  const [whole, fraction = ""] = raw.split(".");
  if (fraction.length > 9) throw new Error("Provider cost has more than nine decimal places");
  const nanos = BigInt(whole) * 1_000_000_000n + BigInt((fraction + "000000000").slice(0, 9));
  if (nanos > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Provider cost exceeds supported precision");
  return Number(nanos);
}

function nanosToDecimal(nanos) {
  const value = BigInt(nanos || 0);
  const whole = value / 1_000_000_000n;
  const fraction = (value % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function createRunService({ database, provider, providers = { openrouter: { extractJob, validateCredential }, openai: openaiProvider }, pageFetcher = fetchPublicJobPage, env = process.env, schedule = setImmediate, runLogger = () => {}, setTimer = setTimeout, clearTimer = clearTimeout, telemetry }) {
  const maxConcurrency = configuredConcurrency(env.LLM_JOB_ENTRY_CONCURRENCY);
  let activeWorkers = 0;
  const enqueue = (input) => {
    const { userId, jobLink, dateApplied, status, idempotencyKey } = input;
    const sourceMode = input.sourceMode || "fetched";
    assertUrl(jobLink);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateApplied)) throw clientError("dateApplied must be YYYY-MM-DD");
    if (!["applied", "interviewing", "offer", "rejected", "withdrawn"].includes(status)) throw clientError("Invalid status");
    if (!/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(idempotencyKey)) throw clientError("idempotencyKey must be a UUID");
    if (!['fetched', 'user_pasted'].includes(sourceMode)) throw clientError("Invalid sourceMode");
    const sourceText = validateSourceInput(input, sourceMode);
    const existingRun = database.getLlmRunByIdempotencyKey(database.db, userId, idempotencyKey);
    if (existingRun) return { run: existingRun, created: false };
    const canonicalUrl = normalizeUrlForMatch(jobLink);
    const existingApplication = database.findApplicationByNormalizedUrl(database.db, userId, canonicalUrl);
    const settings = normalizeLlmSettings(database.getUserSettings(database.db, userId));
    const credential = database.getProviderCredential(database.db, userId, settings.activeProvider || "openrouter");
    const encryptionAvailable = safelyHasEncryptionKey(env);
    const ready = availability(settings, credential, encryptionAvailable);
    if (!ready.available) {
      const error = clientError("LLM-assisted entry is not configured");
      error.code = "CONFIGURATION_INCOMPLETE";
      error.reasons = ready.reasons;
      throw error;
    }
    const run = database.createLlmRun(database.db, userId, {
      idempotencyKey, submittedUrl: jobLink, canonicalUrl, status: "queued",
      provider: settings.activeProvider, model: settings.activeModel, reasoningEffort: settings.activeReasoningEffort,
      promptVersion: PROMPT_VERSION, dateApplied, applicationStatus: status, sourceMode
    });
    const result = existingApplication
      ? database.transitionLlmRun(database.db, userId, run.id, "duplicate", { applicationId: existingApplication.id, durationMs: 0, warnings: ["An application with this job URL already exists."] })
      : run;
    if (existingApplication) {
      const duplicateTelemetry = scopedTelemetry(telemetry, { runId: run.id, sourceMode, provider: run.provider, model: run.model, promptVersion: run.promptVersion });
      const duplicateSpan = startSpan(duplicateTelemetry, "llm.job_entry", { attributes: {
        "langfuse.observation.type": "chain",
        "langfuse.observation.input": JSON.stringify({ sourceMode, provider: run.provider, model: run.model, promptVersion: run.promptVersion }),
        "langfuse.observation.metadata.sourceMode": sourceMode
      } });
      endSpan(duplicateSpan, { "langfuse.observation.output": JSON.stringify({ status: "duplicate", result: "application_already_exists" }), "langfuse.observation.metadata.outcome": "duplicate", "langfuse.observation.metadata.failure_stage": "", "jobadoodledoo.outcome": "duplicate" });
    }
    if (!existingApplication) {
      if (sourceMode === "user_pasted") {
        const key = encryptionKeyFromEnv(env);
        database.saveLlmRunSource(database.db, userId, run.id, encryptRunSourceText(sourceText, { userId, runId: run.id, key }));
      }
      scheduleProcess();
    }
    return { run: result, created: true };
  };

  const scheduleProcess = () => {
    while (activeWorkers < maxConcurrency) {
      activeWorkers += 1;
      schedule(async () => {
        try { while (await processOne()) {} } finally { activeWorkers -= 1; }
      });
    }
  };

  const recover = () => {
    const recovered = database.recoverLlmRuns(database.db);
    database.deleteLlmRunSourcesForTerminalRuns(database.db);
    scheduleProcess();
    return recovered;
  };

  const processOne = async () => {
    const run = database.claimNextLlmRun(database.db);
    if (!run) return false;
    const startedAt = Date.now();
    const runTelemetry = scopedTelemetry(telemetry, { runId: run.id, sourceMode: run.sourceMode, provider: run.provider, model: run.model, promptVersion: run.promptVersion });
    const rootSpan = startSpan(runTelemetry, "llm.job_entry", { attributes: {
      "langfuse.observation.type": "chain",
      "langfuse.observation.input": JSON.stringify({ sourceMode: run.sourceMode, provider: run.provider, model: run.model, promptVersion: run.promptVersion }),
      "langfuse.observation.metadata.sourceMode": run.sourceMode
    } });
    const settings = normalizeLlmSettings(database.getUserSettings(database.db, run.userId));
    const activeProvider = provider || providers[run.provider];
    const controller = new AbortController();
    const timeout = setTimer(() => controller.abort(codedError("RUN_TIMEOUT", `Job entry extraction exceeded its ${settings.maxRunDurationSeconds}-second limit`)), settings.maxRunDurationSeconds * 1000);
    let failureKind = null;
    let failureStage = "credential";
    try {
      const credential = database.getProviderCredential(database.db, run.userId, run.provider);
      const costBudgetNanos = decimalToNanos(settings.maxRunCostUsd);
      const key = encryptionKeyFromEnv(env);
      if (!credential || !key) throw codedError("CONFIGURATION_INCOMPLETE", "LLM configuration is incomplete");
      const apiKey = await withSpan(runTelemetry, rootSpan, "llm.credential", async () => decryptCredential(credential.encrypted_api_key, { userId: run.userId, provider: run.provider, key }));
      if (!activeProvider) throw codedError("PROVIDER_MISSING", "The selected LLM provider is unavailable");
      if (typeof activeProvider.validateCredential === "function") {
        failureStage = "credential_validation";
        await withSpan(runTelemetry, rootSpan, "llm.credential_validation", () => activeProvider.validateCredential({ apiKey, signal: controller.signal }));
      }
      failureStage = run.sourceMode === "user_pasted" ? "source" : "fetch";
      const sourceContent = await withSpan(runTelemetry, rootSpan, "llm.source", async () => run.sourceMode === "user_pasted"
        ? readPastedSource(database, run, key)
        : (await pageFetcher(run.submittedUrl, { signal: controller.signal })).content, run.sourceMode === "fetched" ? "retriever" : "span");
      failureStage = "extract";
      throwIfAborted(controller.signal);
      let result = await activeProvider.extractJob({
        apiKey, modelId: run.model, jobLink: run.submittedUrl,
        reasoningEffort: supportedReasoningEffort(run),
        prompt: { system: systemPrompt(), user: userPrompt({ jobLink: run.submittedUrl }) }, schema: extractionJsonSchema(),
        limits: { jobLink: run.submittedUrl, timeoutMs: remainingMs(startedAt, settings.maxRunDurationSeconds) }, sourceContent, sourceMode: run.sourceMode, signal: controller.signal, telemetry: runTelemetry, parentSpan: rootSpan, attempt: "initial"
      });
      failureStage = "validate";
      let check;
      try {
        check = await withSpan(runTelemetry, rootSpan, "llm.validate", async () => validateExtraction(result?.payload, run.submittedUrl));
      } catch (error) {
        throw Object.assign(codedError("OUTPUT_INVALID", "The provider returned an invalid extraction"), {
          runPatch: usagePatch(result || {}, result?.usage?.cost == null ? 0 : safeDecimalToNanos(result.usage.cost))
        });
      }
      if (!check.valid) {
        const firstCostNanos = costToNanos(result.usage?.cost);
        if (firstCostNanos >= costBudgetNanos) throw Object.assign(codedError("COST_BUDGET_REACHED", "The run reached its cost budget before validation could be repaired"), { runPatch: usagePatch(result, firstCostNanos) });
        let repaired;
        try {
          repaired = await activeProvider.extractJob({
            apiKey, modelId: run.model, jobLink: run.submittedUrl,
            reasoningEffort: supportedReasoningEffort(run),
            prompt: { system: systemPrompt(), user: userPrompt({ jobLink: run.submittedUrl }) }, schema: extractionJsonSchema(),
          limits: { jobLink: run.submittedUrl, timeoutMs: remainingMs(startedAt, settings.maxRunDurationSeconds) }, sourceContent, sourceMode: run.sourceMode, repairErrors: check.errors, signal: controller.signal, telemetry: runTelemetry, parentSpan: rootSpan, attempt: "repair"
          });
        } catch (error) {
          error.runPatch = error.runPatch
            ? combineRunPatches(usagePatch(result, costToNanos(result.usage?.cost)), error.runPatch)
            : usagePatch(result, costToNanos(result.usage?.cost));
          throw error;
        }
        result = combineResults(result, repaired);
        check = await withSpan(runTelemetry, rootSpan, "llm.validate", async () => validateExtraction(result?.payload, run.submittedUrl));
      }
      const costAmountNanos = costToNanos(result.usage?.cost);
      throwIfAborted(controller.signal);
      const patch = usagePatch(result, costAmountNanos);
      if (costAmountNanos > costBudgetNanos) throw Object.assign(codedError("COST_BUDGET_EXCEEDED", "The run exceeded its configured cost budget"), { runPatch: patch });
      if (!check.valid) throw Object.assign(codedError("OUTPUT_INVALID", "The model returned incomplete job data"), { runPatch: { ...patch, warnings: [...(result.warnings || []), ...check.errors] } });
      failureStage = "write";
      if (run.sourceMode === "user_pasted") addPastedSourceProvenance(result);
      const application = await withSpan(runTelemetry, rootSpan, "llm.application_write", async () => writeGeneratedApplication(database, run, result.payload, patch));
      if (!application.created) {
        database.transitionLlmRun(database.db, run.userId, run.id, "duplicate", { ...patch, durationMs: elapsedMs(startedAt), applicationId: application.application.id, warnings: [...(result.warnings || []), "An application with this job URL was created while this run was processing."] });
      } else {
        database.transitionLlmRun(database.db, run.userId, run.id, "succeeded", { ...patch, durationMs: elapsedMs(startedAt), applicationId: application.application.id, warnings: result.warnings || [] });
      }
    } catch (error) {
      failureKind = safeFailureKind(error);
      const current = database.getLlmRun(database.db, run.userId, run.id);
      if (current?.status === "running") {
        const patch = error.runPatch || {};
        const errorCode = error.code || `${String(failureStage || "processing").toUpperCase()}_FAILED`;
        database.transitionLlmRun(database.db, run.userId, run.id, "failed", { ...patch, durationMs: elapsedMs(startedAt), failureStage, errorCode, errorMessage: safeMessage(error, failureStage) });
      }
    } finally {
      clearTimer(timeout);
      const finalRun = database.getLlmRun(database.db, run.userId, run.id);
      const outcome = finalRun?.status || "unknown";
      const safeErrorCode = /^[A-Z][A-Z0-9_]{0,63}$/.test(String(finalRun?.errorCode || "")) ? finalRun.errorCode : undefined;
      const result = outcome === "succeeded" ? "application_created" : outcome === "duplicate" ? "application_already_exists" : undefined;
      endSpan(rootSpan, { "langfuse.observation.output": JSON.stringify({ status: outcome, ...(result ? { result } : {}), ...(failureKind ? { failureStage, ...(safeErrorCode ? { errorCode: safeErrorCode } : {}) } : {}) }), "jobadoodledoo.outcome": outcome, "jobadoodledoo.failure_stage": failureKind ? failureStage : "", "langfuse.observation.metadata.outcome": outcome, "langfuse.observation.metadata.failure_stage": failureKind ? failureStage : "" }, failureKind);
      if (["succeeded", "failed", "duplicate"].includes(finalRun?.status)) {
        database.deleteLlmRunSource(database.db, run.userId, run.id);
      }
      try { runLogger(runLogEvent(finalRun || run, Date.now() - startedAt, failureKind, failureKind ? failureStage : null)); } catch { /* logging never changes run outcome */ }
    }
    return true;
  };

  return { enqueue, processOne, scheduleProcess, recover };
}

function scopedTelemetry(telemetry, run) {
  if (!telemetry?.startSpan || telemetry.enabled === false) return undefined;
  return {
    startSpan(name, options = {}) {
      const attributes = { ...(options.attributes || {}),
        "langfuse.trace.name": "job-entry",
        "langfuse.trace.metadata.runId": run.runId,
        "langfuse.trace.metadata.promptVersion": run.promptVersion,
        "langfuse.trace.metadata.sourceMode": run.sourceMode,
        "langfuse.trace.metadata.provider": run.provider,
        "langfuse.trace.metadata.model": run.model };
      try { return telemetry.startSpan(name, { ...options, attributes }); } catch { return undefined; }
    }
  };
}
function startSpan(telemetry, name, options) { try { return telemetry?.startSpan?.(name, options) || undefined; } catch { return undefined; } }
async function withSpan(telemetry, parent, name, fn, observationType = "span") {
  const span = startSpan(telemetry, name, { parent, attributes: { "langfuse.observation.type": observationType } });
  try { const result = await fn(); const valid = name === "llm.validate" ? result?.valid !== false : true; endSpan(span, { "jobadoodledoo.result": valid ? "ok" : "invalid", ...(name === "llm.validate" ? { "langfuse.observation.metadata.valid": valid } : {}) }, valid ? undefined : { code: "VALIDATION_FAILED" }); return result; }
  catch (error) { endSpan(span, { "jobadoodledoo.result": "error", "jobadoodledoo.error_code": safeCode(error) }, error); throw error; }
}
function endSpan(span, attributes = {}, error) {
  if (!span) return;
  try { for (const [key, value] of Object.entries(attributes)) span.setAttribute?.(key, value); } catch {}
  try { span.setStatus?.(error ? { code: 2, message: "operation failed" } : { code: 1 }); } catch {}
  try { span.end?.(); } catch {}
}
function safeCode(error) { return /^[A-Z][A-Z0-9_]{0,63}$/.test(String(error?.code || "")) ? error.code : "OPERATION_FAILED"; }

function writeGeneratedApplication(database, run, payload, patch) {
  const transaction = database.db.transaction(() => {
    const existing = database.findApplicationByNormalizedUrl(database.db, run.userId, run.canonicalUrl);
    if (existing) return { application: existing, created: false };
    const { application } = createApplicationForUser(database.db, run.userId, {
      ...payload, jobLink: payload.jobLink || run.submittedUrl, sourceUrls: uniqueUrls([run.submittedUrl, ...(payload.sourceUrls || [])]),
      dateApplied: run.dateApplied, status: run.applicationStatus
    });
    return { application, created: true };
  });
  return transaction();
}

function usagePatch(result, costAmountNanos) {
  return { providerRequestIds: result.providerRequestIds || [], sourceUrls: result.sourceUrls || [], promptTokens: result.usage?.promptTokens,
    completionTokens: result.usage?.completionTokens, totalTokens: result.usage?.totalTokens, costAmountNanos, costUnit: "USD",
    costIsEstimated: result.usage?.costIsEstimated === true, costPricingVersion: result.usage?.costPricingVersion || null,
    usage: result.usage?.raw || {} };
}
function safeDecimalToNanos(value) {
  const raw = String(value ?? "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(raw)) return 0;
  const [whole, fraction = ""] = raw.split(".");
  try {
    const nanos = BigInt(whole) * 1_000_000_000n + BigInt((fraction + "000000000").slice(0, 9));
    return nanos > BigInt(Number.MAX_SAFE_INTEGER) ? 0 : Number(nanos);
  } catch { return 0; }
}
function costToNanos(value) { return value == null ? 0 : safeDecimalToNanos(value); }
function combineResults(first, second) {
  const number = (left, right) => (Number.isInteger(left) ? left : 0) + (Number.isInteger(right) ? right : 0);
  const firstHasCost = first.usage?.cost != null;
  const secondHasCost = second.usage?.cost != null;
  const cost = firstHasCost || secondHasCost ? nanosToDecimal(costToNanos(first.usage?.cost) + costToNanos(second.usage?.cost)) : null;
  const matchingEstimate = first.usage?.costIsEstimated === true && second.usage?.costIsEstimated === true
    && first.usage?.costPricingVersion && first.usage.costPricingVersion === second.usage?.costPricingVersion;
  return { ...second, providerRequestIds: [...(first.providerRequestIds || []), ...(second.providerRequestIds || [])],
    sourceUrls: [...new Set([...(first.sourceUrls || []), ...(second.sourceUrls || [])])], warnings: [...(first.warnings || []), ...(second.warnings || [])],
    usage: { promptTokens: number(first.usage?.promptTokens, second.usage?.promptTokens), completionTokens: number(first.usage?.completionTokens, second.usage?.completionTokens), totalTokens: number(first.usage?.totalTokens, second.usage?.totalTokens), cost,
      costIsEstimated: matchingEstimate, costPricingVersion: matchingEstimate ? first.usage.costPricingVersion : null,
      raw: { first: first.usage?.raw || {}, repair: second.usage?.raw || {} } } };
}
function combineRunPatches(first, second) {
  const number = (left, right) => (Number.isInteger(left) ? left : 0) + (Number.isInteger(right) ? right : 0);
  const matchingEstimate = first.costIsEstimated === true && second.costIsEstimated === true
    && first.costPricingVersion && first.costPricingVersion === second.costPricingVersion;
  return {
    providerRequestIds: [...(first.providerRequestIds || []), ...(second.providerRequestIds || [])],
    sourceUrls: [...new Set([...(first.sourceUrls || []), ...(second.sourceUrls || [])])],
    promptTokens: number(first.promptTokens, second.promptTokens), completionTokens: number(first.completionTokens, second.completionTokens),
    totalTokens: number(first.totalTokens, second.totalTokens), costAmountNanos: number(first.costAmountNanos, second.costAmountNanos), costUnit: "USD",
    costIsEstimated: matchingEstimate, costPricingVersion: matchingEstimate ? first.costPricingVersion : null,
    usage: { first: first.usage || {}, repair: second.usage || {} }
  };
}
function uniqueUrls(values) { return [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))]; }
function supportedReasoningEffort(run) {
  if (run.reasoningEffort === "auto") return null;
  const efforts = getModel(run.provider, run.model)?.reasoningEfforts || [];
  return efforts.includes(run.reasoningEffort) ? run.reasoningEffort : null;
}
function validateSourceInput(input, sourceMode) {
  const hasSourceText = Object.prototype.hasOwnProperty.call(input, "sourceText");
  if (sourceMode === "fetched") {
    if (hasSourceText) throw clientError("sourceText is only allowed with user_pasted sourceMode");
    return null;
  }
  if (typeof input.sourceText !== "string") throw clientError("Pasted job posting text is required");
  const sourceText = input.sourceText.replace(/\r\n?/g, "\n").trim();
  if (!sourceText) throw clientError("Pasted job posting text is required");
  if (sourceText.length > MAX_PASTED_SOURCE_CHARS) throw clientError(`Pasted job posting text must be at most ${MAX_PASTED_SOURCE_CHARS.toLocaleString("en-CA")} characters`);
  return sourceText;
}
function readPastedSource(database, run, key) {
  const encryptedSourceText = database.getLlmRunSource(database.db, run.userId, run.id);
  if (!encryptedSourceText) throw codedError("SOURCE_CONTENT_UNAVAILABLE", "The temporary pasted job posting text is unavailable");
  try {
    return decryptRunSourceText(encryptedSourceText, { userId: run.userId, runId: run.id, key });
  } catch {
    throw codedError("SOURCE_CONTENT_UNAVAILABLE", "The temporary pasted job posting text is unavailable");
  }
}
function addPastedSourceProvenance(result) {
  const note = "Source content was pasted by the user; verify details against the source URL.";
  result.warnings = [...(result.warnings || []), note];
  const details = result.payload.jobDetails && typeof result.payload.jobDetails === "object" ? result.payload.jobDetails : {};
  result.payload.jobDetails = { ...details, sourceNotes: [...(Array.isArray(details.sourceNotes) ? details.sourceNotes : []), "Source content was user-provided from the submitted URL."] };
}
function safelyHasEncryptionKey(env) { try { return Boolean(encryptionKeyFromEnv(env)); } catch { return false; } }
function assertUrl(value) { try { const url = new URL(value); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || value.length > 2048) throw new Error(); } catch { throw Object.assign(clientError("jobLink must be a safe HTTP(S) URL"), { code: "INVALID_URL" }); } }
function clientError(message) { const error = new Error(message); error.status = 400; return error; }
function codedError(code, message) { const error = new Error(message); error.code = code; return error; }
function throwIfAborted(signal) { if (signal.aborted) throw signal.reason || codedError("RUN_TIMEOUT", "Job entry extraction exceeded its time limit"); }
function remainingMs(startedAt, durationSeconds) {
  const remaining = durationSeconds * 1000 - (Date.now() - startedAt);
  if (remaining <= 0) throw codedError("RUN_TIMEOUT", `Job entry extraction exceeded its ${durationSeconds}-second limit`);
  return remaining;
}
function elapsedMs(startedAt) { return Math.max(0, Date.now() - startedAt); }
function safeMessage(error, stage) {
  if (error.code !== "INTERNAL_ERROR" && error.code) return error.message;
  const messages = {
    credential: "The LLM credential could not be used. Revalidate it in Settings.",
    credential_validation: "The provider could not validate the API key. Revalidate it in Settings.",
    fetch: "The job posting could not be retrieved from that URL. Try Paste posting text instead.",
    source: "The pasted job posting text could not be read. Try submitting it again.",
    extract: "The LLM provider could not extract job details. Try again or use Paste posting text.",
    validate: "The LLM returned incomplete job details. Try again with a fuller posting.",
    write: "The extracted job details could not be saved. Try again."
  };
  return messages[stage] || "Job entry processing failed. Try again.";
}
function configuredConcurrency(value) {
  const parsed = Number(value || 1);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, 8) : 1;
}
function runLogEvent(run, latencyMs, failureKind = null, failureStage = null) {
  return { event: "llm_job_entry_run", runId: run.id, userHash: crypto.createHash("sha256").update(String(run.userId)).digest("hex").slice(0, 16),
    provider: run.provider, model: run.model, promptVersion: run.promptVersion, status: run.status, latencyMs,
    promptTokens: run.promptTokens, completionTokens: run.completionTokens, totalTokens: run.totalTokens,
    costAmountNanos: run.costAmountNanos, costUnit: run.costUnit, costIsEstimated: Boolean(run.costIsEstimated),
    costPricingVersion: run.costPricingVersion || null, errorCode: run.errorCode || null, failureKind, failureStage, toolCounts: { fetch: null, search: null } };
}

function safeFailureKind(error) {
  if (!error) return null;
  if (typeof error.code === "string" && /^[A-Z_]{3,64}$/.test(error.code)) return error.code;
  return ["Error", "TypeError", "RangeError", "SyntaxError"].includes(error.name) ? error.name : "UnknownError";
}

module.exports = { createRunService, decimalToNanos, nanosToDecimal, runLogEvent, configuredConcurrency, MAX_PASTED_SOURCE_CHARS };
