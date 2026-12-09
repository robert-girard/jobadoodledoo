const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const database = require("../lib/database");
const { encryptCredential } = require("../lib/llm/credential-crypto");
const { createRunService, configuredConcurrency, decimalToNanos, nanosToDecimal, runLogEvent } = require("../lib/llm/run-service");
const { PRICING_VERSION } = require("../lib/llm/openai-pricing");

const key = Buffer.alloc(32, 3);
const env = { LLM_CREDENTIAL_ENCRYPTION_KEY: key.toString("base64") };
const pageFetcher = async (url) => ({ url, content: "TITLE: Example job\nVISIBLE TEXT: Example engineering job description." });

async function withService(fn, telemetry) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jobadoodledoo-llm-runs-"));
  const db = database.openDatabase(path.join(dir, "test.sqlite"));
  const user = database.upsertUser(db, { issuer: "test", subject: "user", preferredUsername: "user" });
  database.updateUserSettings(db, user.id, { llm: { enabled: true, activeProvider: "openrouter", activeModel: "deepseek/deepseek-v4-flash" } });
  database.saveProviderCredential(db, user.id, "openrouter", { encrypted_api_key: encryptCredential("secret", { userId: user.id, provider: "openrouter", key }), key_hint: "cret", validation_status: "valid", validated_at: new Date().toISOString() });
  const calls = [];
  const provider = { extractJob: async (input) => { calls.push(input); return successfulResult(input.jobLink); } };
  const service = createRunService({ database: { ...database, db }, provider, pageFetcher, env, schedule: () => {}, telemetry });
  try { await fn({ db, user, service, calls }); } finally { db.close(); await fs.rm(dir, { recursive: true, force: true }); }
}

function successfulResult(jobLink) {
  return {
    payload: { source: "Example", jobLink, sourceUrls: [jobLink], company: "Example", companySite: "", role: "Engineer", salary: "", workMode: "unknown", officeFrequency: "", jobDescription: "", notes: "", warnings: [], jobDetails: { summary: ["This engineering role supports a public product platform.", "The position owns delivery and production reliability."], responsibilities: [], requiredQualifications: [], preferredQualifications: [], educationExperience: [], benefits: [], compensation: [], workMode: [], hiringNotes: [], sourceNotes: [`Source: ${jobLink}`] } },
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, cost: "0.001234567", raw: { cost: "0.001234567" } }, providerRequestIds: ["request-1"], sourceUrls: [jobLink], warnings: []
  };
}

test("cost nanounit conversion is exact", () => {
  assert.equal(decimalToNanos("0.001234567"), 1234567);
  assert.equal(nanosToDecimal(1234567), "0.001234567");
  assert.equal(nanosToDecimal(1000000000), "1");
  assert.throws(() => decimalToNanos("0.0000000001"));
});

test("worker concurrency defaults safely and caps configured values", () => {
  assert.equal(configuredConcurrency(undefined), 1);
  assert.equal(configuredConcurrency("3"), 3);
  assert.equal(configuredConcurrency("0"), 1);
  assert.equal(configuredConcurrency("not-a-number"), 1);
  assert.equal(configuredConcurrency("99"), 8);
});

test("structured run events omit URLs, credentials, prompts, and raw model output", () => {
  const event = runLogEvent({ id: "run-1", userId: "user-1", provider: "openrouter", model: "z-ai/glm-5.2", promptVersion: "job-entry-v1", status: "failed", promptTokens: 1, completionTokens: 2, totalTokens: 3, costAmountNanos: 4, costUnit: "USD", errorCode: "OUTPUT_INVALID", submittedUrl: "https://private.example.test/job?secret=1", usage: { apiKey: "secret" } }, 25);
  const value = JSON.stringify(event);
  assert.equal(event.event, "llm_job_entry_run");
  assert.equal(event.userHash.length, 16);
  assert.equal(event.failureKind, null);
  assert.equal(event.failureStage, null);
  assert.equal(value.includes("private.example.test"), false);
  assert.equal(value.includes("secret"), false);
  assert.equal(value.includes("user-1"), false);
});

