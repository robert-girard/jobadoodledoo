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

const { server, ensureStore, loadStore, normalizeUrlForMatch } = require("../server");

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
