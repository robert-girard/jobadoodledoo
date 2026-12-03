const RESPONSES_URL = "https://api.openai.com/v1/responses";
const MODELS_URL = "https://api.openai.com/v1/models";
const { buildUserMessage, parseStructuredPayload, describeContentShape } = require("./openrouter");
const { estimateOpenAiUsage } = require("../openai-pricing");
const { LlmProviderError, requestCredentialCheck } = require("../provider-errors");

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

async function extractJob({ apiKey, modelId, reasoningEffort = "medium", prompt, schema, limits = {}, repairErrors = [], sourceContent = "", sourceMode = "fetched", fetchImpl = fetch, signal }) {
  const controller = signal ? null : new AbortController();
  const timeout = controller ? setTimeout(() => controller.abort(), limits.timeoutMs || 90_000) : null;
  try {
    let response;
    try {
      response = await fetchImpl(RESPONSES_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        signal: signal || controller.signal,
        body: JSON.stringify({
          model: modelId,
          instructions: prompt.system,
          input: buildUserMessage(prompt.user, sourceContent, repairErrors, sourceMode),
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
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw mapProviderResponse(response.status, body);
    const rawContent = body?.output_text || responseOutputText(body);
    const usage = normalizeUsage(body.usage, modelId);
    const providerRequestIds = [body.id, response.headers?.get?.("x-request-id")].filter(Boolean);
    let payload;
    try { payload = parseStructuredPayload(rawContent); } catch {
      const error = new LlmProviderError("OUTPUT_INVALID");
      error.runPatch = { providerRequestIds, promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens,
        costAmountNanos: usage.costAmountNanos || 0, costUnit: "USD", costIsEstimated: usage.costIsEstimated,
        costPricingVersion: usage.costPricingVersion, usage: usage.raw };
      throw error;
    }
    return {
      payload,
      usage,
      providerRequestIds,
      sourceUrls: Array.isArray(payload?.sourceUrls) ? payload.sourceUrls : [],
      warnings: Array.isArray(payload?.warnings) ? payload.warnings : [],
      contentShape: describeContentShape(rawContent)
    };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function responseOutputText(body) {
  return (body?.output || []).flatMap((item) => item?.content || []).map((part) => part?.text || "").join("");
}
function normalizeUsage(usage = {}, modelId) {
  const estimate = estimateOpenAiUsage(modelId, usage);
  return {
    promptTokens: integer(usage.input_tokens), completionTokens: integer(usage.output_tokens), totalTokens: integer(usage.total_tokens),
    cost: estimate?.cost ?? null, costAmountNanos: estimate?.costAmountNanos ?? null,
    costIsEstimated: estimate?.costIsEstimated ?? false, costPricingVersion: estimate?.costPricingVersion ?? null,
    raw: usage && typeof usage === "object" ? usage : {}
  };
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

module.exports = { MODELS_URL, RESPONSES_URL, validateCredential, extractJob, normalizeUsage, responseOutputText };
