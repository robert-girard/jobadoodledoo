const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { findUser, listApplications, openDatabase } = require("../lib/database");
const { runMigration } = require("../scripts/migrate-json-to-sqlite");

function applicationPayload(overrides = {}) {
  return {
    id: "existing-json-id",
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

async function withFiles(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jobadoodledoo-migration-"));
  const jsonFile = path.join(dir, "applications.json");
  const databaseFile = path.join(dir, "jobadoodledoo.sqlite");
  await fs.writeFile(jsonFile, JSON.stringify({ applications: [applicationPayload()] }, null, 2));
  try {
    await fn({ dir, jsonFile, databaseFile });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("JSON migration defaults to dry-run and does not create SQLite file", async () => {
  await withFiles(async ({ jsonFile, databaseFile }) => {
    const report = await runMigration({ jsonFile, databaseFile, ownerUsername: "robert" });

    assert.equal(report.dryRun, true);
    assert.equal(report.total, 1);
    await assert.rejects(() => fs.access(databaseFile));
  });
});

test("JSON migration imports applications for the selected owner", async () => {
  await withFiles(async ({ jsonFile, databaseFile }) => {
    const report = await runMigration({
      jsonFile,
      databaseFile,
      ownerUsername: "robert",
      ownerIssuer: "https://auth.example.test/realms/jobadoodledoo",
      ownerSubject: "robert-subject",
      confirm: true
    });

    assert.equal(report.dryRun, false);
    assert.equal(report.created, 1);
    assert.equal(report.failed, 0);

    const db = openDatabase(databaseFile);
    try {
      const user = findUser(db, {
        issuer: "https://auth.example.test/realms/jobadoodledoo",
        subject: "robert-subject"
      });
      assert.equal(user.preferred_username, "robert");

      const applications = listApplications(db, user.id);
      assert.equal(applications.length, 1);
      assert.equal(applications[0].id, "existing-json-id");
      assert.equal(applications[0].company, "Example Co");
    } finally {
      db.close();
    }
  });
});

test("JSON migration can be run repeatedly without duplicating URL-matched applications", async () => {
  await withFiles(async ({ jsonFile, databaseFile }) => {
    await runMigration({ jsonFile, databaseFile, ownerUsername: "robert", confirm: true });
    const second = await runMigration({ jsonFile, databaseFile, ownerUsername: "robert", confirm: true });

    assert.equal(second.created, 0);
    assert.equal(second.updated, 1);

    const db = openDatabase(databaseFile);
    try {
      const user = findUser(db, { username: "robert" });
      assert.equal(listApplications(db, user.id).length, 1);
    } finally {
      db.close();
    }
  });
});
