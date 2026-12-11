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
const { createRunService } = require("../lib/llm/run-service");
const openrouter = require("../lib/llm/providers/openrouter");
const { createLangfuseTelemetry } = require("../lib/llm/langfuse-exporter");

const encryptionKey = Buffer.alloc(32, 5);
const env = {
  LLM_CREDENTIAL_ENCRYPTION_KEY: encryptionKey.toString("base64"),
  LANGFUSE_ENABLED: "true", LANGFUSE_PUBLIC_KEY: "pk-lf-sentinel", LANGFUSE_SECRET_KEY: "sk-lf-sentinel"
};

async function fakeReceiver() {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    requests.push({ headers: req.headers, path: req.url, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
    res.writeHead(200, { "content-type": "application/json" }); res.end("{}");
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  return { requests, server, url: `http://127.0.0.1:${server.address().port}/` };
}
function extraction(jobLink, marker) {
  return {
    source: "Example", jobLink, sourceUrls: [jobLink], company: "Example Co", companySite: "", role: `Engineer ${marker}`,
    salary: "", workMode: "unknown", officeFrequency: "", jobDescription: `${marker} describes the role.`, notes: "",
    warnings: [], jobDetails: { summary: [`${marker} supports the product and its platform services.`, `The engineer partners with teams to improve delivery and reliability.`], responsibilities: [], requiredQualifications: [], preferredQualifications: [], educationExperience: [], benefits: [], compensation: [], workMode: [], hiringNotes: [], sourceNotes: [`Source: ${jobLink}`] }
  };
}
function providerFetch(payload, marker) {
  return async (_url, options) => {
    const requestBody = JSON.parse(options.body);
    assert.equal(requestBody.messages[1].content.includes(marker), true);
    return { ok: true, status: 200, headers: { get: (name) => name === "x-request-id" ? "request-sentinel" : null }, json: async () => ({
      id: "completion-sentinel", model: "deepseek/deepseek-v4-flash", provider: "mock-route",
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(payload) } }],
      usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28, cost: 0.0000123 }
    }) };
  };
}

