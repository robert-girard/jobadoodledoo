"use strict";

let AlwaysOnSampler;
let BasicTracerProvider;
let ROOT_CONTEXT;
let trace;
try {
  ({ AlwaysOnSampler, BasicTracerProvider } = require("@opentelemetry/sdk-trace-base"));
  ({ ROOT_CONTEXT, trace } = require("@opentelemetry/api"));
} catch { /* Optional telemetry must not prevent app startup if the SDK cannot load. */ }

const DEFAULT_LIMITS = Object.freeze({
  maxSpanBytes: 1024 * 1024,
  maxQueueSpans: 128,
  maxQueueBytes: 8 * 1024 * 1024,
  maxBatchSpans: 16,
  maxBatchBytes: 1024 * 1024,
  maxInflight: 1,
  exportTimeoutMs: 1500,
  shutdownTimeoutMs: 1800,
  diagnosticIntervalMs: 10000
});

const NOOP_TELEMETRY = Object.freeze({ enabled: false, startSpan() { return undefined; }, async flush() {}, async shutdown() {} });

function validConfig(env, environment) {
  if (String(env.LANGFUSE_ENABLED || "").toLowerCase() !== "true") return undefined;
  const base = String(env.LANGFUSE_BASE_URL || "").trim();
  const publicKey = String(env.LANGFUSE_PUBLIC_KEY || "").trim();
  const secretKey = String(env.LANGFUSE_SECRET_KEY || "").trim();
  if (!base || !publicKey || !secretKey) return { error: "enabled-but-incomplete" };
  try {
    const url = new URL(base);
    const localHttp = url.protocol === "http:" && ["127.0.0.1", "localhost", "::1"].includes(url.hostname);
    if ((url.protocol !== "https:" && !localHttp) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
      return { error: "invalid-base-url" };
    }
    return { url: `${url.origin}/api/public/otel/v1/traces`, publicKey, secretKey,
      environment: String(environment || env.LANGFUSE_TRACING_ENVIRONMENT || "development").slice(0, 128) };
  } catch { return { error: "invalid-base-url" }; }
}