test("run service is idempotent, creates one application, and preserves exact provider cost", async () => {
  await withService(async ({ db, user, service, calls }) => {
    const input = { userId: user.id, jobLink: "https://jobs.example.test/1", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
    const first = service.enqueue(input);
    const repeated = service.enqueue(input);
    assert.equal(first.created, true);
    assert.equal(repeated.created, false);
    await service.processOne();
    const run = database.getLlmRun(db, user.id, first.run.id);
    assert.equal(run.status, "succeeded");
    assert.equal(run.costAmountNanos, 1234567);
    assert.equal(database.listApplications(db, user.id).length, 1);
    assert.equal(database.listApplications(db, user.id)[0].dateApplied, "2026-07-13");
    assert.equal(calls.length, 1);
    assert.match(calls[0].sourceContent, /VISIBLE TEXT/);
    assert.equal(calls[0].limits.timeoutMs <= 60_000 && calls[0].limits.timeoutMs > 59_900, true);
    assert.deepEqual(database.listLlmCosts(db, user.id), [{ provider: "openrouter", model: "deepseek/deepseek-v4-flash", unit: "USD", status: "succeeded", runCount: 1, costAmountNanos: 1234567, costIsEstimated: false, costPricingVersion: null, lastUsedAt: run.createdAt }]);
  });
});

test("run service detects existing URLs before provider spend", async () => {
  await withService(async ({ db, user, service, calls }) => {
    const application = database.createApplication(db, user.id, { dateApplied: "2026-07-13", source: "Example", jobLink: "https://jobs.example.test/1", company: "Example", role: "Engineer", workMode: "unknown", status: "applied" });
    const result = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/1", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" });
    assert.equal(result.run.status, "duplicate");
    assert.equal(result.run.applicationId, application.id);
    assert.equal(await service.processOne(), false);
    assert.equal(calls.length, 0);
  });
});

test("pasted source runs bypass safe fetching, retain provenance, and delete temporary source after success", async () => {
  await withService(async ({ db, user }) => {
    let fetched = false;
    const calls = [];
    const service = createRunService({
      database: { ...database, db }, env, schedule: () => {},
      pageFetcher: async () => { fetched = true; throw new Error("must not fetch pasted source"); },
      provider: { extractJob: async (input) => { calls.push(input); return successfulResult(input.jobLink); } }
    });
    const result = service.enqueue({ userId: user.id, sourceMode: "user_pasted", sourceText: "  TITLE: Pasted Role\r\nVISIBLE TEXT: User-provided posting.  ", jobLink: "https://jobs.example.test/pasted", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "98989898-9898-4989-8989-989898989898" });
    assert.equal(result.run.sourceMode, "user_pasted");
    assert.equal(database.getLlmRunSource(db, user.id, result.run.id).includes("User-provided posting"), false);
    await service.processOne();
    const run = database.getLlmRun(db, user.id, result.run.id);
    assert.equal(fetched, false);
    assert.equal(calls[0].sourceContent, "TITLE: Pasted Role\nVISIBLE TEXT: User-provided posting.");
    assert.equal(run.status, "succeeded");
    assert.equal(database.getLlmRunSource(db, user.id, result.run.id), null);
    assert.match(run.warnings.join(" "), /pasted by the user/);
    assert.match(database.listApplications(db, user.id)[0].jobDetails.sourceNotes.join(" "), /user-provided/);
  });
});