test("instrumented fetched and pasted runs export correlated generations without credentials or app API data", async (t) => {
  const receiver = await fakeReceiver(); t.after(() => receiver.server.close());
  const telemetry = createLangfuseTelemetry({ env: { ...env, LANGFUSE_BASE_URL: receiver.url }, environment: "ci-smoke", log: { warn() {} }, fetchImpl: globalThis.fetch });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jobadoodledoo-langfuse-runs-"));
  const db = database.openDatabase(path.join(dir, "test.sqlite"));
  t.after(async () => { db.close(); await fs.rm(dir, { recursive: true, force: true }); await telemetry.shutdown(); });
  const user = database.upsertUser(db, { issuer: "test", subject: "telemetry-user", preferredUsername: "telemetry-user" });
  database.updateUserSettings(db, user.id, { llm: { enabled: true, activeProvider: "openrouter", activeModel: "deepseek/deepseek-v4-flash" } });
  database.saveProviderCredential(db, user.id, "openrouter", {
    encrypted_api_key: encryptCredential("api-key-sentinel", { userId: user.id, provider: "openrouter", key: encryptionKey }),
    key_hint: "tinel", validation_status: "valid", validated_at: new Date().toISOString()
  });
  const providerFor = (marker) => ({
    validateCredential: async () => ({ status: "valid" }),
    extractJob: (input) => openrouter.extractJob({ ...input, fetchImpl: providerFetch(extraction(input.jobLink, marker), marker) })
  });
  const service = createRunService({
    database: { ...database, db }, env, telemetry,
    pageFetcher: async (url) => ({ url, content: "Fetched posting marker: FETCHED_POSTING_SENTINEL" }),
    providers: { openrouter: providerFor("FETCHED_POSTING_SENTINEL") }, schedule: () => {}
  });
  const fetched = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/fetched", dateApplied: "2026-12-09", status: "applied", idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
  await service.processOne();
  const fetchedRun = database.getLlmRun(db, user.id, fetched.run.id);
  assert.equal(fetchedRun.status, "succeeded", JSON.stringify(fetchedRun)); assert.equal(fetchedRun.costAmountNanos, 12300); assert.equal(fetchedRun.promptTokens, 20);

  const pastedService = createRunService({
    database: { ...database, db }, env, telemetry, schedule: () => {}, providers: { openrouter: providerFor("PASTED_POSTING_SENTINEL") },
    pageFetcher: async () => { throw new Error("pasted mode must not fetch"); }
  });
  const pasted = pastedService.enqueue({ userId: user.id, sourceMode: "user_pasted", sourceText: "Pasted posting marker: PASTED_POSTING_SENTINEL", jobLink: "https://jobs.example.test/pasted", dateApplied: "2026-12-09", status: "applied", idempotencyKey: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" });
  await pastedService.processOne();
  assert.equal(database.getLlmRun(db, user.id, pasted.run.id).costAmountNanos, 12300);
  assert.equal(database.getLlmRunSource(db, user.id, pasted.run.id), null);

  const duplicate = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/fetched", dateApplied: "2026-12-09", status: "applied", idempotencyKey: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" });
  assert.equal(duplicate.run.status, "duplicate");
  await telemetry.flush();
  const spans = receiver.requests.flatMap((request) => request.body.resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans)));
  const generations = spans.filter((span) => attribute(span, "langfuse.observation.type") === "generation");
  assert.equal(generations.length, 2);
  for (const runId of [fetched.run.id, pasted.run.id]) {
    const root = spans.find((span) => attribute(span, "langfuse.trace.metadata.runId") === runId && span.name === "llm.job_entry");
    const generation = generations.find((span) => span.parentSpanId === root.spanId);
    assert.ok(root); assert.ok(generation); assert.equal(attribute(root, "langfuse.observation.metadata.outcome"), "succeeded");
    assert.equal(attribute(root, "langfuse.observation.type"), "chain");
    assert.deepEqual(JSON.parse(attribute(root, "langfuse.observation.input")), { sourceMode: runId === fetched.run.id ? "fetched" : "user_pasted", provider: "openrouter", model: "deepseek/deepseek-v4-flash", promptVersion: "job-entry-v2" });
    assert.deepEqual(JSON.parse(attribute(root, "langfuse.observation.output")), { status: "succeeded", result: "application_created" });
    assert.equal(attribute(generation, "langfuse.observation.metadata.cost_source"), "provider_reported");
    if (runId === fetched.run.id) {
      assert.equal(JSON.parse(attribute(generation, "langfuse.observation.input"))[1].content.includes("FETCHED_POSTING_SENTINEL"), true);
      assert.match(attribute(generation, "langfuse.observation.output"), /Engineer/);
    } else {
      assert.equal(attribute(generation, "langfuse.observation.input"), undefined);
      assert.equal(attribute(generation, "langfuse.observation.output"), undefined);
      assert.equal(attribute(generation, "langfuse.observation.metadata.tools"), undefined);
      assert.equal(attribute(generation, "langfuse.observation.metadata.annotations"), undefined);
    }
  }
  assert.equal(JSON.stringify(receiver.requests).includes("PASTED_POSTING_SENTINEL"), false);
  const sourceSpan = spans.find((span) => span.name === "llm.source" && attribute(span, "langfuse.trace.metadata.sourceMode") === "fetched");
  assert.equal(attribute(sourceSpan, "langfuse.observation.type"), "retriever");
  const duplicateRoot = spans.find((span) => span.name === "llm.job_entry" && attribute(span, "langfuse.observation.metadata.outcome") === "duplicate");
  assert.ok(duplicateRoot);
  assert.equal(generations.some((span) => span.parentSpanId === duplicateRoot.spanId), false);
  assert.equal(JSON.stringify(receiver.requests).includes("api-key-sentinel"), false);
  assert.equal(JSON.stringify(receiver.requests).includes("pk-lf-sentinel"), false);
  assert.equal(JSON.stringify(receiver.requests).includes("sk-lf-sentinel"), false);
  assert.equal(JSON.stringify(receiver.requests).includes("Authorization"), false);
  assert.equal(JSON.stringify({ fetched, pasted }).includes("PASTED_POSTING_SENTINEL"), false);
  assert.equal(database.listApplications(db, user.id).length, 2);
});

