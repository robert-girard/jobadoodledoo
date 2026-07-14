const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const dataDir = path.join(os.tmpdir(), `jobadoodledoo-authz-test-${process.pid}`);
process.env.DATA_DIR = dataDir;
process.env.DATABASE_FILE = path.join(dataDir, "authz.sqlite");
process.env.OIDC_ISSUER = "https://auth.example.test/realms/jobadoodledoo";
process.env.OIDC_CLIENT_ID = "jobadoodledoo-client";
process.env.OIDC_AUDIENCE = "jobadoodledoo";

const { clearJwksCache } = require("../lib/auth");
const { server, ensureStore, getDb } = require("../server");
const { createLlmRun, findUser } = require("../lib/database");

let baseUrl;
let jwksServer;
let privateKey;

test.before(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
  const { exportJWK, generateKeyPair } = await import("jose");
  const keyPair = await generateKeyPair("RS256");
  privateKey = keyPair.privateKey;
  const jwk = await exportJWK(keyPair.publicKey);
  jwk.kid = "authz-test-key";
  jwk.use = "sig";
  jwk.alg = "RS256";

  jwksServer = http.createServer((req, res) => {
    if (req.url === "/jwks") {
      const body = JSON.stringify({ keys: [jwk] });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => jwksServer.listen(0, "127.0.0.1", resolve));
  process.env.OIDC_JWKS_URI = `http://127.0.0.1:${jwksServer.address().port}/jwks`;

  await ensureStore();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  clearJwksCache();
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  await new Promise((resolve, reject) => jwksServer.close((error) => (error ? reject(error) : resolve())));
  await fs.rm(dataDir, { recursive: true, force: true });
});

async function tokenFor(username, claims = {}) {
  const { SignJWT } = await import("jose");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    email: `${username}@example.test`,
    preferred_username: username,
    name: username,
    ...claims
  })
    .setProtectedHeader({ alg: "RS256", kid: "authz-test-key" })
    .setIssuer("https://auth.example.test/realms/jobadoodledoo")
    .setSubject(`${username}-subject`)
    .setAudience("jobadoodledoo")
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(privateKey);
}

async function request(pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options
  });
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

async function authHeaders(username) {
  return { Authorization: `Bearer ${await tokenFor(username)}` };
}

async function bearerHeaders(token) {
  return { Authorization: `Bearer ${token}` };
}

function applicationPayload(overrides = {}) {
  return {
    dateApplied: "2026-06-14",
    source: "LinkedIn",
    jobLink: "https://www.linkedin.com/jobs/view/example-role-4356651718/",
    company: "Example Co",
    role: "Senior Software Engineer",
    workMode: "remote",
    status: "applied",
    ...overrides
  };
}

test("protected application API requires authentication", async () => {
  const { response, body } = await request("/api/applications");
  assert.equal(response.status, 401);
  assert.equal(body.error, "Authentication required");
});

test("authenticated users only access their own applications", async () => {
  const robertHeaders = await authHeaders("robert");
  const aliceHeaders = await authHeaders("alice");

  const created = await request("/api/applications", {
    method: "POST",
    headers: robertHeaders,
    body: JSON.stringify(applicationPayload())
  });
  assert.equal(created.response.status, 201);
  const applicationId = created.body.application.id;

  const robertList = await request("/api/applications", { headers: robertHeaders });
  assert.equal(robertList.body.applications.length, 1);

  const aliceList = await request("/api/applications", { headers: aliceHeaders });
  assert.equal(aliceList.body.applications.length, 0);

  const aliceUpdate = await request(`/api/applications/${applicationId}`, {
    method: "PUT",
    headers: aliceHeaders,
    body: JSON.stringify(applicationPayload({ salary: "$200,000" }))
  });
  assert.equal(aliceUpdate.response.status, 404);

  const aliceDelete = await request(`/api/applications/${applicationId}`, {
    method: "DELETE",
    headers: aliceHeaders
  });
  assert.equal(aliceDelete.response.status, 404);
});

test("the same normalized listing URL can exist for different users", async () => {
  const robertHeaders = await authHeaders("robert-url");
  const aliceHeaders = await authHeaders("alice-url");

  const robertCreated = await request("/api/applications", {
    method: "POST",
    headers: robertHeaders,
    body: JSON.stringify(applicationPayload())
  });
  const aliceCreated = await request("/api/applications", {
    method: "POST",
    headers: aliceHeaders,
    body: JSON.stringify(applicationPayload())
  });

  assert.equal(robertCreated.response.status, 201);
  assert.equal(aliceCreated.response.status, 201);
  assert.notEqual(robertCreated.body.application.id, aliceCreated.body.application.id);
});

test("LLM run and cost APIs do not leak across OIDC users", async () => {
  const robertHeaders = await authHeaders("llm-robert");
  const aliceHeaders = await authHeaders("llm-alice");
  await request("/api/me", { headers: robertHeaders });
  const robert = findUser(getDb(), { username: "llm-robert" });
  const run = createLlmRun(getDb(), robert.id, {
    idempotencyKey: "11111111-1111-4111-8111-111111111111", submittedUrl: "https://jobs.example.test/one", canonicalUrl: "jobs.example.test/one",
    dateApplied: "2026-07-13", applicationStatus: "applied", provider: "openrouter", model: "z-ai/glm-5.2", promptVersion: "job-entry-v1"
  });
  const otherRun = await request(`/api/llm/job-entry-runs/${run.id}`, { headers: aliceHeaders });
  assert.equal(otherRun.response.status, 404);
  const otherCosts = await request("/api/llm/costs", { headers: aliceHeaders });
  assert.equal(otherCosts.response.status, 200);
  assert.equal(otherCosts.body.groups.length, 0);
});

test("Keycloak-authorized agent token upserts for exactly one mapped user", async () => {
  const agentToken = await tokenFor("jobadoodledoo-agent", {
    jobadoodledoo_agent: true,
    jobadoodledoo_username: "agent-robert",
    jobadoodledoo_user_sub: "agent-robert-subject"
  });
  const agentHeaders = await bearerHeaders(agentToken);

  const created = await request("/api/agent/applications", {
    method: "POST",
    headers: agentHeaders,
    body: JSON.stringify(applicationPayload({ company: "Agent Co" }))
  });
  assert.equal(created.response.status, 201);

  const targetHeaders = await authHeaders("agent-robert");
  const otherHeaders = await authHeaders("agent-alice");
  const targetList = await request("/api/applications", { headers: targetHeaders });
  const otherList = await request("/api/applications", { headers: otherHeaders });

  assert.equal(targetList.body.applications.length, 1);
  assert.equal(targetList.body.applications[0].company, "Agent Co");
  assert.equal(otherList.body.applications.length, 0);
});

test("Keycloak token without agent authorization cannot use agent endpoint", async () => {
  const unprivilegedToken = await tokenFor("not-an-agent", {
    jobadoodledoo_username: "agent-robert"
  });

  const rejected = await request("/api/agent/applications", {
    method: "POST",
    headers: await bearerHeaders(unprivilegedToken),
    body: JSON.stringify(applicationPayload({ company: "Rejected Co" }))
  });

  assert.equal(rejected.response.status, 401);
  assert.equal(rejected.body.error, "Missing or invalid agent token");
});
