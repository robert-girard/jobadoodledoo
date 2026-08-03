const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");

const { createLlmRun, findUser, getLlmRun, listApplications, openDatabase, transitionLlmRun, upsertUser } = require("../lib/database");
const { PRICING_VERSION } = require("../lib/llm/openai-pricing");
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

test("opening a migration-1 database preserves legacy applications and applies additive LLM migrations", async () => {
  await withFiles(async ({ databaseFile }) => {
    const legacy = new Database(databaseFile);
    legacy.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES (1, 'initial_accounts_schema', '2026-01-01T00:00:00.000Z');
      CREATE TABLE users (id TEXT PRIMARY KEY, oidc_issuer TEXT NOT NULL, oidc_subject TEXT NOT NULL, email TEXT, name TEXT, preferred_username TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (oidc_issuer, oidc_subject));
      CREATE TABLE applications (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, date_applied TEXT NOT NULL, source TEXT NOT NULL, job_link TEXT NOT NULL, source_urls_json TEXT NOT NULL DEFAULT '[]', company TEXT NOT NULL, company_site TEXT NOT NULL DEFAULT '', role TEXT NOT NULL, salary TEXT NOT NULL DEFAULT '', work_mode TEXT NOT NULL, office_frequency TEXT NOT NULL DEFAULT '', job_description TEXT NOT NULL DEFAULT '', resume_used TEXT NOT NULL DEFAULT '', cover_letter_submitted INTEGER NOT NULL DEFAULT 0, cover_letter_notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', job_details_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE application_urls (id TEXT PRIMARY KEY, application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, normalized_url TEXT NOT NULL, original_url TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (user_id, normalized_url));
      CREATE TABLE user_settings (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, settings_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    `);
    const now = "2026-01-01T00:00:00.000Z";
    legacy.prepare("INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("legacy-user", "issuer", "subject", "legacy@example.test", "Legacy", "legacy", now, now);
    legacy.prepare("INSERT INTO applications VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run("legacy-app", "legacy-user", "2026-01-01", "LinkedIn", "https://www.linkedin.com/jobs/view/123/", "[\"https://www.linkedin.com/jobs/view/123/\"]", "Legacy Co", "", "Legacy Engineer", "", "unknown", "", "", "", 0, "", "applied", "", "{}", now, now);
    legacy.close();

    const db = openDatabase(databaseFile);
    try {
      assert.deepEqual(db.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map((row) => row.version), [1, 2, 3, 4, 5, 6, 7]);
      const user = findUser(db, { issuer: "issuer", subject: "subject" });
      assert.equal(listApplications(db, user.id)[0].company, "Legacy Co");
      assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'llm_job_entry_runs'").get().name, "llm_job_entry_runs");
      assert.equal(db.prepare("PRAGMA table_info(llm_job_entry_runs)").all().some((column) => column.name === "date_applied"), true);
      assert.equal(db.prepare("PRAGMA table_info(llm_job_entry_runs)").all().some((column) => column.name === "source_mode"), true);
      assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'llm_job_entry_run_sources'").get().name, "llm_job_entry_run_sources");
    } finally {
      db.close();
    }
  });
});

test("opening a database with pending migrations creates non-overwriting backups", async () => {
  await withFiles(async ({ databaseFile }) => {
    const legacy = new Database(databaseFile);
    legacy.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL); INSERT INTO schema_migrations VALUES (1, 'initial', '2026-01-01T00:00:00.000Z');`);
    legacy.close();
    const firstBackup = `${databaseFile}.bak`;
    await fs.writeFile(firstBackup, "existing backup");

    const db = openDatabase(databaseFile);
    db.close();
    assert.equal(await fs.readFile(firstBackup, "utf8"), "existing backup");
    assert.equal((await fs.stat(`${databaseFile}.bak1`)).isFile(), true);
  });
});

test("cost estimate migration backfills Luna usage idempotently without touching OpenRouter", async () => {
  await withFiles(async ({ databaseFile }) => {
    let db = openDatabase(databaseFile);
    const user = upsertUser(db, { issuer: "test", subject: "cost-user", preferredUsername: "cost-user" });
    const createRun = (provider, model, idempotencyKey) => createLlmRun(db, user.id, {
      idempotencyKey, submittedUrl: `https://jobs.example.test/${provider}`, canonicalUrl: `jobs.example.test/${provider}`,
      provider, model, promptVersion: "job-entry-v2", dateApplied: "2026-08-03", applicationStatus: "applied"
    });
    const openai = createRun("openai", "gpt-5.6-luna", "10101010-1010-4010-8010-101010101010");
    transitionLlmRun(db, user.id, openai.id, "failed", { usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 } });
    const openrouter = createRun("openrouter", "z-ai/glm-5.2", "20202020-2020-4020-8020-202020202020");
    transitionLlmRun(db, user.id, openrouter.id, "failed", { usage: { prompt_tokens: 100, completion_tokens: 50, cost: 0.001 } });
    db.close();

    const oldSchema = new Database(databaseFile);
    oldSchema.exec("DELETE FROM schema_migrations WHERE version = 7; ALTER TABLE llm_job_entry_runs DROP COLUMN cost_pricing_version; ALTER TABLE llm_job_entry_runs DROP COLUMN cost_is_estimated;");
    oldSchema.close();

    db = openDatabase(databaseFile);
    let migrated = getLlmRun(db, user.id, openai.id);
    assert.equal(migrated.costAmountNanos, 400000);
    assert.equal(migrated.costIsEstimated, true);
    assert.equal(migrated.costPricingVersion, PRICING_VERSION);
    assert.equal(getLlmRun(db, user.id, openrouter.id).costAmountNanos, 0);
    assert.equal(getLlmRun(db, user.id, openrouter.id).costIsEstimated, false);
    db.close();

    db = openDatabase(databaseFile);
    migrated = getLlmRun(db, user.id, openai.id);
    assert.equal(migrated.costAmountNanos, 400000);
    assert.equal(migrated.costPricingVersion, PRICING_VERSION);
    db.close();
  });
});