function attribute(span, key) { return span.attributes.find((item) => item.key === key)?.value?.stringValue; }

test("refused telemetry export cannot delay a successful application write or accounting", async (t) => {
  const logs = [];
  const telemetry = createLangfuseTelemetry({ env: { ...env, LANGFUSE_BASE_URL: "http://127.0.0.1:1/" }, log: { warn: (message) => logs.push(message) }, fetchImpl: async () => { throw new Error("receiver unavailable"); } });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jobadoodledoo-langfuse-outage-"));
  const db = database.openDatabase(path.join(dir, "test.sqlite"));
  t.after(async () => { db.close(); await fs.rm(dir, { recursive: true, force: true }); await telemetry.shutdown(); });
  const user = database.upsertUser(db, { issuer: "test", subject: "outage-user", preferredUsername: "outage-user" });
  database.updateUserSettings(db, user.id, { llm: { enabled: true, activeProvider: "openrouter", activeModel: "deepseek/deepseek-v4-flash" } });
  database.saveProviderCredential(db, user.id, "openrouter", { encrypted_api_key: encryptCredential("outage-api-key", { userId: user.id, provider: "openrouter", key: encryptionKey }), key_hint: "-key", validation_status: "valid", validated_at: new Date().toISOString() });
  const payload = extraction("https://jobs.example.test/outage", "OUTAGE_FIXTURE");
  const provider = { validateCredential: async () => ({}), extractJob: async ({ telemetry, parentSpan }) => {
    const generation = telemetry.startSpan("llm.generation", { parent: parentSpan, attributes: { "langfuse.observation.type": "generation", "langfuse.observation.input": "synthetic" } });
    generation.end();
    return { payload, usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, cost: "0.000004001", raw: {} }, providerRequestIds: ["outage-request"], sourceUrls: [payload.jobLink], warnings: [] };
  } };
  const service = createRunService({ database: { ...database, db }, env, telemetry, provider, pageFetcher: async () => ({ content: "fixture" }), schedule: () => {} });
  const submitted = service.enqueue({ userId: user.id, jobLink: payload.jobLink, dateApplied: "2026-12-09", status: "applied", idempotencyKey: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" });
  await service.processOne();
  const run = database.getLlmRun(db, user.id, submitted.run.id);
  assert.equal(run.status, "succeeded");
  assert.equal(run.costAmountNanos, 4001);
  assert.equal(database.listApplications(db, user.id).length, 1);
  await telemetry.flush();
  assert.ok(logs.some((message) => /export-failed/.test(message)));
});

test("both real adapters trace fetched and pasted runs with provider-specific costs", async (t) => {
  const receiver = await fakeReceiver(); t.after(() => receiver.server.close());
  const telemetry = createLangfuseTelemetry({ env: { ...env, LANGFUSE_BASE_URL: receiver.url }, environment: "ci-smoke", log: { warn() {} } });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jobadoodledoo-langfuse-matrix-"));
  const db = database.openDatabase(path.join(dir, "test.sqlite"));
  t.after(async () => { db.close(); await fs.rm(dir, { recursive: true, force: true }); await telemetry.shutdown(); });
  const user = database.upsertUser(db, { issuer: "test", subject: "matrix-user", preferredUsername: "matrix-user" });
  for (const provider of ["openrouter", "openai"]) database.saveProviderCredential(db, user.id, provider, {
    encrypted_api_key: encryptCredential(`${provider}-credential-sentinel`, { userId: user.id, provider, key: encryptionKey }),
    key_hint: "tinel", validation_status: "valid", validated_at: new Date().toISOString()
  });
  const adapters = {
    openrouter: { validateCredential: async () => ({}), extractJob: (input) => openrouter.extractJob({ ...input, fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body); assert.match(body.messages[1].content, /MATRIX_OPENROUTER_/);
      const marker = body.messages[1].content.match(/MATRIX_OPENROUTER_[A-Z]+/)[0];
      return { ok: true, status: 200, headers: { get: () => "matrix-or-request" }, json: async () => ({ id: "matrix-or-id", model: input.modelId, choices: [{ message: { content: JSON.stringify(extraction(input.jobLink, marker)) } }], usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40, cost: 0.000021001 } }) };
    } }) },
    openai: { validateCredential: async () => ({}), extractJob: (input) => require("../lib/llm/providers/openai").extractJob({ ...input, fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body); assert.match(body.input, /MATRIX_OPENAI_/);
      const marker = body.input.match(/MATRIX_OPENAI_[A-Z]+/)[0];
      return { ok: true, status: 200, headers: { get: () => "matrix-oa-request" }, json: async () => ({ id: "matrix-oa-id", model: input.modelId, output_text: JSON.stringify(extraction(input.jobLink, marker)), usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 } }) };
    } }) }
  };
  const service = createRunService({ database: { ...database, db }, env, telemetry, providers: adapters, schedule: () => {}, pageFetcher: async (url) => ({ url, content: "MATRIX_OPENROUTER_FETCHED MATRIX_OPENAI_FETCHED" }) });
  const cases = [
    { provider: "openrouter", model: "deepseek/deepseek-v4-flash", mode: "fetched", marker: "MATRIX_OPENROUTER_FETCHED", key: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", expectedCost: 21001 },
    { provider: "openrouter", model: "deepseek/deepseek-v4-flash", mode: "user_pasted", marker: "MATRIX_OPENROUTER_PASTED", key: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", expectedCost: 21001 },
    { provider: "openai", model: "gpt-6-luna", mode: "fetched", marker: "MATRIX_OPENAI_FETCHED", key: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", expectedCost: 35000 },
    { provider: "openai", model: "gpt-6-luna", mode: "user_pasted", marker: "MATRIX_OPENAI_PASTED", key: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", expectedCost: 35000 }
  ];
  for (const item of cases) {
    database.updateUserSettings(db, user.id, { llm: { enabled: true, activeProvider: item.provider, activeModel: item.model } });
    const jobLink = `https://jobs.example.test/${item.key.slice(0, 8)}`;
    const queued = service.enqueue({ userId: user.id, sourceMode: item.mode, ...(item.mode === "user_pasted" ? { sourceText: `Posting ${item.marker}` } : {}), jobLink, dateApplied: "2026-12-09", status: "applied", idempotencyKey: item.key });
    await service.processOne();
    const run = database.getLlmRun(db, user.id, queued.run.id);
    assert.equal(run.status, "succeeded"); assert.equal(run.costAmountNanos, item.expectedCost);
    assert.equal(database.getLlmRunSource(db, user.id, run.id), null);
  }
  await telemetry.flush();
  const spans = receiver.requests.flatMap((request) => request.body.resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans)));
  const generations = spans.filter((span) => attribute(span, "langfuse.observation.type") === "generation");
  assert.equal(generations.length, 4);
  for (const item of cases) {
    const root = spans.find((span) => span.name === "llm.job_entry" && attribute(span, "langfuse.trace.metadata.sourceMode") === item.mode && attribute(span, "langfuse.trace.metadata.provider") === item.provider && span.parentSpanId === undefined && attribute(span, "langfuse.observation.metadata.outcome") === "succeeded" && attribute(span, "langfuse.trace.metadata.runId"));
    const matching = generations.find((span) => span.parentSpanId === root?.spanId && attribute(span, "gen_ai.system") === item.provider);
    assert.ok(root); assert.ok(matching);
    assert.equal(root.attributes.some((entry) => entry.key === "langfuse.observation.cost_details"), false);
    const input = attribute(matching, "langfuse.observation.input");
    if (item.mode === "user_pasted") {
      assert.equal(input, undefined);
      assert.equal(attribute(matching, "langfuse.observation.output"), undefined);
      assert.equal(JSON.stringify(receiver.requests).includes(item.marker), false);
    } else assert.match(input, new RegExp(item.marker));
    assert.equal(attribute(matching, "langfuse.observation.metadata.cost_source"), item.provider === "openrouter" ? "provider_reported" : "app_estimate");
    const costs = JSON.parse(attribute(matching, "langfuse.observation.cost_details"));
    assert.equal(costs.total, item.provider === "openrouter" ? 0.000021001 : 0.000035);
  }
  const payloads = JSON.stringify(receiver.requests);
  for (const sentinel of ["openrouter-credential-sentinel", "openai-credential-sentinel", "pk-lf-sentinel", "sk-lf-sentinel"]) assert.equal(payloads.includes(sentinel), false);
});