function createLangfuseTelemetry({ env = process.env, environment, fetchImpl = globalThis.fetch, log = console, limits = {}, release } = {}) {
  const config = validConfig(env, environment);
  if (!config || config.error || typeof fetchImpl !== "function") {
    if (config?.error) logDiagnostic(log, config.error);
    return NOOP_TELEMETRY;
  }
  if (!BasicTracerProvider || !AlwaysOnSampler || !ROOT_CONTEXT || !trace) {
    logDiagnostic(log, "sdk-unavailable");
    return NOOP_TELEMETRY;
  }
  const bound = { ...DEFAULT_LIMITS, ...limits };
  for (const key of Object.keys(DEFAULT_LIMITS)) {
    if (!Number.isSafeInteger(bound[key]) || bound[key] < 1) bound[key] = DEFAULT_LIMITS[key];
  }
  const queue = [];
  let queueBytes = 0;
  let inflight = 0;
  let inflightSpanCount = 0;
  let draining = false;
  let closed = false;
  let accepting = true;
  let pumpTimer;
  let inflightBytes = 0;
  const inflightControllers = new Set();
  const lastDiagnostic = new Map();
  let idleWaiters = [];
  const resourceAttributes = [{ key: "service.name", value: { stringValue: "jobadoodledoo" } },
    { key: "langfuse.environment", value: { stringValue: config.environment } }];
  const releaseValue = release || env.LANGFUSE_RELEASE;
  if (releaseValue) resourceAttributes.push({ key: "service.version", value: { stringValue: String(releaseValue).slice(0, 256) } });
  const envelopePrefix = `{"resourceSpans":[{"resource":{"attributes":${JSON.stringify(resourceAttributes)}},"scopeSpans":[{"scope":{"name":"jobadoodledoo"},"spans":[`;
  const envelopeSuffix = "]}]}]}";

  function diagnostic(reason) {
    const now = Date.now();
    if (now - (lastDiagnostic.get(reason) || 0) < bound.diagnosticIntervalMs) return;
    lastDiagnostic.set(reason, now);
    logDiagnostic(log, reason);
  }
  function enqueue(span) {
    try {
      if (!accepting) return;
      const spanJson = JSON.stringify(span);
      const bytes = Buffer.byteLength(envelopePrefix) + Buffer.byteLength(spanJson) + Buffer.byteLength(envelopeSuffix);
      if (bytes > bound.maxSpanBytes || bytes > bound.maxBatchBytes) { diagnostic("span-oversize-dropped"); return; }
      if (queue.length + inflightSpanCount >= bound.maxQueueSpans || queueBytes + inflightBytes + bytes > bound.maxQueueBytes) { diagnostic("queue-full-dropped"); return; }
      queue.push({ spanJson, bytes }); queueBytes += bytes;
      if (!pumpTimer) pumpTimer = setTimeout(() => { pumpTimer = undefined; void pump(); }, 10);
    } catch { diagnostic("span-serialization-failed"); }
  }
  const processor = {
    onStart() {},
    onEnd(span) {
      try { enqueue(toOtlpSpan(span)); } catch { diagnostic("span-serialization-failed"); }
    },
    async forceFlush() { await waitIdle(bound.shutdownTimeoutMs); },
    async shutdown() {}
  };
  let provider;
  try { provider = new BasicTracerProvider({ sampler: new AlwaysOnSampler(), spanLimits: { attributeValueLengthLimit: Infinity }, spanProcessors: [processor] }); }
  catch { logDiagnostic(log, "sdk-initialization-failed"); return NOOP_TELEMETRY; }
  const tracer = provider.getTracer("jobadoodledoo");
  async function pump() {
    if (draining || closed || inflight >= bound.maxInflight) return;
    draining = true;
    try {
      while (queue.length && inflight < bound.maxInflight && !closed) {
        const items = [];
        while (queue.length && items.length < bound.maxBatchSpans) {
          const next = queue[0];
          const payloadBytes = Buffer.byteLength(envelopePrefix) + items.reduce((sum, item) => sum + item.bytes - Buffer.byteLength(envelopePrefix) - Buffer.byteLength(envelopeSuffix), 0) + (items.length ? 1 : 0) + next.bytes - Buffer.byteLength(envelopePrefix) - Buffer.byteLength(envelopeSuffix) + Buffer.byteLength(envelopeSuffix);
          if (items.length && payloadBytes > bound.maxBatchBytes) break;
          if (!items.length && payloadBytes > bound.maxBatchBytes) { queue.shift(); queueBytes -= next.bytes; diagnostic("span-oversize-dropped"); continue; }
          queue.shift(); queueBytes -= next.bytes; items.push(next);
          if (payloadBytes >= bound.maxBatchBytes) break;
        }
        if (!items.length) break;
        inflight++; inflightSpanCount += items.length;
        const batchBytes = items.reduce((sum, item) => sum + item.bytes - Buffer.byteLength(envelopePrefix) - Buffer.byteLength(envelopeSuffix), Buffer.byteLength(envelopePrefix) + Buffer.byteLength(envelopeSuffix)) + Math.max(0, items.length - 1);
        inflightBytes += batchBytes;
        void sendBatch(items, batchBytes);
      }
    } finally { draining = false; settleIfIdle(); }
  }
  async function sendBatch(items, batchBytes) {
    const controller = new AbortController();
    inflightControllers.add(controller);
    try {
      const body = envelopePrefix + items.map((item) => item.spanJson).join(",") + envelopeSuffix;
      const response = await fetchImpl(config.url, {
        method: "POST", redirect: "manual", signal: AbortSignal.any([AbortSignal.timeout(bound.exportTimeoutMs), controller.signal]),
        headers: { authorization: `Basic ${Buffer.from(`${config.publicKey}:${config.secretKey}`).toString("base64")}`, "content-type": "application/json", "x-langfuse-ingestion-version": "4" }, body
      });
      if (response.status >= 300 && response.status < 400) diagnostic("redirect-rejected");
      else if (!response.ok) {
        diagnostic(response.status === 401 ? "auth-rejected" : response.status === 429 ? "rate-limited" : `http-${response.status}`);
        try { await response.body?.cancel(); } catch { /* Discarding an error body is best effort. */ }
      }
      else {
        try { const result = await response.json(); if (result?.partialSuccess?.rejectedSpans) diagnostic("partial-success"); } catch { /* OTLP response body is optional. */ }
      }
    } catch (error) { diagnostic(error?.name === "TimeoutError" || error?.name === "AbortError" ? "export-timeout" : "export-failed"); }
    finally { inflightControllers.delete(controller); inflight--; inflightSpanCount -= items.length; inflightBytes -= batchBytes; void pump(); settleIfIdle(); }
  }
  function settleIfIdle() {
    if (queue.length || inflight || draining) return;
    for (const resolve of idleWaiters.splice(0)) resolve();
  }
  function waitIdle(ms) {
    if (!queue.length && !inflight && !draining) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => finish(), ms);
      function finish() {
        if (done) return;
        done = true; clearTimeout(timer);
        idleWaiters = idleWaiters.filter((candidate) => candidate !== finish);
        resolve();
      }
      if (!queue.length && !inflight && !draining) finish();
      else idleWaiters.push(finish);
    });
  }
  return {
    enabled: true,
    startSpan(name, { parent, attributes = {} } = {}) {
      if (!accepting || closed) return undefined;
      try {
        const parentContext = parent ? trace.setSpan(ROOT_CONTEXT, parent) : ROOT_CONTEXT;
        const span = tracer.startSpan(name, {}, parentContext);
        span.setAttribute("langfuse.environment", config.environment);
        if (releaseValue) span.setAttribute("langfuse.release", String(releaseValue));
        span.setAttributes(attributes);
        return span;
      }
      catch { diagnostic("span-start-failed"); return undefined; }
    },
    async flush() { clearTimeout(pumpTimer); pumpTimer = undefined; void pump(); await waitIdle(bound.shutdownTimeoutMs); },
    async shutdown() {
      accepting = false;
      clearTimeout(pumpTimer); pumpTimer = undefined; void pump();
      await waitIdle(bound.shutdownTimeoutMs);
      closed = true;
      if (queue.length || inflight) {
        for (const controller of inflightControllers) controller.abort();
        queue.length = 0; queueBytes = 0;
      }
    }
  };
}

