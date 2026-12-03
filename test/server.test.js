const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const dataDir = path.join(os.tmpdir(), `jobadoodledoo-test-${process.pid}`);
process.env.APP_PASSWORD = "test-password";
process.env.SESSION_SECRET = "0123456789abcdef0123456789abcdef";
process.env.AGENT_TOKEN = "test-agent-token";
process.env.DATA_DIR = dataDir;
process.env.LLM_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");

const { server, ensureStore, getDb, loadStore, normalizeUrlForMatch, setOpenRouterCredentialValidator } = require("../server");
const { createApplication, createLlmRun, deleteApplication, findUser, transitionLlmRun } = require("../lib/database");
const { PRICING_VERSION } = require("../lib/llm/openai-pricing");
const { LlmProviderError } = require("../lib/llm/provider-errors");

let baseUrl;

test.before(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
  await ensureStore();
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await fs.rm(dataDir, { recursive: true, force: true });
});

async function request(pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options
  });
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

async function loginHeaders() {
  const { response } = await request("/api/login", { method: "POST", body: JSON.stringify({ password: "test-password" }) });
  assert.equal(response.status, 200);
  return { Cookie: response.headers.get("set-cookie").split(";")[0] };
}

function agentHeaders() {
  return { Authorization: "Bearer test-agent-token" };
}

function applicationPayload(overrides = {}) {
  return {
    dateApplied: "2026-06-14",
    source: "Monster / Lever",
    jobLink: "https://www.monster.com/job-openings/senior-software-engineer--abc",
    sourceUrls: [
      "https://www.monster.com/job-openings/senior-software-engineer--abc",
      "https://jobs.lever.co/example/123"
    ],
    company: "Example Co",
    companySite: "https://example.com",
    role: "Senior Software Engineer",
    salary: "$140,000 - $170,000 CAD",
    workMode: "hybrid",
    officeFrequency: "Toronto office two days/week",
    jobDescription: "SOURCE-DERIVED DETAIL. Role context: example platform role.",
    notes: "Source checked: Monster. Alternate URL retained: https://jobs.lever.co/example/123",
    jobDetails: {
      summary: [
        "This role sits on the platform team building internal developer workflows.",
        "The role owns API, deployment, reliability, and integration work."
      ],
      responsibilities: ["Build platform services.", "Own production reliability."],
      requiredQualifications: ["5+ years software engineering experience."],
      sourceNotes: ["Monster and Lever URLs checked."],
      hiringNotes: ["No sponsorship statement found."]
    },
    status: "applied",
    ...overrides
  };
}

test("health endpoint is public", async () => {
  const { response, body } = await request("/api/health");
  assert.equal(response.status, 200);
  assert.deepEqual(body, { ok: true });
});

test("LLM settings are authenticated, default off, and explain unavailable configuration", async () => {
  const headers = await loginHeaders();
  const unauthenticated = await request("/api/llm/settings");
  assert.equal(unauthenticated.response.status, 401);

  const settings = await request("/api/llm/settings", { headers });
  assert.equal(settings.response.status, 200);
  assert.equal(settings.body.enabled, false);
  assert.deepEqual(settings.body.availability.reasons.map((item) => item.code), [
    "LLM_DISABLED", "PROVIDER_MISSING", "MODEL_MISSING", "API_KEY_MISSING"
  ]);
  assert.equal(JSON.stringify(settings.body).includes("encrypted_api_key"), false);

  const invalid = await request("/api/llm/settings", {
    method: "PUT",
    headers,
    body: JSON.stringify({ enabled: true, activeProvider: "openai", activeModel: "anything" })
  });
  assert.equal(invalid.response.status, 400);

  const saved = await request("/api/llm/settings", {
    method: "PUT",
    headers,
    body: JSON.stringify({ enabled: true, activeProvider: "openrouter", activeModel: "z-ai/glm-5.2" })
  });
  assert.equal(saved.response.status, 200);
  assert.equal(saved.body.activeModel, "z-ai/glm-5.2");
  assert.equal(saved.body.availability.reasons.some((item) => item.code === "LLM_DISABLED"), false);
});

test("LLM credential save validates, masks, and removes the OpenRouter key", async () => {
  const headers = await loginHeaders();
  setOpenRouterCredentialValidator(async () => ({ status: "valid", validatedAt: "2026-07-13T00:00:00.000Z" }));
  try {
    const saved = await request("/api/llm/providers/openrouter/credential", {
      method: "PUT", headers, body: JSON.stringify({ apiKey: "sk-or-credential-secret" })
    });
    assert.equal(saved.response.status, 200);
    assert.equal(saved.body.providers.find((provider) => provider.id === "openrouter").keyHint, "cret");
    assert.equal(JSON.stringify(saved.body).includes("credential-secret"), false);

    const deleted = await request("/api/llm/providers/openrouter/credential", { method: "DELETE", headers });
    assert.equal(deleted.response.status, 204);
    const settings = await request("/api/llm/settings", { headers });
    assert.equal(settings.body.activeProvider, "");
    assert.equal(settings.body.providers.find((provider) => provider.id === "openrouter").configured, false);
  } finally {
    setOpenRouterCredentialValidator();
  }
});