test("repair emits two billable generations and malformed JSON remains visible on its failed generation", async (t) => {
  const receiver = await fakeReceiver(); t.after(() => receiver.server.close());
  const telemetry = createLangfuseTelemetry({ env: { ...env, LANGFUSE_BASE_URL: receiver.url }, environment: "evaluation", log: { warn() {} } });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jobadoodledoo-langfuse-repair-"));
  const db = database.openDatabase(path.join(dir, "test.sqlite"));
  t.after(async () => { db.close(); await fs.rm(dir, { recursive: true, force: true }); await telemetry.shutdown(); });
  const user = database.upsertUser(db, { issuer: "test", subject: "repair-user", preferredUsername: "repair-user" });
  database.updateUserSettings(db, user.id, { llm: { enabled: true, activeProvider: "openrouter", activeModel: "deepseek/deepseek-v4-flash" } });
  database.saveProviderCredential(db, user.id, "openrouter", { encrypted_api_key: encryptCredential("repair-api-key", { userId: user.id, provider: "openrouter", key: encryptionKey }), key_hint: "-key", validation_status: "valid", validated_at: new Date().toISOString() });
  let calls = 0;
  const provider = { validateCredential: async () => ({}), extractJob: (input) => openrouter.extractJob({ ...input, fetchImpl: async () => {
    calls++;
    const body = calls === 1 ? { company: "Partial" } : extraction(input.jobLink, "REPAIRED_MARKER");
    return { ok: true, status: 200, headers: { get: () => `repair-request-${calls}` }, json: async () => ({ id: `repair-id-${calls}`, model: input.modelId, choices: [{ message: { content: JSON.stringify(body) } }], usage: { prompt_tokens: 15, completion_tokens: 6, total_tokens: 21, cost: 0.000004 } }) };
  } }) };
  const service = createRunService({ database: { ...database, db }, env, telemetry, provider, pageFetcher: async (url) => ({ url, content: "REPAIR_POSTING" }), schedule: () => {} });
  const repaired = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/repaired", dateApplied: "2026-12-09", status: "applied", idempotencyKey: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" });
  await service.processOne();
  const repairedRun = database.getLlmRun(db, user.id, repaired.run.id);
  assert.equal(repairedRun.status, "succeeded"); assert.equal(repairedRun.costAmountNanos, 8000); assert.equal(calls, 2);

  const malformedProvider = { validateCredential: async () => ({}), extractJob: (input) => openrouter.extractJob({ ...input, fetchImpl: async () => ({
    ok: true, status: 200, headers: { get: () => "malformed-request" }, json: async () => ({ id: "malformed-id", model: input.modelId, choices: [{ message: { content: "MALFORMED_JSON_SENTINEL" } }], usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12, cost: 0.000003 } })
  }) }) };
  const malformedService = createRunService({ database: { ...database, db }, env, telemetry, provider: malformedProvider, pageFetcher: async (url) => ({ url, content: "MALFORMED_POSTING" }), schedule: () => {} });
  const malformed = malformedService.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/malformed", dateApplied: "2026-12-09", status: "applied", idempotencyKey: "ffffffff-ffff-4fff-8fff-ffffffffffff" });
  await malformedService.processOne();
  const failedRun = database.getLlmRun(db, user.id, malformed.run.id);
  assert.equal(failedRun.status, "failed"); assert.equal(failedRun.errorCode, "OUTPUT_INVALID"); assert.equal(failedRun.costAmountNanos, 3000);
  await telemetry.flush();
  const spans = receiver.requests.flatMap((request) => request.body.resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans)));
  const generations = spans.filter((span) => attribute(span, "langfuse.observation.type") === "generation");
  const repair = generations.filter((span) => attribute(span, "langfuse.trace.metadata.runId") === repaired.run.id);
  assert.equal(repair.length, 2);
  assert.equal(repair.reduce((sum, span) => sum + JSON.parse(attribute(span, "langfuse.observation.cost_details")).total, 0), 0.000008);
  assert.equal(repair.some((span) => attribute(span, "langfuse.observation.cost_details")?.includes("total")), true);
  assert.deepEqual(repair.map((span) => attribute(span, "langfuse.observation.metadata.attempt")).sort(), ["initial", "repair"]);
  const malformedGeneration = generations.find((span) => attribute(span, "langfuse.trace.metadata.runId") === malformed.run.id && attribute(span, "langfuse.observation.status_message") === "OUTPUT_INVALID");
  assert.equal(malformedGeneration?.attributes.find((entry) => entry.key === "langfuse.observation.output")?.value?.stringValue.includes("MALFORMED_JSON_SENTINEL"), true);
  assert.equal(JSON.parse(attribute(malformedGeneration, "langfuse.observation.cost_details")).total, 0.000003);
  const usageDetails = JSON.parse(attribute(malformedGeneration, "langfuse.observation.usage_details"));
  assert.equal(usageDetails.input, 9); assert.equal(usageDetails.output, 3); assert.equal(usageDetails.total, 12);
  assert.equal(database.listApplications(db, user.id).length, 1);
});

