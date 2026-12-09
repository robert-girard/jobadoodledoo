"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const test = require("node:test");
const { createLangfuseTelemetry, NOOP_TELEMETRY } = require("../lib/llm/langfuse-exporter");

async function receiver(handler) {
  const server = http.createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}
function config(url, extra = {}) {
  return { env: { LANGFUSE_ENABLED: "true", LANGFUSE_BASE_URL: url, LANGFUSE_PUBLIC_KEY: "pk-lf-test", LANGFUSE_SECRET_KEY: "sk-lf-test", LANGFUSE_TRACING_ENVIRONMENT: "test", ...extra }, log: { warn() {} } };
}
function response(res, status = 200) { res.writeHead(status, { "content-type": "application/json" }); res.end("{}"); }

test("disabled and invalid configuration are safe no-ops", async () => {
  assert.equal(createLangfuseTelemetry({ env: { LANGFUSE_ENABLED: "false" } }).enabled, false);
  assert.equal(createLangfuseTelemetry({ env: { LANGFUSE_ENABLED: "true" }, log: { warn() {} } }), NOOP_TELEMETRY);
  assert.equal(createLangfuseTelemetry({ env: config("http://example.com").env }).enabled, false);
});

test("local receiver gets valid OTLP, batches spans, preserves large Unicode content and parent IDs", async (t) => {
  const requests = [];
  const local = await receiver(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    requests.push({ method: req.method, path: req.url, headers: req.headers, payload: JSON.parse(raw), raw }); response(res);
  });
  t.after(() => local.server.close());
  const telemetry = createLangfuseTelemetry({ ...config(local.url), release: "test-release" });
  const root = telemetry.startSpan("root", { attributes: { "input.text": "🙂".repeat(40000) } });
  const child = telemetry.startSpan("child", { parent: root });
  child.setAttribute("output.text", "output sentinel"); root.end(); child.end();
  await telemetry.flush();
  assert.equal(requests.length, 1, "adjacent spans batch into one request");
  const { headers, payload, raw } = requests[0];
  assert.equal(headers["x-langfuse-ingestion-version"], "4");
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].path, "/api/public/otel/v1/traces");
  assert.equal(headers.authorization, `Basic ${Buffer.from("pk-lf-test:sk-lf-test").toString("base64")}`);
  const spans = payload.resourceSpans[0].scopeSpans[0].spans;
  assert.equal(spans.length, 2);
  assert.match(spans[0].traceId, /^[a-f0-9]{32}$/); assert.match(spans[0].spanId, /^[a-f0-9]{16}$/);
  assert.equal(spans[0].kind, 1, "SDK INTERNAL is encoded as OTLP INTERNAL");
  assert.equal(spans[1].parentSpanId, spans[0].spanId);
  const input = spans[0].attributes.find((item) => item.key === "input.text").value.stringValue;
  assert.equal(input.length, 80000); assert.equal(input, "🙂".repeat(40000));
  assert.match(raw, /langfuse\.environment/);
  assert.match(raw, /langfuse\.release/);
});

test("serialized span, batch and queue limits drop safely", async (t) => {
  let requests = 0; const logs = [];
  const local = await receiver((_req, res) => { requests++; response(res); });
  t.after(() => local.server.close());
  const telemetry = createLangfuseTelemetry({ ...config(local.url), log: { warn: (message) => logs.push(message) }, limits: { maxSpanBytes: 2000, maxBatchBytes: 2000, maxQueueBytes: 2000, maxQueueSpans: 1 } });
  const oversized = telemetry.startSpan("oversized"); oversized.setAttribute("payload", "x".repeat(5000)); oversized.end();
  const root = telemetry.startSpan("first"); root.end();
  const dropped = telemetry.startSpan("second"); dropped.end();
  await telemetry.flush();
  assert.equal(requests, 1);
  assert.ok(logs.some((line) => /oversize-dropped/.test(line)));
  assert.ok(logs.some((line) => /queue-full-dropped/.test(line)));
  assert.ok(logs.every((line) => !/payload|pk-lf|sk-lf|xxxxx/.test(line)));
});

test("failed export is dropped and later export recovers", async (t) => {
  let hit = 0;
  const local = await receiver((_req, res) => { hit++; response(res, hit === 1 ? 429 : 200); });
  t.after(() => local.server.close());
  const telemetry = createLangfuseTelemetry(config(local.url));
  telemetry.startSpan("rate limited").end(); await telemetry.flush();
  telemetry.startSpan("recovered").end(); await telemetry.flush();
  assert.equal(hit, 2);
  await telemetry.shutdown();
  assert.equal(telemetry.startSpan("closed"), undefined);
});

test("stall, disconnect and shutdown stay bounded", async (t) => {
  let mode = "stall"; let hit = 0;
  const local = await receiver((req, res) => {
    hit++;
    if (mode === "disconnect") { req.socket.destroy(); return; }
    if (mode === "stall") return;
    response(res);
  });
  t.after(() => { local.server.closeAllConnections?.(); local.server.close(); });
  const telemetry = createLangfuseTelemetry({ ...config(local.url), limits: { exportTimeoutMs: 100, shutdownTimeoutMs: 250 } });
  telemetry.startSpan("stalled").end();
  const start = Date.now(); await telemetry.shutdown();
  assert.ok(Date.now() - start < 500);
  mode = "disconnect";
  const recovering = createLangfuseTelemetry({ ...config(local.url), limits: { exportTimeoutMs: 100, shutdownTimeoutMs: 250 } });
  recovering.startSpan("disconnected").end(); await recovering.flush();
  mode = "ok"; recovering.startSpan("after disconnect").end(); await recovering.flush();
  assert.ok(hit >= 3);
  await recovering.shutdown();
});