test("an invalid replacement leaves the previously validated credential intact", async () => {
  const headers = await loginHeaders();
  setOpenRouterCredentialValidator(async () => ({ status: "valid", validatedAt: "2026-07-13T00:00:00.000Z" }));
  try {
    const first = await request("/api/llm/providers/openrouter/credential", {
      method: "PUT", headers, body: JSON.stringify({ apiKey: "sk-or-known-good" })
    });
    assert.equal(first.response.status, 200);
    setOpenRouterCredentialValidator(async () => {
      throw new LlmProviderError("INVALID_API_KEY");
    });
    const rejected = await request("/api/llm/providers/openrouter/credential", {
      method: "PUT", headers, body: JSON.stringify({ apiKey: "sk-or-bad-replacement" })
    });
    assert.equal(rejected.response.status, 422);
    assert.deepEqual(rejected.body, { code: "INVALID_API_KEY", error: "The provider rejected the API key. Enter an active key for this provider." });
    const settings = await request("/api/llm/settings", { headers });
    const openrouter = settings.body.providers.find((provider) => provider.id === "openrouter");
    assert.equal(openrouter.configured, true);
    assert.equal(openrouter.keyHint, "good");
    assert.equal(JSON.stringify(settings.body).includes("bad-replacement"), false);
  } finally {
    setOpenRouterCredentialValidator();
  }
});

test("an invalid encryption configuration returns a safe app error", async () => {
  const headers = await loginHeaders();
  const previousKey = process.env.LLM_CREDENTIAL_ENCRYPTION_KEY;
  process.env.LLM_CREDENTIAL_ENCRYPTION_KEY = "invalid-encryption-placeholder";
  try {
    const { response, body } = await request("/api/llm/providers/openai/credential", {
      method: "PUT", headers, body: JSON.stringify({ apiKey: "test-key" })
    });
    assert.equal(response.status, 503);
    assert.equal(body.code, "CREDENTIAL_KEY_UNAVAILABLE");
    assert.match(body.error, /credential encryption is unavailable/);
    assert.doesNotMatch(JSON.stringify(body), /invalid-encryption-placeholder|test-key/);
  } finally {
    process.env.LLM_CREDENTIAL_ENCRYPTION_KEY = previousKey;
  }
});

test("LLM run and cost APIs remain user-scoped and expose only safe run data", async () => {
  const headers = await loginHeaders();
  const user = findUser(getDb(), { username: "robert" });
  const created = createLlmRun(getDb(), user.id, {
    idempotencyKey: "99999999-9999-4999-8999-999999999999", submittedUrl: "https://jobs.example.test/llm", canonicalUrl: "jobs.example.test/llm",
    dateApplied: "2026-07-13", applicationStatus: "applied", provider: "openai", model: "gpt-5.6-luna", promptVersion: "job-entry-v1"
  });
  transitionLlmRun(getDb(), user.id, created.id, "failed", { costAmountNanos: 1234567, costUnit: "USD", costIsEstimated: true,
    costPricingVersion: PRICING_VERSION, errorCode: "OUTPUT_INVALID", errorMessage: "The model returned incomplete job data" });

  const unauthenticated = await request(`/api/llm/job-entry-runs/${created.id}`);
  assert.equal(unauthenticated.response.status, 401);
  const status = await request(`/api/llm/job-entry-runs/${created.id}`, { headers });
  assert.equal(status.response.status, 200);
  assert.equal(status.body.run.errorCode, "OUTPUT_INVALID");
  assert.equal(status.body.run.cost.amount, "0.001234567");
  assert.equal(status.body.run.cost.isEstimated, true);
  assert.equal(status.body.run.cost.pricingVersion, PRICING_VERSION);
  assert.equal(JSON.stringify(status.body).includes("encrypted_api_key"), false);

  const costs = await request("/api/llm/costs", { headers });
  assert.equal(costs.response.status, 200);
  assert.equal(costs.body.groups.some((group) => group.cost.amount === "0.001234567" && group.cost.isEstimated === true && group.cost.pricingVersion === PRICING_VERSION && group.status === "failed"), true);
  const metrics = await request("/api/llm/metrics", { headers });
  assert.equal(metrics.response.status, 200);
  assert.equal(metrics.body.groups.some((group) => group.cost.isEstimated === true && group.cost.pricingVersion === PRICING_VERSION), true);

  const application = createApplication(getDb(), user.id, { dateApplied: "2026-07-13", source: "Example", jobLink: "https://jobs.example.test/generated-cost", company: "Example", role: "Engineer", workMode: "unknown", status: "applied" });
  const succeeded = createLlmRun(getDb(), user.id, { idempotencyKey: "89898989-8989-4989-8989-898989898989", submittedUrl: application.jobLink,
    canonicalUrl: "jobs.example.test/generated-cost", dateApplied: application.dateApplied, applicationStatus: application.status,
    provider: "openai", model: "gpt-5.6-luna", promptVersion: "job-entry-v2" });
  transitionLlmRun(getDb(), user.id, succeeded.id, "running");
  transitionLlmRun(getDb(), user.id, succeeded.id, "succeeded", { applicationId: application.id, costAmountNanos: 400000,
    costUnit: "USD", costIsEstimated: true, costPricingVersion: PRICING_VERSION });
  const applications = await request("/api/applications", { headers });
  const generated = applications.body.applications.find((item) => item.id === application.id);
  assert.equal(generated.llmGeneration.cost.isEstimated, true);
  assert.equal(generated.llmGeneration.cost.pricingVersion, PRICING_VERSION);
  deleteApplication(getDb(), user.id, application.id);
});