test("provider timeout and throttling preserve safe failed run outcomes", async (t) => {
  const receiver = await fakeReceiver(); t.after(() => receiver.server.close());
  const telemetry = createLangfuseTelemetry({ env: { ...env, LANGFUSE_BASE_URL: receiver.url }, log: { warn() {} } });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jobadoodledoo-langfuse-errors-"));
  const db = database.openDatabase(path.join(dir, "test.sqlite"));
  t.after(async () => { db.close(); await fs.rm(dir, { recursive: true, force: true }); await telemetry.shutdown(); });
  const user = database.upsertUser(db, { issuer: "test", subject: "errors-user", preferredUsername: "errors-user" });
  database.updateUserSettings(db, user.id, { llm: { enabled: true, activeProvider: "openrouter", activeModel: "deepseek/deepseek-v4-flash" } });
  database.saveProviderCredential(db, user.id, "openrouter", { encrypted_api_key: encryptCredential("error-api-key", { userId: user.id, provider: "openrouter", key: encryptionKey }), key_hint: "-key", validation_status: "valid", validated_at: new Date().toISOString() });
  const serviceFor = (fetchImpl) => createRunService({ database: { ...database, db }, env, telemetry, schedule: () => {}, pageFetcher: async (url) => ({ url, content: "ERROR_POSTING" }), provider: {
    validateCredential: async () => ({}), extractJob: (input) => openrouter.extractJob({ ...input, fetchImpl })
  } });
  const throttle = serviceFor(async () => ({ ok: false, status: 429, headers: { get: () => "throttle-request" }, json: async () => ({ error: { message: "provider throttle private detail" } }) }));
  const throttled = throttle.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/throttle", dateApplied: "2026-12-09", status: "applied", idempotencyKey: "11111111-1111-4111-8111-111111111111" });
  await throttle.processOne();
  assert.equal(database.getLlmRun(db, user.id, throttled.run.id).errorCode, "RATE_LIMITED");
  const timeout = serviceFor(async () => { const error = new Error("private timeout detail"); error.name = "AbortError"; throw error; });
  const timed = timeout.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/timeout", dateApplied: "2026-12-09", status: "applied", idempotencyKey: "22222222-2222-4222-8222-222222222222" });
  await timeout.processOne();
  assert.equal(database.getLlmRun(db, user.id, timed.run.id).errorCode, "PROVIDER_TIMEOUT");
  await telemetry.flush();
  const spans = receiver.requests.flatMap((request) => request.body.resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans)));
  assert.equal(spans.filter((span) => span.name === "llm.generation").length, 2);
  assert.equal(JSON.stringify(receiver.requests).includes("private timeout detail"), false);
  assert.equal(JSON.stringify(receiver.requests).includes("provider throttle private detail"), false);
  assert.equal(database.listApplications(db, user.id).length, 0);
});

