"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const test = require("node:test");
const database = require("../lib/database");
const { encryptCredential } = require("../lib/llm/credential-crypto");
const { createLangfuseTelemetry } = require("../lib/llm/langfuse-exporter");
const { createRunService } = require("../lib/llm/run-service");

const encryptionKey = Buffer.alloc(32, 9);
const env = { LLM_CREDENTIAL_ENCRYPTION_KEY: encryptionKey.toString("base64") };

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function setup(t, { receiver, limits, logs = [], extractGate }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jobadoodledoo-langfuse-outage-"));
  const db = database.openDatabase(path.join(dir, "test.sqlite"));
  const telemetry = createLangfuseTelemetry({
    env: { ...env, LANGFUSE_ENABLED: "true", LANGFUSE_BASE_URL: receiver.url, LANGFUSE_PUBLIC_KEY: "pk-lf-outage-test", LANGFUSE_SECRET_KEY: "sk-lf-outage-test", LANGFUSE_TRACING_ENVIRONMENT: "ci-smoke" },
    limits, log: { warn: (message) => logs.push(message) }
  });
  const user = database.upsertUser(db, { issuer: "test", subject: cryptoId(), preferredUsername: "outage-user" });
  database.updateUserSettings(db, user.id, { llm: { enabled: true, activeProvider: "openrouter", activeModel: "deepseek/deepseek-v4-flash" } });
  database.saveProviderCredential(db, user.id, "openrouter", {
    encrypted_api_key: encryptCredential("provider-key-synthetic", { userId: user.id, provider: "openrouter", key: encryptionKey }),
    key_hint: "etic", validation_status: "valid", validated_at: new Date().toISOString()
  });
  const provider = {
    validateCredential: async () => ({ status: "valid" }),
    extractJob: async ({ telemetry: runTelemetry, parentSpan, jobLink, sourceContent }) => {
      const generation = runTelemetry.startSpan("llm.generation", { parent: parentSpan, attributes: {
        "langfuse.observation.type": "generation", "langfuse.observation.input": `synthetic source ${sourceContent}`
      } });
      generation?.setAttribute("langfuse.observation.output", "synthetic extraction");
      generation?.end();
      if (extractGate) await extractGate();
      return {
        payload: extraction(jobLink),
        usage: { promptTokens: 12, completionTokens: 7, totalTokens: 19, cost: "0.000004001", raw: {} },
        providerRequestIds: ["mock-request"], sourceUrls: [jobLink], warnings: []
      };
    }
  };
  const service = createRunService({
    database: { ...database, db }, env, telemetry, providers: { openrouter: provider },
    pageFetcher: async () => ({ content: "unused fetched source" }), schedule: () => {}
  });
  t.after(async () => { await telemetry.shutdown(); db.close(); await fs.rm(dir, { recursive: true, force: true }); });
  return { db, user, telemetry, service };
}

function cryptoId() { return require("node:crypto").randomUUID(); }
function extraction(jobLink) {
  return {
    source: "Example", jobLink, sourceUrls: [jobLink], company: "Example Co", companySite: "", role: "Platform Engineer",
    salary: "", workMode: "unknown", officeFrequency: "", jobDescription: "Synthetic role description.", notes: "",
    warnings: [], jobDetails: {
      summary: ["Synthetic summary of the role and responsibilities.", "Synthetic summary of the team and platform."], responsibilities: [], requiredQualifications: [],
      preferredQualifications: [], educationExperience: [], benefits: [], compensation: [], workMode: [], hiringNotes: [], sourceNotes: ["Fixture source notes."]
    }
  };
}
function submit(service, userId, suffix, mode = "fetched") {
  return service.enqueue({
    userId,
    sourceMode: mode,
    ...(mode === "user_pasted" ? { sourceText: `Synthetic pasted source ${suffix}` } : {}),
    jobLink: `https://jobs.example.test/${suffix}`, dateApplied: "2026-12-09", status: "applied",
    idempotencyKey: cryptoId()
  });
}

