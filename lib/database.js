const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");
const {
  applicationMatchUrls,
  normalizeApplication,
  normalizeUrlForMatch,
  validateApplication
} = require("./application-utils");

function databaseFileFromEnv(env = process.env) {
  if (env.DATABASE_FILE) return env.DATABASE_FILE;
  const dataDir = env.DATA_DIR || path.join(__dirname, "..", "data");
  return path.join(dataDir, "jobadoodledoo.sqlite");
}

function openDatabase(file = databaseFileFromEnv()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  migrate(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  applyMigration(db, 1, "initial_accounts_schema", `
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      oidc_issuer TEXT NOT NULL,
      oidc_subject TEXT NOT NULL,
      email TEXT,
      name TEXT,
      preferred_username TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (oidc_issuer, oidc_subject)
    );

    CREATE TABLE applications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date_applied TEXT NOT NULL,
      source TEXT NOT NULL,
      job_link TEXT NOT NULL,
      source_urls_json TEXT NOT NULL DEFAULT '[]',
      company TEXT NOT NULL,
      company_site TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL,
      salary TEXT NOT NULL DEFAULT '',
      work_mode TEXT NOT NULL,
      office_frequency TEXT NOT NULL DEFAULT '',
      job_description TEXT NOT NULL DEFAULT '',
      resume_used TEXT NOT NULL DEFAULT '',
      cover_letter_submitted INTEGER NOT NULL DEFAULT 0,
      cover_letter_notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      job_details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX applications_user_date_idx
      ON applications (user_id, date_applied DESC);

    CREATE TABLE application_urls (
      id TEXT PRIMARY KEY,
      application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      normalized_url TEXT NOT NULL,
      original_url TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (user_id, normalized_url)
    );

    CREATE TABLE user_settings (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      settings_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

function applyMigration(db, version, name, sql) {
  const exists = db.prepare("SELECT 1 FROM schema_migrations WHERE version = ?").get(version);
  if (exists) return;
  const run = db.transaction(() => {
    db.exec(sql);
    db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
      version,
      name,
      new Date().toISOString()
    );
  });
  run();
}

function upsertUser(db, claims) {
  const now = new Date().toISOString();
  const issuer = String(claims.issuer || claims.iss || "");
  const subject = String(claims.subject || claims.sub || "");
  if (!issuer || !subject) {
    const err = new Error("OIDC issuer and subject are required");
    err.status = 400;
    throw err;
  }

  const existing = db
    .prepare("SELECT * FROM users WHERE oidc_issuer = ? AND oidc_subject = ?")
    .get(issuer, subject);
  if (existing) {
    db.prepare(
      `UPDATE users
       SET email = ?, name = ?, preferred_username = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      claims.email || existing.email || "",
      claims.name || existing.name || "",
      claims.preferredUsername || claims.preferred_username || existing.preferred_username || "",
      now,
      existing.id
    );
    return getUserById(db, existing.id);
  }

  const user = {
    id: crypto.randomUUID(),
    oidc_issuer: issuer,
    oidc_subject: subject,
    email: String(claims.email || ""),
    name: String(claims.name || ""),
    preferred_username: String(claims.preferredUsername || claims.preferred_username || ""),
    created_at: now,
    updated_at: now
  };
  db.prepare(
    `INSERT INTO users
      (id, oidc_issuer, oidc_subject, email, name, preferred_username, created_at, updated_at)
     VALUES
      (@id, @oidc_issuer, @oidc_subject, @email, @name, @preferred_username, @created_at, @updated_at)`
  ).run(user);
  db.prepare(
    `INSERT OR IGNORE INTO user_settings (user_id, settings_json, created_at, updated_at)
     VALUES (?, '{}', ?, ?)`
  ).run(user.id, now, now);
  return getUserById(db, user.id);
}

function getUserById(db, id) {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(id) || null;
}

function findUser(db, lookup) {
  if (lookup.id) return getUserById(db, lookup.id);
  if (lookup.issuer && lookup.subject) {
    return db.prepare("SELECT * FROM users WHERE oidc_issuer = ? AND oidc_subject = ?").get(lookup.issuer, lookup.subject);
  }
  if (lookup.email) {
    return db.prepare("SELECT * FROM users WHERE lower(email) = lower(?)").get(lookup.email);
  }
  if (lookup.username) {
    return db.prepare("SELECT * FROM users WHERE lower(preferred_username) = lower(?)").get(lookup.username);
  }
  return null;
}

function listApplications(db, userId) {
  return db
    .prepare("SELECT * FROM applications WHERE user_id = ? ORDER BY date_applied DESC, created_at DESC")
    .all(userId)
    .map(rowToApplication);
}

function createApplication(db, userId, payload, options = {}) {
  const existing = options.preserveId && payload.id ? { id: String(payload.id) } : {};
  const app = normalizeApplication(payload, existing);
  validateApplication(app);
  const insert = db.transaction(() => {
    insertApplicationRow(db, userId, app);
    replaceApplicationUrls(db, userId, app);
    return app;
  });
  return insert();
}