test("parallel run prompts, outputs, costs, and trace parents stay isolated", async (t) => {
  const receiver = await fakeReceiver(); t.after(() => receiver.server.close());
  const telemetry = createLangfuseTelemetry({ env: { ...env, LANGFUSE_BASE_URL: receiver.url }, log: { warn() {} } });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jobadoodledoo-langfuse-parallel-"));
  const db = database.openDatabase(path.join(dir, "test.sqlite"));
  t.after(async () => { db.close(); await fs.rm(dir, { recursive: true, force: true }); await telemetry.shutdown(); });
  const user = database.upsertUser(db, { issuer: "test", subject: "parallel-user", preferredUsername: "parallel-user" });
  database.updateUserSettings(db, user.id, { llm: { enabled: true, activeProvider: "openrouter", activeModel: "deepseek/deepseek-v4-flash" } });
  database.saveProviderCredential(db, user.id, "openrouter", { encrypted_api_key: encryptCredential("parallel-api-key", { userId: user.id, provider: "openrouter", key: encryptionKey }), key_hint: "-key", validation_status: "valid", validated_at: new Date().toISOString() });
  const pending = [];
  let resolveBoth;
  const bothStarted = new Promise((resolve) => { resolveBoth = resolve; });
  const provider = { validateCredential: async () => ({}), extractJob: (input) => openrouter.extractJob({ ...input, fetchImpl: async (_url, options) => {
    const body = JSON.parse(options.body); const content = body.messages[1].content;
    const marker = content.match(/PARALLEL_[AB]/)?.[0];
    pending.push({ marker, input, content }); if (pending.length === 2) resolveBoth();
    await bothStarted;
    return { ok: true, status: 200, headers: { get: () => `request-${marker}` }, json: async () => ({ id: `id-${marker}`, model: input.modelId, choices: [{ message: { content: JSON.stringify(extraction(input.jobLink, marker)) } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: marker === "PARALLEL_A" ? 0.000005 : 0.000007 } }) };
  } }) };
  const service = createRunService({ database: { ...database, db }, env, telemetry, provider, schedule: () => {}, pageFetcher: async (url) => ({ url, content: url.endsWith("a") ? "PARALLEL_A" : "PARALLEL_B" }) });
  const a = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/a", dateApplied: "2026-12-09", status: "applied", idempotencyKey: "33333333-3333-4333-8333-333333333333" });
  const b = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/b", dateApplied: "2026-12-09", status: "applied", idempotencyKey: "44444444-4444-4444-8444-444444444444" });
  await Promise.all([service.processOne(), service.processOne()]);
  assert.equal(database.getLlmRun(db, user.id, a.run.id).costAmountNanos, 5000);
  assert.equal(database.getLlmRun(db, user.id, b.run.id).costAmountNanos, 7000);
  await telemetry.flush();
  const spans = receiver.requests.flatMap((request) => request.body.resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans)));
  const generations = spans.filter((span) => span.name === "llm.generation"); assert.equal(generations.length, 2);
  for (const marker of ["PARALLEL_A", "PARALLEL_B"]) {
    const generation = generations.find((span) => attribute(span, "langfuse.observation.input").includes(marker));
    const root = spans.find((span) => span.spanId === generation?.parentSpanId);
    assert.ok(generation); assert.ok(root);
    assert.match(attribute(generation, "langfuse.observation.output"), new RegExp(marker));
    assert.equal(attribute(generation, "langfuse.trace.metadata.runId"), attribute(root, "langfuse.trace.metadata.runId"));
  }
});

