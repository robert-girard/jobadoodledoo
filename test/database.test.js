const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  createApplication,
  createLlmRun,
  deleteProviderCredential,
  getProviderCredential,
  getUserSettings,
  deleteApplication,
  getApplication,
  getLlmRun,
  listApplications,
  listLlmCosts,
  openDatabase,
  saveProviderCredential,
  updateUserSettings,
  updateApplication,
  transitionLlmRun,
  upsertApplicationByUrls,
  upsertUser
} = require("../lib/database");

function applicationPayload(overrides = {}) {
  return {
    dateApplied: "2026-06-14",
    source: "LinkedIn",
    jobLink: "https://www.linkedin.com/jobs/view/example-role-4356651718/?trackingId=abc",
    sourceUrls: ["https://jobs.lever.co/example/123"],
    company: "Example Co",
    role: "Senior Software Engineer",
    salary: "$140,000 - $170,000 CAD",
    workMode: "hybrid",
    officeFrequency: "Toronto office two days/week",
    jobDescription: "Role context.",
    notes: "Alternate URL retained: https://jobs.lever.co/example/123",
    jobDetails: {
      summary: ["Build internal developer workflows."],
      responsibilities: ["Own production reliability."]
    },
    status: "applied",
    ...overrides
  };
}

async function withDatabase(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jobadoodledoo-db-"));
  const db = openDatabase(path.join(dir, "test.sqlite"));
  try {
    await fn(db);
  } finally {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function testUser(db, username) {
  return upsertUser(db, {
    issuer: "https://auth.example.test/realms/jobadoodledoo",
    subject: `subject-${username}`,
    email: `${username}@example.test`,
    preferredUsername: username,
    name: username
  });
}

test("SQLite repository creates, lists, updates, and deletes applications for one user", async () => {
  await withDatabase(async (db) => {
    const user = testUser(db, "robert");
    const created = createApplication(db, user.id, applicationPayload());

    assert.equal(created.company, "Example Co");
    assert.equal(listApplications(db, user.id).length, 1);

    const updated = updateApplication(db, user.id, created.id, applicationPayload({ salary: "$150,000 - $180,000 CAD" }));
    assert.equal(updated.salary, "$150,000 - $180,000 CAD");
    assert.equal(getApplication(db, user.id, created.id).salary, "$150,000 - $180,000 CAD");

    assert.equal(deleteApplication(db, user.id, created.id), true);
    assert.equal(listApplications(db, user.id).length, 0);
  });
});

test("SQLite URL upsert dedupes within a user", async () => {
  await withDatabase(async (db) => {
    const user = testUser(db, "robert");
    const first = upsertApplicationByUrls(db, user.id, applicationPayload());
    assert.equal(first.created, true);

    const second = upsertApplicationByUrls(
      db,
      user.id,
      applicationPayload({
        source: "Lever",
        jobLink: "https://jobs.lever.co/example/123",
        salary: "$150,000 - $180,000 CAD"
      })
    );

    assert.equal(second.created, false);
    assert.equal(second.application.id, first.application.id);
    assert.equal(listApplications(db, user.id).length, 1);
    assert.equal(listApplications(db, user.id)[0].salary, "$150,000 - $180,000 CAD");
  });
});

test("SQLite URL upsert scope is per user", async () => {
  await withDatabase(async (db) => {
    const robert = testUser(db, "robert");
    const alice = testUser(db, "alice");

    const first = upsertApplicationByUrls(db, robert.id, applicationPayload());
    const second = upsertApplicationByUrls(db, alice.id, applicationPayload());

    assert.notEqual(second.application.id, first.application.id);
    assert.equal(listApplications(db, robert.id).length, 1);
    assert.equal(listApplications(db, alice.id).length, 1);
  });
});

test("LLM settings and encrypted credential metadata are isolated and cascade with their user", async () => {
  await withDatabase(async (db) => {
    const robert = testUser(db, "robert");
    const alice = testUser(db, "alice");
    assert.deepEqual(getUserSettings(db, robert.id), {});
    updateUserSettings(db, robert.id, { llm: { enabled: true, activeProvider: "openrouter", activeModel: "model/a" } });
    assert.equal(getUserSettings(db, robert.id).llm.enabled, true);
    assert.deepEqual(getUserSettings(db, alice.id), {});

    saveProviderCredential(db, robert.id, "openrouter", {
      encrypted_api_key: "v1.ciphertext",
      key_hint: "1234",
      validation_status: "valid",
      validated_at: "2026-07-13T00:00:00.000Z"
    });
    assert.equal(getProviderCredential(db, robert.id, "openrouter").key_hint, "1234");
    assert.equal(getProviderCredential(db, alice.id, "openrouter"), null);
    assert.equal(deleteProviderCredential(db, robert.id, "openrouter"), true);
    assert.equal(getProviderCredential(db, robert.id, "openrouter"), null);
  });
});

test("deleting a generated application preserves its historical run cost with a null link", async () => {
  await withDatabase(async (db) => {
    const user = testUser(db, "robert");
    const application = createApplication(db, user.id, applicationPayload());
    const run = createLlmRun(db, user.id, {
      idempotencyKey: "abababab-abab-4bab-8bab-abababababab", submittedUrl: application.jobLink,
      canonicalUrl: "linkedin:jobs:4356651718", provider: "openrouter", model: "z-ai/glm-5.2",
      promptVersion: "job-entry-v1", dateApplied: application.dateApplied, applicationStatus: application.status
    });
    transitionLlmRun(db, user.id, run.id, "running");
    transitionLlmRun(db, user.id, run.id, "succeeded", { applicationId: application.id, costAmountNanos: 1234567, costUnit: "USD" });
    assert.equal(deleteApplication(db, user.id, application.id), true);
    const stored = getLlmRun(db, user.id, run.id);
    assert.equal(stored.applicationId, null);
    assert.deepEqual(listLlmCosts(db, user.id), [{ provider: "openrouter", model: "z-ai/glm-5.2", unit: "USD", status: "succeeded", runCount: 1, costAmountNanos: 1234567, costIsEstimated: false, costPricingVersion: null, lastUsedAt: stored.createdAt }]);
  });
});

test("cost totals keep reported and differently versioned estimates in separate groups", async () => {
  await withDatabase(async (db) => {
    const user = testUser(db, "cost-groups");
    const kinds = [
      { id: "31313131-3131-4131-8131-313131313131", costIsEstimated: false, costPricingVersion: null },
      { id: "32323232-3232-4232-8232-323232323232", costIsEstimated: true, costPricingVersion: "pricing-v1" },
      { id: "33333333-3333-4333-8333-333333333333", costIsEstimated: true, costPricingVersion: "pricing-v2" }
    ];
    for (const kind of kinds) {
      const run = createLlmRun(db, user.id, { idempotencyKey: kind.id, submittedUrl: `https://jobs.example.test/${kind.id}`,
        canonicalUrl: `jobs.example.test/${kind.id}`, provider: "openai", model: "gpt-5.6-luna", promptVersion: "job-entry-v2",
        dateApplied: "2026-08-03", applicationStatus: "applied" });
      transitionLlmRun(db, user.id, run.id, "failed", { costAmountNanos: 100, ...kind });
    }
    const groups = listLlmCosts(db, user.id);
    assert.equal(groups.length, 3);
    assert.deepEqual(new Set(groups.map((group) => `${group.costIsEstimated}:${group.costPricingVersion}`)), new Set(["false:null", "true:pricing-v1", "true:pricing-v2"]));
  });
});