function updateApplication(db, userId, id, payload) {
  const existing = getApplication(db, userId, id);
  if (!existing) return null;
  const app = normalizeApplication(payload, existing);
  validateApplication(app);
  const update = db.transaction(() => {
    db.prepare(
      `UPDATE applications SET
        date_applied = @date_applied,
        source = @source,
        job_link = @job_link,
        source_urls_json = @source_urls_json,
        company = @company,
        company_site = @company_site,
        role = @role,
        salary = @salary,
        work_mode = @work_mode,
        office_frequency = @office_frequency,
        job_description = @job_description,
        resume_used = @resume_used,
        cover_letter_submitted = @cover_letter_submitted,
        cover_letter_notes = @cover_letter_notes,
        status = @status,
        notes = @notes,
        job_details_json = @job_details_json,
        updated_at = @updated_at
       WHERE id = @id AND user_id = @user_id`
    ).run(applicationToRow(userId, app));
    replaceApplicationUrls(db, userId, app);
    return app;
  });
  return update();
}

function deleteApplication(db, userId, id) {
  const result = db.prepare("DELETE FROM applications WHERE id = ? AND user_id = ?").run(id, userId);
  return result.changes > 0;
}

function getApplication(db, userId, id) {
  const row = db.prepare("SELECT * FROM applications WHERE id = ? AND user_id = ?").get(id, userId);
  return row ? rowToApplication(row) : null;
}

function upsertApplicationByUrls(db, userId, payload, options = {}) {
  const existingForCreate = options.preserveId && payload.id ? { id: String(payload.id) } : {};
  const app = normalizeApplication(payload, existingForCreate);
  validateApplication(app);
  const candidateUrls = Array.from(applicationMatchUrls(app));
  const existing = candidateUrls.length
    ? db
        .prepare(
          `SELECT application_id
           FROM application_urls
           WHERE user_id = ? AND normalized_url IN (${candidateUrls.map(() => "?").join(", ")})
           LIMIT 1`
        )
        .get(userId, ...candidateUrls)
    : null;

  if (existing) {
    const updated = updateApplication(db, userId, existing.application_id, payload);
    return { application: updated, created: false, upserted: true };
  }

  return { application: createApplication(db, userId, payload, options), created: true, upserted: true };
}

function insertApplicationRow(db, userId, app) {
  db.prepare(
    `INSERT INTO applications (
      id, user_id, date_applied, source, job_link, source_urls_json, company,
      company_site, role, salary, work_mode, office_frequency, job_description,
      resume_used, cover_letter_submitted, cover_letter_notes, status, notes,
      job_details_json, created_at, updated_at
    ) VALUES (
      @id, @user_id, @date_applied, @source, @job_link, @source_urls_json, @company,
      @company_site, @role, @salary, @work_mode, @office_frequency, @job_description,
      @resume_used, @cover_letter_submitted, @cover_letter_notes, @status, @notes,
      @job_details_json, @created_at, @updated_at
    )`
  ).run(applicationToRow(userId, app));
}

function replaceApplicationUrls(db, userId, app) {
  db.prepare("DELETE FROM application_urls WHERE application_id = ? AND user_id = ?").run(app.id, userId);
  const now = new Date().toISOString();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO application_urls
      (id, application_id, user_id, normalized_url, original_url, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  for (const originalUrl of applicationMatchUrlsWithOriginals(app)) {
    insert.run(crypto.randomUUID(), app.id, userId, normalizeUrlForMatch(originalUrl), originalUrl, now);
  }
}

function applicationMatchUrlsWithOriginals(app) {
  const urls = [
    app.jobLink,
    ...(Array.isArray(app.sourceUrls) ? app.sourceUrls : [])
  ];
  for (const normalizedUrl of applicationMatchUrls(app)) {
    if (!urls.some((url) => normalizeUrlForMatch(url) === normalizedUrl)) urls.push(normalizedUrl);
  }
  return urls.filter(Boolean);
}

function applicationToRow(userId, app) {
  return {
    id: app.id,
    user_id: userId,
    date_applied: app.dateApplied,
    source: app.source,
    job_link: app.jobLink,
    source_urls_json: JSON.stringify(app.sourceUrls || []),
    company: app.company,
    company_site: app.companySite,
    role: app.role,
    salary: app.salary,
    work_mode: app.workMode,
    office_frequency: app.officeFrequency,
    job_description: app.jobDescription,
    resume_used: app.resumeUsed,
    cover_letter_submitted: app.coverLetterSubmitted ? 1 : 0,
    cover_letter_notes: app.coverLetterNotes,
    status: app.status,
    notes: app.notes,
    job_details_json: JSON.stringify(app.jobDetails || {}),
    created_at: app.createdAt,
    updated_at: app.updatedAt
  };
}

function rowToApplication(row) {
  return {
    id: row.id,
    dateApplied: row.date_applied,
    source: row.source,
    jobLink: row.job_link,
    sourceUrls: parseJson(row.source_urls_json, []),
    company: row.company,
    companySite: row.company_site,
    role: row.role,
    salary: row.salary,
    workMode: row.work_mode,
    officeFrequency: row.office_frequency,
    jobDescription: row.job_description,
    resumeUsed: row.resume_used,
    coverLetterSubmitted: Boolean(row.cover_letter_submitted),
    coverLetterNotes: row.cover_letter_notes,
    status: row.status,
    notes: row.notes,
    jobDetails: parseJson(row.job_details_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

module.exports = {
  databaseFileFromEnv,
  openDatabase,
  migrate,
  upsertUser,
  getUserById,
  findUser,
  listApplications,
  createApplication,
  updateApplication,
  deleteApplication,
  getApplication,
  upsertApplicationByUrls,
  rowToApplication
};