test("disabled and invalid tracing preserve identical application data and exact SQLite cost", async (t) => {
  const receiver = await fakeReceiver(); t.after(() => receiver.server.close());
  let requestCount = 0;
  const disabled = createLangfuseTelemetry({ env: { LANGFUSE_ENABLED: "false" }, fetchImpl: async () => { requestCount++; throw new Error("must not export"); } });
  const invalid = createLangfuseTelemetry({ env: { LANGFUSE_ENABLED: "true", LANGFUSE_BASE_URL: "http://example.org/", LANGFUSE_PUBLIC_KEY: "pk-invalid", LANGFUSE_SECRET_KEY: "sk-invalid" }, log: { warn() {} }, fetchImpl: async () => { requestCount++; throw new Error("must not export"); } });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jobadoodledoo-langfuse-noop-"));
  const db = database.openDatabase(path.join(dir, "test.sqlite"));
  t.after(async () => { db.close(); await fs.rm(dir, { recursive: true, force: true }); await disabled.shutdown(); await invalid.shutdown(); });
  const applications = [];
  const requests = [];
  for (const [index, telemetry] of [disabled, invalid].entries()) {
    const user = database.upsertUser(db, { issuer: "test", subject: `no-op-${index}`, preferredUsername: `no-op-${index}` });
    database.updateUserSettings(db, user.id, { llm: { enabled: true, activeProvider: "openrouter", activeModel: "deepseek/deepseek-v4-flash" } });
    database.saveProviderCredential(db, user.id, "openrouter", { encrypted_api_key: encryptCredential(`no-op-key-${index}`, { userId: user.id, provider: "openrouter", key: encryptionKey }), key_hint: "ndex", validation_status: "valid", validated_at: new Date().toISOString() });
    const jobLink = "https://jobs.example.test/noop";
    const provider = { extractJob: async (input) => {
      requests.push({ jobLink: input.jobLink, sourceContent: input.sourceContent, telemetry: input.telemetry });
      return { payload: extraction(jobLink, "NOOP_FIXTURE"), usage: { promptTokens: 12, completionTokens: 6, totalTokens: 18, cost: "0.000009876", raw: {} }, providerRequestIds: ["noop-request"], sourceUrls: [jobLink], warnings: [] };
    } };
    const service = createRunService({ database: { ...database, db }, env, telemetry, provider, pageFetcher: async (url) => ({ url, content: "NOOP_SOURCE" }), schedule: () => {} });
    const queued = service.enqueue({ userId: user.id, jobLink, dateApplied: "2026-12-09", status: "applied", idempotencyKey: index === 0 ? "55555555-5555-4555-8555-555555555555" : "66666666-6666-4666-8666-666666666666" });
    await service.processOne();
    const run = database.getLlmRun(db, user.id, queued.run.id);
    assert.equal(run.status, "succeeded"); assert.equal(run.costAmountNanos, 9876);
    const app = database.listApplications(db, user.id)[0];
    applications.push({ source: app.source, jobLink: app.jobLink, company: app.company, role: app.role, jobDescription: app.jobDescription, jobDetails: app.jobDetails, status: app.status });
  }
  assert.deepEqual(applications[0], applications[1]);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(requests[0].telemetry, undefined);
  await disabled.flush(); await invalid.flush();
  assert.equal(requestCount, 0);
  assert.equal(receiver.requests.length, 0);
});