function toOtlpSpan(span) {
  const nanos = (time) => String(BigInt(time[0]) * 1000000000n + BigInt(time[1]));
  const attributes = Object.entries(span.attributes || {}).map(([key, value]) => ({ key: String(key).slice(0, 256), value: otelValue(value) }));
  return {
    traceId: span.spanContext().traceId, spanId: span.spanContext().spanId,
    ...(span.parentSpanContext ? { parentSpanId: span.parentSpanContext.spanId } : {}),
    name: String(span.name).slice(0, 256), kind: span.kind + 1,
    startTimeUnixNano: nanos(span.startTime), endTimeUnixNano: nanos(span.endTime),
    attributes,
    events: (span.events || []).map((event) => ({ name: String(event.name).slice(0, 256), timeUnixNano: nanos(event.time), attributes: Object.entries(event.attributes || {}).map(([key, value]) => ({ key, value: otelValue(value) })) })),
    status: { code: span.status?.code || 0, ...(span.status?.message ? { message: String(span.status.message).slice(0, 1024) } : {}) }
  };
}
function otelValue(value) {
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number") return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
  return { stringValue: String(value) };
}
function logDiagnostic(log, reason) {
  const message = `Langfuse telemetry: ${reason}`;
  try { if (typeof log?.warn === "function") log.warn(message); else if (typeof log === "function") log(message); } catch { /* Logging cannot affect app work. */ }
}

module.exports = { createLangfuseTelemetry, NOOP_TELEMETRY };