test("pasted source validation rejects missing, oversized, and fetched-mode text", async () => {
  await withService(async ({ user, service }) => {
    const base = { userId: user.id, jobLink: "https://jobs.example.test/pasted", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "97979797-9797-4979-8979-979797979797" };
    assert.throws(() => service.enqueue({ ...base, sourceMode: "user_pasted" }), /Pasted job posting text is required/);
    assert.throws(() => service.enqueue({ ...base, sourceMode: "fetched", sourceText: "unexpected" }), /only allowed/);
    assert.throws(() => service.enqueue({ ...base, sourceMode: "user_pasted", sourceText: "x".repeat(80_001) }), /80,000/);
  });
});

test("invalid provider output records a failed run and creates no application", async () => {
  await withService(async ({ db, user }) => {
    const service = createRunService({ database: { ...database, db }, env, pageFetcher, schedule: () => {}, provider: { extractJob: async () => ({ payload: { nope: true }, usage: { cost: "0.1", raw: {} }, warnings: [] }) } });
    const result = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/1", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" });
    await service.processOne();
    const run = database.getLlmRun(db, user.id, result.run.id);
    assert.equal(run.status, "failed");
    assert.equal(run.errorCode, "OUTPUT_INVALID");
    assert.equal(run.costAmountNanos, 200000000);
    assert.equal(database.listApplications(db, user.id).length, 0);
  });
});

test("unexpected failures expose a safe processing stage without raw details", async () => {
  await withService(async ({ db, user }) => {
    const service = createRunService({ database: { ...database, db }, env, pageFetcher, schedule: () => {}, provider: { extractJob: async () => { throw new Error("provider raw response: secret source content"); } } });
    const result = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/stage", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "78787878-7878-4878-8878-787878787878" });
    await service.processOne();
    const run = database.getLlmRun(db, user.id, result.run.id);
    assert.equal(run.errorCode, "EXTRACT_FAILED");
    assert.equal(run.errorMessage, "The LLM provider could not extract job details. Try again or use Paste posting text.");
  });
});

test("whole-run duration limit aborts before extraction and creates no application", async () => {
  await withService(async ({ db, user }) => {
    const service = createRunService({
      database: { ...database, db }, env, pageFetcher, schedule: () => {},
      setTimer: (callback) => { callback(); return 1; }, clearTimer: () => {},
      provider: { extractJob: async () => assert.fail("must not extract after the run deadline") }
    });
    const result = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/deadline", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "12121212-1212-4121-8121-121212121212" });
    await service.processOne();
    const run = database.getLlmRun(db, user.id, result.run.id);
    assert.equal(run.status, "failed");
    assert.equal(run.errorCode, "RUN_TIMEOUT");
    assert.equal(database.listApplications(db, user.id).length, 0);
  });
});

test("run service repairs malformed extraction once without another web-search request", async () => {
  await withService(async ({ db, user }) => {
    let calls = 0;
    const service = createRunService({ database: { ...database, db }, env, pageFetcher, schedule: () => {}, provider: { extractJob: async (input) => {
      calls += 1;
      if (calls === 1) return { payload: { malformed: true }, usage: { cost: "0.01", raw: {} }, providerRequestIds: ["initial"], warnings: [] };
      assert.equal(input.repairErrors.length > 0, true);
      return successfulResult(input.jobLink);
    } } });
    const result = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/repair", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "ffffffff-ffff-4fff-8fff-ffffffffffff" });
    await service.processOne();
    const run = database.getLlmRun(db, user.id, result.run.id);
    assert.equal(calls, 2);
    assert.equal(run.status, "succeeded");
    assert.equal(run.costAmountNanos, 11234567);
    assert.deepEqual(run.providerRequestIds, ["initial", "request-1"]);
  });
});

