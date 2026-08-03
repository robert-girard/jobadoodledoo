const RESPONSES_URL = "https://api.openai.com/v1/responses";
const MODELS_URL = "https://api.openai.com/v1/models";
const { buildUserMessage, parseStructuredPayload, describeContentShape } = require("./openrouter");
const { estimateOpenAiUsage } = require("../openai-pricing");

async function validateCredential({ apiKey, fetchImpl = fetch, signal }) {
  let response;
  try {
    response = await fetchImpl(MODELS_URL, { headers: { Authorization: `Bearer ${apiKey}` }, signal });
  } catch (error) {
    if (signal?.aborted && signal.reason?.code) throw signal.reason;
    throw providerError("PROVIDER_UNAVAILABLE", "OpenAI could not be reached", 503);
  }
  if (response.status === 401 || response.status === 403) throw providerError("INVALID_API_KEY", "OpenAI rejected this API key", 422);
  if (response.status === 429) throw providerError("RATE_LIMITED", "OpenAI rate limited this API key", 429);
  if (!response.ok) throw providerError("PROVIDER_UNAVAILABLE", "OpenAI could not validate this API key", 502);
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
      if (error.name === "AbortError") throw providerError("PROVIDER_TIMEOUT", "OpenAI request timed out", 504);
      throw providerError("PROVIDER_UNAVAILABLE", "OpenAI could not be reached", 503);
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw mapProviderResponse(response.status, body);
    const rawContent = body?.output_text || responseOutputText(body);
    const usage = normalizeUsage(body.usage, modelId);
    const providerRequestIds = [body.id, response.headers?.get?.("x-request-id")].filter(Boolean);
    let payload;
    try { payload = parseStructuredPayload(rawContent); } catch {
      const error = providerError("OUTPUT_INVALID", "OpenAI returned invalid structured output", 422);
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
function providerError(code, message, status) { const error = new Error(message); error.code = code; error.status = status; return error; }
function mapProviderResponse(status, body) {
  if (status === 401 || status === 403) return providerError("INVALID_API_KEY", "OpenAI rejected this API key", 422);
  if (status === 429) return providerError("RATE_LIMITED", "OpenAI rate limited this request", 429);
  if (status === 404) return providerError("MODEL_UNAVAILABLE", "The selected OpenAI model is unavailable", 422);
  return providerError("PROVIDER_UNAVAILABLE", String(body?.error?.message || "OpenAI could not complete this request"), status >= 500 ? 503 : 502);
}

module.exports = { MODELS_URL, RESPONSES_URL, validateCredential, extractJob, normalizeUsage, responseOutputText };
