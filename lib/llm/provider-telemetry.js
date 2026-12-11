const OBSERVATION_PREFIX = "langfuse.observation.";

// Provider telemetry is deliberately best-effort. A failed span must never
// change the result or error returned to the job-entry worker.
function startGeneration(telemetry, parentSpan, details, secret) {
  if (telemetry?.enabled === false || typeof telemetry?.startSpan !== "function") return undefined;
  try {
    const attributes = generationAttributes(details);
    const safeAttributes = redactAttributes(attributes, secret);
    const span = telemetry.startSpan("llm.generation", { parent: parentSpan, attributes: safeAttributes });
    return span;
  } catch { return undefined; }
}

function setAttribute(span, key, value, secret) {
  if (value === undefined || value === null) return;
  try {
    const safeValue = typeof value === "string" && typeof secret === "string" && secret ? value.split(secret).join("[REDACTED]") : value;
    span?.setAttribute?.(key, safeValue);
  } catch { /* fail open */ }
}

function setJsonAttribute(span, key, value, secret) {
  if (value === undefined) return;
  try {
    let json = JSON.stringify(value);
    if (typeof secret === "string" && secret) json = json.split(secret).join("[REDACTED]");
    setAttribute(span, key, json);
  } catch { /* fail open */ }
}

function redactAttributes(attributes, secret) {
  if (!secret || typeof secret !== "string") return attributes;
  const safe = {};
  for (const [key, value] of Object.entries(attributes || {})) {
    safe[key] = typeof value === "string" ? value.split(secret).join("[REDACTED]") : value;
  }
  return safe;
}

function endSpan(span, status) {
  if (!span) return;
  if (status) {
    const safeStatus = /^[A-Z][A-Z0-9_]{0,63}$/.test(status) ? status : "PROVIDER_UNAVAILABLE";
    setAttribute(span, "langfuse.observation.status_message", safeStatus);
    setAttribute(span, "langfuse.observation.level", "ERROR");
    try { span.setStatus?.({ code: 2, message: safeStatus }); } catch { /* fail open */ }
  }
  try { span.end?.(); } catch { /* fail open */ }
}

function generationAttributes({ provider, apiType, model, reasoningEffort, attempt, messages, omitPayload }) {
  const attrs = {
    "langfuse.observation.type": "generation",
    "langfuse.observation.model.name": model,
    "gen_ai.system": provider,
    "gen_ai.provider.name": provider,
    "gen_ai.request.model": model,
    "gen_ai.operation.name": "chat",
    "langfuse.observation.metadata.attempt": attempt || "initial"
  };
  if (apiType) attrs["langfuse.observation.metadata.api_type"] = apiType;
  if (provider === "openai" && apiType) attrs["openai.api.type"] = apiType;
  if (reasoningEffort) attrs["gen_ai.request.reasoning_effort"] = reasoningEffort;
  if (messages && !omitPayload) attrs[`${OBSERVATION_PREFIX}input`] = JSON.stringify(messages);
  return attrs;
}

function usageDetails(usage) {
  const input = usage?.promptTokens;
  const output = usage?.completionTokens;
  const cached = clampDetail(usage?.cachedPromptTokens, input);
  const cacheWrite = clampDetail(usage?.cacheWritePromptTokens, subtract(input, cached));
  const reasoning = clampDetail(usage?.reasoningTokens, output);
  const details = {
    input: subtract(subtract(input, cached), cacheWrite),
    output: subtract(output, reasoning),
    total: usage?.totalTokens,
    input_cached: cached,
    input_cache_write: cacheWrite,
    output_reasoning: reasoning
  };
  return Object.fromEntries(Object.entries(details).filter(([, value]) => Number.isInteger(value) && value >= 0));
}

function recordUsage(span, usage, { cost, costSource, pricingVersion, serverToolUse, secret } = {}) {
  if (!span) return;
  setJsonAttribute(span, "langfuse.observation.usage_details", usageDetails(usage));
  const dollars = parseCost(cost);
  if (dollars !== undefined) {
    setJsonAttribute(span, "langfuse.observation.cost_details", { total: dollars });
  }
  if (costSource) setAttribute(span, "langfuse.observation.metadata.cost_source", costSource);
  if (pricingVersion) setAttribute(span, "langfuse.observation.metadata.cost_pricing_version", pricingVersion);
  const safeToolCounts = normalizeServerToolUse(serverToolUse, secret);
  if (safeToolCounts) setJsonAttribute(span, "langfuse.observation.metadata.server_tool_use", safeToolCounts);
}

function parseCost(value) {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : undefined;
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function normalizeServerToolUse(value, secret) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const safe = {};
  for (const key of ["web_search_requests", "web_fetch_requests"]) {
    if (secret && key.includes(secret)) continue;
    const count = value[key];
    if (Number.isInteger(count) && count >= 0) safe[key] = count;
  }
  return Object.keys(safe).length ? safe : undefined;
}

function clampDetail(value, total) {
  if (!Number.isInteger(value) || value < 0 || !Number.isInteger(total) || total < 0) return undefined;
  return Math.min(value, total);
}
function subtract(total, detail) {
  if (!Number.isInteger(total) || total < 0) return undefined;
  return total - (Number.isInteger(detail) ? detail : 0);
}

function recordProviderOutput(span, { output, returnedModel, requestIds, routedProvider, tools, annotations, secret, omitPayload = false } = {}) {
  if (!span) return;
  if (!omitPayload) setJsonAttribute(span, "langfuse.observation.output", output, secret);
  if (returnedModel) setAttribute(span, "gen_ai.response.model", returnedModel, secret);
  if (requestIds?.length) setAttribute(span, "langfuse.observation.metadata.request_ids", requestIds.join(","), secret);
  if (routedProvider) setAttribute(span, "langfuse.observation.metadata.routed_provider", routedProvider, secret);
  if (!omitPayload && tools !== undefined) setJsonAttribute(span, "langfuse.observation.metadata.tools", tools, secret);
  if (!omitPayload && annotations !== undefined) setJsonAttribute(span, "langfuse.observation.metadata.annotations", annotations, secret);
}

module.exports = { startGeneration, setAttribute, setJsonAttribute, endSpan, generationAttributes, usageDetails, recordUsage, recordProviderOutput };