test("held OTLP export does not block terminal save, accounting, or pasted-source cleanup", async (t) => {
  const requestArrived = deferred();
  const allowExporterResponse = deferred();
  const allowProviderReturn = deferred();
  const receiver = await localReceiver(async (req, res, requests) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    requests.push(Buffer.concat(chunks).toString("utf8"));
    requestArrived.resolve();
    await allowExporterResponse.promise;
    res.writeHead(429, { "content-type": "application/json" }); res.end("{}");
  });
  t.after(() => { receiver.server.closeAllConnections?.(); receiver.server.close(); });
  t.after(() => { allowProviderReturn.resolve(); allowExporterResponse.resolve(); });
  const logs = [];
  const { db, user, service, telemetry } = await setup(t, { receiver, logs, limits: { maxQueueSpans: 1, exportTimeoutMs: 1000, shutdownTimeoutMs: 1500 }, extractGate: async () => { await requestArrived.promise; await allowProviderReturn.promise; } });
  const submitted = submit(service, user.id, "held-export", "user_pasted");
  let processingSettled = false;
  const processing = service.processOne().finally(() => { processingSettled = true; });

  // The provider waits until the receiver has accepted the export request, then remains gated.
  // That makes the in-flight state explicit before allowing the app workflow to reach terminal.
  await requestArrived.promise;
  assert.equal(processingSettled, false);
  assert.equal(receiver.requests.length, 1);
  assert.equal(receiver.responsesCompleted, 0);
  allowProviderReturn.resolve();
  await processing;

  const run = database.getLlmRun(db, user.id, submitted.run.id);
  assert.equal(run.status, "succeeded");
  assert.equal(run.promptTokens, 12); assert.equal(run.completionTokens, 7); assert.equal(run.costAmountNanos, 4001);
  assert.equal(database.listApplications(db, user.id).length, 1);
  assert.equal(database.getLlmRunSource(db, user.id, submitted.run.id), null);
  assert.equal(receiver.responsesCompleted, 0, "export is still held after terminal persistence and cleanup");
  assert.ok(logs.some((message) => /queue-full-dropped/.test(message)), "saturated trace buffering reports a safe drop");

  allowExporterResponse.resolve();
  await waitFor(() => receiver.responsesCompleted === 1);
  await telemetry.flush();
  assert.ok(logs.some((message) => /rate-limited/.test(message)));
  assert.equal(receiver.requests.length, 1, "the rejected batch is not replayed");
  assert.ok(!logs.some((message) => /Synthetic pasted source|provider-key-synthetic|pk-lf-outage-test|sk-lf-outage-test/.test(message)));
});

test("401 and 429 exports are dropped, then local receiver recovery accepts new run traces", async (t) => {
  let mode = 401;
  const receiver = await localReceiver(async (req, res, requests) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    requests.push({ status: mode, body: Buffer.concat(chunks).toString("utf8") });
    res.writeHead(mode, { "content-type": "application/json" }); res.end("{}");
  });
  t.after(() => receiver.server.close());
  const logs = [];
  const { db, user, telemetry, service } = await setup(t, { receiver, logs });

  const first = submit(service, user.id, "unauthorized"); await service.processOne();
  assert.equal(database.getLlmRun(db, user.id, first.run.id).status, "succeeded");
  await telemetry.flush();
  assert.equal(receiver.requests.length, 1);
  assert.equal(receiver.requests[0].status, 401);

  mode = 429;
  const second = submit(service, user.id, "throttled"); await service.processOne();
  assert.equal(database.getLlmRun(db, user.id, second.run.id).status, "succeeded");
  await telemetry.flush();
  assert.equal(receiver.requests.length, 2, "failed batches are discarded without retry");
  assert.equal(receiver.requests[1].status, 429);
  assert.ok(logs.some((message) => /auth-rejected/.test(message)));
  assert.ok(logs.some((message) => /rate-limited/.test(message)));

  mode = 200;
  const third = submit(service, user.id, "recovered"); await service.processOne();
  assert.equal(database.getLlmRun(db, user.id, third.run.id).status, "succeeded");
  await telemetry.flush();
  assert.equal(receiver.requests.length, 3);
  assert.equal(receiver.requests[2].status, 200);
  assert.match(receiver.requests[2].body, new RegExp(third.run.id));
  assert.equal(database.listApplications(db, user.id).length, 3);
});

async function localReceiver(handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => handler(req, res, requests));
  let responsesCompleted = 0;
  server.on("request", (_req, res) => res.on("finish", () => { responsesCompleted++; }));
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  return { server, requests, url: `http://127.0.0.1:${server.address().port}/`, get responsesCompleted() { return responsesCompleted; } };
}
async function waitFor(predicate) {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("expected receiver response did not complete");
}