test("LLM run submission returns configuration guidance before any provider call", async () => {
  const headers = await loginHeaders();
  const submitted = await request("/api/llm/job-entry-runs", {
    method: "POST", headers,
    body: JSON.stringify({ jobLink: "https://jobs.example.test/unconfigured", dateApplied: "2026-07-13", status: "applied", idempotencyKey: "77777777-7777-4777-8777-777777777777" })
  });
  assert.equal(submitted.response.status, 400);
  assert.equal(submitted.body.error, "LLM-assisted entry is not configured");
});

test("agent endpoint rejects missing bearer token", async () => {
  const { response, body } = await request("/api/agent/applications", {
    method: "POST",
    body: JSON.stringify(applicationPayload())
  });
  assert.equal(response.status, 401);
  assert.equal(body.error, "Missing or invalid agent token");
});

test("agent endpoint validates required fields", async () => {
  const payload = applicationPayload({ company: "" });
  const { response, body } = await request("/api/agent/applications", {
    method: "POST",
    headers: agentHeaders(),
    body: JSON.stringify(payload)
  });
  assert.equal(response.status, 400);
  assert.match(body.error, /company/);
});

test("agent endpoint stores rich application details and source URLs", async () => {
  const { response, body } = await request("/api/agent/applications", {
    method: "POST",
    headers: agentHeaders(),
    body: JSON.stringify(applicationPayload())
  });
  assert.equal(response.status, 201);
  assert.equal(body.created, true);
  assert.equal(body.application.company, "Example Co");
  assert.equal(body.application.jobDetails.summary.length, 2);
  assert.deepEqual(body.application.sourceUrls, [
    "https://www.monster.com/job-openings/senior-software-engineer--abc",
    "https://jobs.lever.co/example/123"
  ]);

  const store = await loadStore();
  assert.equal(store.applications.length, 1);
  assert.equal(store.applications[0].salary, "$140,000 - $170,000 CAD");
});

test("agent endpoint upserts the same job when the primary URL differs", async () => {
  const before = await loadStore();
  const originalId = before.applications[0].id;

  const { response, body } = await request("/api/agent/applications", {
    method: "POST",
    headers: agentHeaders(),
    body: JSON.stringify(
      applicationPayload({
        source: "Lever",
        jobLink: "https://jobs.lever.co/example/123",
        salary: "$150,000 - $180,000 CAD"
      })
    )
  });

  assert.equal(response.status, 200);
  assert.equal(body.created, false);
  assert.equal(body.application.id, originalId);
  assert.equal(body.application.jobLink, "https://jobs.lever.co/example/123");
  assert.equal(body.application.salary, "$150,000 - $180,000 CAD");
  assert.deepEqual(body.application.sourceUrls, [
    "https://www.monster.com/job-openings/senior-software-engineer--abc",
    "https://jobs.lever.co/example/123"
  ]);

  const store = await loadStore();
  assert.equal(store.applications.length, 1);
});

test("LinkedIn URL variants normalize to the same match key", () => {
  assert.equal(
    normalizeUrlForMatch("https://www.linkedin.com/jobs/view/senior-software-engineer-at-example-4356651718/?trackingId=abc"),
    "linkedin:jobs:4356651718"
  );
  assert.equal(normalizeUrlForMatch("https://linkedin.com/jobs/view/4356651718/"), "linkedin:jobs:4356651718");
});
