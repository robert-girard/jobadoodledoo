const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  createApplication,
  deleteApplication,
  getApplication,
  listApplications,
  openDatabase,
  updateApplication,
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