test("repair aggregation sums estimated cost and preserves matching pricing metadata", async () => {
  await withService(async ({ db, user }) => {
    let calls = 0;
    const service = createRunService({ database: { ...database, db }, env, pageFetcher, schedule: () => {}, provider: { extractJob: async (input) => {
      calls += 1;
      const usage = calls === 1
        ? { promptTokens: 100, completionTokens: 50, totalTokens: 150, cost: "0.001", costIsEstimated: true, costPricingVersion: PRICING_VERSION, raw: { input_tokens: 100, output_tokens: 50 } }
        : { promptTokens: 200, completionTokens: 100, totalTokens: 300, cost: "0.002", costIsEstimated: true, costPricingVersion: PRICING_VERSION, raw: { input_tokens: 200, output_tokens: 100 } };
      if (calls === 1) return { payload: { malformed: true }, usage, providerRequestIds: ["initial"], warnings: [] };
      return { ...successfulResult(input.jobLink), usage, providerRequestIds: ["repair"] };
    } } });
    const result = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/estimated-repair", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "56565656-5656-4656-8656-565656565656" });
    await service.processOne();
    const run = database.getLlmRun(db, user.id, result.run.id);
    assert.equal(run.status, "succeeded");
    assert.equal(run.costAmountNanos, 3000000);
    assert.equal(run.costIsEstimated, true);
    assert.equal(run.costPricingVersion, PRICING_VERSION);
    assert.equal(run.promptTokens, 300);
    assert.deepEqual(run.providerRequestIds, ["initial", "repair"]);
  });
});

test("a failed repair retains the initial billable attempt cost", async () => {
  await withService(async ({ db, user }) => {
    let calls = 0;
    const service = createRunService({ database: { ...database, db }, env, pageFetcher, schedule: () => {}, provider: { extractJob: async () => {
      calls += 1;
      if (calls === 1) return { payload: { malformed: true }, usage: { cost: "0.01", raw: {} }, providerRequestIds: ["initial"], warnings: [] };
      const error = new Error("outage"); error.code = "PROVIDER_UNAVAILABLE"; throw error;
    } } });
    const result = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/repair-fail", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "abababab-abab-4bab-8bab-abababababab" });
    await service.processOne();
    const run = database.getLlmRun(db, user.id, result.run.id);
    assert.equal(run.status, "failed");
    assert.equal(run.errorCode, "PROVIDER_UNAVAILABLE");
    assert.equal(run.costAmountNanos, 10000000);
    assert.deepEqual(run.providerRequestIds, ["initial"]);
  });
});

test("cost budget stops an invalid extraction before a repair request", async () => {
  await withService(async ({ db, user }) => {
    database.updateUserSettings(db, user.id, { llm: { enabled: true, activeProvider: "openrouter", activeModel: "deepseek/deepseek-v4-flash", maxRunCostUsd: "0.25" } });
    let calls = 0;
    const service = createRunService({ database: { ...database, db }, env, pageFetcher, schedule: () => {}, provider: { extractJob: async () => {
      calls += 1;
      return { payload: { malformed: true }, usage: { cost: "0.25", raw: {} }, providerRequestIds: ["initial"], warnings: [] };
    } } });
    const result = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/budget-repair", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "11111111-1111-4111-8111-111111111111" });
    await service.processOne();
    const run = database.getLlmRun(db, user.id, result.run.id);
    assert.equal(calls, 1);
    assert.equal(run.status, "failed");
    assert.equal(run.errorCode, "COST_BUDGET_REACHED");
    assert.equal(run.costAmountNanos, 250000000);
  });
});

test("cost budget rejects a completed extraction over the configured amount", async () => {
  await withService(async ({ db, user }) => {
    database.updateUserSettings(db, user.id, { llm: { enabled: true, activeProvider: "openrouter", activeModel: "deepseek/deepseek-v4-flash", maxRunCostUsd: "0.25" } });
    const service = createRunService({ database: { ...database, db }, env, pageFetcher, schedule: () => {}, provider: { extractJob: async (input) => ({ ...successfulResult(input.jobLink), usage: { cost: "0.250000001", raw: {} } }) } });
    const result = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/budget-complete", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "22222222-2222-4222-8222-222222222222" });
    await service.processOne();
    const run = database.getLlmRun(db, user.id, result.run.id);
    assert.equal(run.status, "failed");
    assert.equal(run.errorCode, "COST_BUDGET_EXCEEDED");
    assert.equal(run.costAmountNanos, 250000001);
    assert.equal(database.listApplications(db, user.id).length, 0);
  });
});

