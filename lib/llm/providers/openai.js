const RESPONSES_URL = "https://api.openai.com/v1/responses";
const MODELS_URL = "https://api.openai.com/v1/models";
const { buildUserMessage, parseStructuredPayload, describeContentShape } = require("./openrouter");
const { estimateOpenAiUsage } = require("../openai-pricing");
const { LlmProviderError, requestCredentialCheck } = require("../provider-errors");
const { startGeneration, setAttribute, endSpan, recordUsage, recordProviderOutput } = require("../provider-telemetry");

const QUOTA_CODES = new Set([
  "insufficient_quota", "billing_hard_limit_reached", "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded", "api_key_spend_limit_exceeded", "organization_usage_limit_exceeded"
]);

async function validateCredential({ apiKey, fetchImpl = fetch, signal }) {
  const { ok, status, body } = await requestCredentialCheck(MODELS_URL, { apiKey, fetchImpl, signal });
  if (!ok) throw mapProviderResponse(status, body, { validatingKey: true });
  if (!Array.isArray(body?.data)) throw new LlmProviderError("PROVIDER_UNAVAILABLE", { status: 502 });
  return { status: "valid", validatedAt: new Date().toISOString() };
}

async function extractJob({ apiKey, modelId, reasoningEffort = "medium", prompt, schema, limits = {}, repairErrors = [], sourceContent = "", sourceMode = "fetched", fetchImpl = fetch, signal, telemetry, parentSpan, attempt }) {
  const controller = signal ? null : new AbortController();
  const timeout = controller ? setTimeout(() => controller.abort(), limits.timeoutMs || 90_000) : null;
  let span;
  try {
    const input = buildUserMessage(prompt.user, sourceContent, repairErrors, sourceMode);
    if (telemetry?.enabled !== false && typeof telemetry?.startSpan === "function") {
      span = startGeneration(telemetry, parentSpan, { provider: "openai", apiType: "responses", model: modelId, reasoningEffort: reasoningEffort === "max" ? "xhigh" : reasoningEffort, attempt: attempt || (repairErrors.length ? "repair" : "initial"), messages: [{ role: "system", content: prompt.system }, { role: "user", content: input }], omitPayload: sourceMode === "user_pasted" }, apiKey);
    }
    let response;
    try {
      response = await fetchImpl(RESPONSES_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        signal: signal || controller.signal,
        body: JSON.stringify({
          model: modelId,
          instructions: prompt.system,
          input,
          reasoning: { effort: reasoningEffort === "max" ? "xhigh" : reasoningEffort },
          text: { format: { type: "json_schema", name: schema.name, strict: schema.strict, schema: schema.schema } },
          store: false,
          max_output_tokens: limits.maxCompletionTokens || 10000
        })
      });
    } catch (error) {
      if (signal?.aborted && signal.reason?.code) throw signal.reason;
      throw new LlmProviderError(error.name === "AbortError" ? "PROVIDER_TIMEOUT" : "PROVIDER_UNAVAILABLE");
    }
    const headerRequestId = response.headers?.get?.("x-request-id");
    setAttribute(span, "http.response.status_code", response.status);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const providerError = mapProviderResponse(response.status, body);
      setAttribute(span, "error.type", providerError.code);
      if (headerRequestId) setAttribute(span, "langfuse.observation.metadata.request_ids", headerRequestId, apiKey);
      throw providerError;
    }
    const rawContent = body?.output_text || responseOutputText(body);
    const usage = normalizeUsage(body.usage, modelId);
    const providerRequestIds = [body.id, headerRequestId].filter(Boolean);
    const output = span ? openAiOutput(body) : undefined;
    if (span) recordProviderOutput(span, { output, returnedModel: body.model, requestIds: providerRequestIds, tools: output.filter((item) => item.type !== "message"), secret: apiKey, omitPayload: sourceMode === "user_pasted" });
    recordUsage(span, usage, { cost: usage.cost, costSource: usage.costIsEstimated ? "app_estimate" : "unavailable", pricingVersion: usage.costPricingVersion });
    let payload;
    try { payload = parseStructuredPayload(rawContent); } catch {
      const error = new LlmProviderError("OUTPUT_INVALID");
      error.runPatch = { providerRequestIds, promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens,
        costAmountNanos: usage.costAmountNanos || 0, costUnit: "USD", costIsEstimated: usage.costIsEstimated,
        costPricingVersion: usage.costPricingVersion, usage: usage.raw };
      throw error;
    }
    endSpan(span);
    return {
      payload,
      usage,
      providerRequestIds,
      sourceUrls: Array.isArray(payload?.sourceUrls) ? payload.sourceUrls : [],
      warnings: Array.isArray(payload?.warnings) ? payload.warnings : [],
      contentShape: describeContentShape(rawContent)
    };
  } catch (error) {
    endSpan(span, error?.code || "PROVIDER_UNAVAILABLE");
    throw error;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function openAiOutput(body) {
  const items = (Array.isArray(body?.output) ? body.output : []).map((item) => {
    const safe = {};
    for (const key of ["type", "id", "status", "name", "call_id", "arguments", "action", "query", "url", "sources", "content", "summary"]) {
      if (item?.[key] !== undefined) safe[key] = item[key];
    }
    if (Array.isArray(item?.content)) {
      safe.content = item.content.map((part) => {
        const content = {};
        for (const key of ["type", "text", "annotations", "refusal"]) if (part?.[key] !== undefined) content[key] = part[key];
        return content;
      });
    }
    return safe;
  });
  return items.length ? items : [{ role: "assistant", content: body?.output_text ?? responseOutputText(body) }];
}

function responseOutputText(body) {
  return (body?.output || []).flatMap((item) => item?.content || []).map((part) => part?.text || "").join("");
}
function normalizeUsage(usage = {}, modelId) {
  const estimate = estimateOpenAiUsage(modelId, usage);
  const normalized = {
    promptTokens: integer(usage.input_tokens), completionTokens: integer(usage.output_tokens), totalTokens: integer(usage.total_tokens),
    cost: estimate?.cost ?? null, costAmountNanos: estimate?.costAmountNanos ?? null,
    costIsEstimated: estimate?.costIsEstimated ?? false, costPricingVersion: estimate?.costPricingVersion ?? null,
    raw: usage && typeof usage === "object" ? usage : {}
  };
  const cached = integer(usage.input_tokens_details?.cached_tokens);
  const cacheWrite = integer(usage.input_tokens_details?.cache_write_tokens);
  const reasoning = integer(usage.output_tokens_details?.reasoning_tokens);
  if (cached !== null) normalized.cachedPromptTokens = cached;
  if (cacheWrite !== null) normalized.cacheWritePromptTokens = cacheWrite;
  if (reasoning !== null) normalized.reasoningTokens = reasoning;
  return normalized;
}
function integer(value) { return Number.isInteger(value) && value >= 0 ? value : null; }
function mapProviderResponse(status, body, { validatingKey = false } = {}) {
  const { code, type, message } = body?.error || {};
  const missingPermissions = status === 403 || (status === 401 && (
    code === "insufficient_permissions" || type === "insufficient_permissions" ||
    (typeof message === "string" && /\bmissing scopes?:/i.test(message))
  ));
  if (missingPermissions) {
    const action = validatingKey ? "list models (/v1/models)" : "create responses (/v1/responses)";
    return new LlmProviderError("INSUFFICIENT_PERMISSIONS", {
      message: `OpenAI denied access. Check that the key and its project role can ${action} and that the server is allowed to access the project.`
    });
  }
  if (status === 401) return new LlmProviderError("INVALID_API_KEY");
  if (status === 429) {
    return new LlmProviderError(QUOTA_CODES.has(code) || QUOTA_CODES.has(type) ? "QUOTA_EXCEEDED" : "RATE_LIMITED");
  }
  if (status === 404 && !validatingKey) return new LlmProviderError("MODEL_UNAVAILABLE");
  return new LlmProviderError("PROVIDER_UNAVAILABLE", { status: !validatingKey && status >= 500 ? 503 : 502 });
}

module.exports = { MODELS_URL, RESPONSES_URL, validateCredential, extractJob, normalizeUsage, responseOutputText, openAiOutput };