test("execution revalidates a credential before provider extraction", async () => {
  await withService(async ({ db, user }) => {
    let extracted = false;
    const service = createRunService({ database: { ...database, db }, env, pageFetcher, schedule: () => {}, provider: {
      validateCredential: async () => { const error = new Error("invalid key"); error.code = "INVALID_API_KEY"; throw error; },
      extractJob: async () => { extracted = true; return successfulResult("https://jobs.example.test/unreachable"); }
    } });
    const result = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/validate", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "12121212-1212-4121-8121-121212121212" });
    await service.processOne();
    assert.equal(extracted, false);
    assert.equal(database.getLlmRun(db, user.id, result.run.id).errorCode, "INVALID_API_KEY");
  });
});

test("restart recovery retries only unspent running jobs", async () => {
  await withService(async ({ db, user, service }) => {
    const first = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/1", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" });
    const second = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/2", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" });
    database.claimNextLlmRun(db);
    database.claimNextLlmRun(db);
    db.prepare("UPDATE llm_job_entry_runs SET provider_request_ids_json = '[\"spent\"]' WHERE id = ?").run(second.run.id);
    assert.equal(service.recover(), 2);
    assert.equal(database.getLlmRun(db, user.id, first.run.id).status, "queued");
    assert.equal(database.getLlmRun(db, user.id, second.run.id).status, "interrupted");
  });
});

test("restart recovery removes pasted source from a non-retriable interrupted run", async () => {
  await withService(async ({ db, user, service }) => {
    const run = service.enqueue({ userId: user.id, sourceMode: "user_pasted", sourceText: "Posting text retained only while active", jobLink: "https://jobs.example.test/recovery-paste", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "dededede-dede-4ede-8ede-dededededede" });
    database.claimNextLlmRun(db);
    db.prepare("UPDATE llm_job_entry_runs SET provider_request_ids_json = '[\"spent\"]' WHERE id = ?").run(run.run.id);
    service.recover();
    assert.equal(database.getLlmRun(db, user.id, run.run.id).status, "interrupted");
    assert.equal(database.getLlmRunSource(db, user.id, run.run.id), null);
  });
});


test("run telemetry carries safe run context, closes spans, and passes attempts to provider", async () => {
  const spans = [];
  const telemetry = { startSpan(name, options = {}) { const span = { name, options, attributes: { ...(options.attributes || {}) }, ended: false, setAttribute(k, v) { this.attributes[k] = v; }, setStatus(status) { this.status = status; }, end() { this.ended = true; } }; spans.push(span); return span; } };
  await withService(async ({ service, calls, user, db }) => {
    const queued = service.enqueue({ userId: user.id, jobLink: "https://jobs.example.test/trace", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
    await service.processOne();
    assert.equal(database.getLlmRun(db, user.id, queued.run.id).status, "succeeded");
    assert.equal(calls[0].attempt, "initial");
    assert.equal(typeof calls[0].telemetry.startSpan, "function");
    assert.equal(calls[0].parentSpan, spans[0]);
  }, telemetry);
  assert.equal(spans[0].name, "llm.job_entry");
  assert.equal(spans[0].attributes["jobadoodledoo.outcome"], "succeeded");
  assert.match(spans[0].attributes["langfuse.trace.metadata.runId"], /^[0-9a-f-]{36}$/i);
  assert.equal(spans[1].options.parent, spans[0]);
  assert.equal(spans[1].attributes["langfuse.trace.metadata.runId"], spans[0].attributes["langfuse.trace.metadata.runId"]);
  assert.equal(spans.every((span) => span.ended), true);
});
