const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");
const { estimateStoredOpenAiUsage } = require("./llm/openai-pricing");
const {
  applicationMatchUrls,
  normalizeApplication,
  normalizeUrlForMatch,
  validateApplication
} = require("./application-utils");

const LATEST_SCHEMA_VERSION = 7;

function databaseFileFromEnv(env = process.env) {
  if (env.DATABASE_FILE) return env.DATABASE_FILE;
  const dataDir = env.DATA_DIR || path.join(__dirname, "..", "data");
  return path.join(dataDir, "jobadoodledoo.sqlite");
}

function openDatabase(file = databaseFileFromEnv()) {
  const hadExistingDatabase = file !== ":memory:" && fs.existsSync(file) && fs.statSync(file).size > 0;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  if (hadExistingDatabase && hasPendingMigrations(db)) {
    try {
      const backupFile = nextMigrationBackupPath(file);
      db.exec(`VACUUM INTO '${sqlString(backupFile)}'`);
      console.info(`Created pre-migration database backup at ${backupFile}`);
    } catch (error) {
      db.close();
      throw new Error(`Could not create pre-migration database backup: ${error.message}`, { cause: error });
    }
  }
  migrate(db);
  return db;
}

function hasPendingMigrations(db) {
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  if (!table) return true;
  const row = db.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get();
  return Number(row.version) < LATEST_SCHEMA_VERSION;
}

function nextMigrationBackupPath(file) {
  let suffix = "bak";
  let candidate = `${file}.${suffix}`;
  let index = 1;
  while (fs.existsSync(candidate)) candidate = `${file}.bak${index++}`;
  return candidate;
}

function sqlString(value) { return String(value).replace(/'/g, "''"); }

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

  applyMigration(db, 2, "llm_job_entry_foundation", `
    CREATE TABLE llm_provider_credentials (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      encrypted_api_key TEXT NOT NULL,
      key_hint TEXT NOT NULL DEFAULT '',
      validation_status TEXT NOT NULL,
      validated_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, provider)
    );

    CREATE TABLE llm_job_entry_runs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      application_id TEXT REFERENCES applications(id) ON DELETE SET NULL,
      idempotency_key TEXT NOT NULL,
      submitted_url TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      status TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      provider_request_ids_json TEXT NOT NULL DEFAULT '[]',
      source_urls_json TEXT NOT NULL DEFAULT '[]',
      prompt_tokens INTEGER,
      completion_tokens INTEGER,
      total_tokens INTEGER,
      cost_amount_nanos INTEGER,
      cost_unit TEXT,
      usage_json TEXT NOT NULL DEFAULT '{}',
      warnings_json TEXT NOT NULL DEFAULT '[]',
      error_code TEXT,
      error_message TEXT,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE (user_id, idempotency_key)
    );
    CREATE INDEX llm_job_entry_runs_user_created_idx
      ON llm_job_entry_runs (user_id, created_at DESC);
    CREATE INDEX llm_job_entry_runs_user_model_idx
      ON llm_job_entry_runs (user_id, provider, model);
  `);

  applyMigration(db, 3, "llm_run_application_inputs", `
    ALTER TABLE llm_job_entry_runs ADD COLUMN date_applied TEXT NOT NULL DEFAULT '';
    ALTER TABLE llm_job_entry_runs ADD COLUMN application_status TEXT NOT NULL DEFAULT 'applied';
  `);

  applyMigration(db, 4, "llm_pasted_run_sources", `
    ALTER TABLE llm_job_entry_runs ADD COLUMN source_mode TEXT NOT NULL DEFAULT 'fetched';

    CREATE TABLE llm_job_entry_run_sources (
      run_id TEXT PRIMARY KEY REFERENCES llm_job_entry_runs(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      encrypted_source_text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX llm_job_entry_run_sources_user_idx
      ON llm_job_entry_run_sources (user_id);
  `);

  applyMigration(db, 5, "llm_reasoning_effort", `
    ALTER TABLE llm_job_entry_runs ADD COLUMN reasoning_effort TEXT NOT NULL DEFAULT 'medium';
  `);

  applyMigration(db, 6, "llm_run_measurements", `
    ALTER TABLE llm_job_entry_runs ADD COLUMN duration_ms INTEGER;
    ALTER TABLE llm_job_entry_runs ADD COLUMN failure_stage TEXT;
  `);

  applyMigration(db, 7, "llm_cost_estimates", `
    ALTER TABLE llm_job_entry_runs ADD COLUMN cost_is_estimated INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE llm_job_entry_runs ADD COLUMN cost_pricing_version TEXT;
  `, () => backfillOpenAiCostEstimates(db));
}

function applyMigration(db, version, name, sql, afterSchema) {
  const exists = db.prepare("SELECT 1 FROM schema_migrations WHERE version = ?").get(version);
  if (exists) return;
  const run = db.transaction(() => {
    db.exec(sql);
    if (afterSchema) afterSchema();
    db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
      version,
      name,
      new Date().toISOString()
    );
  });
  run();
}

function backfillOpenAiCostEstimates(db) {
  const rows = db.prepare(`SELECT id, model, usage_json FROM llm_job_entry_runs
    WHERE provider = 'openai' AND model IN ('gpt-5.6-luna', 'gpt-5.6-terra')
      AND COALESCE(cost_amount_nanos, 0) = 0 AND cost_is_estimated = 0`).all();
  const update = db.prepare(`UPDATE llm_job_entry_runs SET cost_amount_nanos = ?, cost_unit = 'USD', cost_is_estimated = 1,
    cost_pricing_version = ? WHERE id = ? AND provider = 'openai' AND COALESCE(cost_amount_nanos, 0) = 0 AND cost_is_estimated = 0`);
  for (const row of rows) {
    const estimate = estimateStoredOpenAiUsage(row.model, parseJson(row.usage_json, {}));
    if (estimate) update.run(estimate.costAmountNanos, estimate.costPricingVersion, row.id);
  }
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

function getUserSettings(db, userId) {
  const row = db.prepare("SELECT settings_json FROM user_settings WHERE user_id = ?").get(userId);
  return parseJson(row?.settings_json, {});
}

function updateUserSettings(db, userId, patch) {
  const current = getUserSettings(db, userId);
  const next = { ...current, ...patch, llm: { ...(current.llm || {}), ...(patch.llm || {}) } };
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO user_settings (user_id, settings_json, created_at, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`
  ).run(userId, JSON.stringify(next), now, now);
  return next;
}

function getProviderCredential(db, userId, provider) {
  return db.prepare(
    `SELECT provider, key_hint, validation_status, validated_at, created_at, updated_at, encrypted_api_key
     FROM llm_provider_credentials WHERE user_id = ? AND provider = ?`
  ).get(userId, provider) || null;
}

function saveProviderCredential(db, userId, provider, credential) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO llm_provider_credentials
      (user_id, provider, encrypted_api_key, key_hint, validation_status, validated_at, created_at, updated_at)
     VALUES (@user_id, @provider, @encrypted_api_key, @key_hint, @validation_status, @validated_at, @created_at, @updated_at)
     ON CONFLICT(user_id, provider) DO UPDATE SET encrypted_api_key = excluded.encrypted_api_key,
      key_hint = excluded.key_hint, validation_status = excluded.validation_status,
      validated_at = excluded.validated_at, updated_at = excluded.updated_at`
  ).run({ user_id: userId, provider, ...credential, created_at: now, updated_at: now });
  return getProviderCredential(db, userId, provider);
}

function deleteProviderCredential(db, userId, provider) {
  return db.prepare("DELETE FROM llm_provider_credentials WHERE user_id = ? AND provider = ?").run(userId, provider).changes > 0;
}

const RUN_STATUSES = new Set(["queued", "running", "succeeded", "failed", "duplicate", "interrupted"]);
const RUN_TRANSITIONS = {
  queued: new Set(["running", "failed", "duplicate", "interrupted"]),
  running: new Set(["succeeded", "failed", "duplicate", "interrupted"]),
  interrupted: new Set(["queued", "failed"]),
  succeeded: new Set(), failed: new Set(), duplicate: new Set()
};

function createLlmRun(db, userId, input) {
  const now = new Date().toISOString();
  const run = {
    id: crypto.randomUUID(), user_id: userId, application_id: null, date_applied: String(input.dateApplied), application_status: String(input.applicationStatus),
    idempotency_key: String(input.idempotencyKey), submitted_url: String(input.submittedUrl), canonical_url: String(input.canonicalUrl), source_mode: String(input.sourceMode || "fetched"),
    status: input.status || "queued", provider: String(input.provider), model: String(input.model), reasoning_effort: String(input.reasoningEffort || "medium"), prompt_version: String(input.promptVersion),
    provider_request_ids_json: "[]", source_urls_json: "[]", prompt_tokens: null, completion_tokens: null, total_tokens: null,
    cost_amount_nanos: 0, cost_unit: input.costUnit || "USD", cost_is_estimated: 0, cost_pricing_version: null,
    usage_json: "{}", warnings_json: "[]", error_code: null,
    error_message: null, attempt_count: 0, created_at: now, started_at: null, finished_at: null, updated_at: now
    , duration_ms: null, failure_stage: null
  };
  if (!RUN_STATUSES.has(run.status)) throw new Error("Invalid LLM run status");
  db.prepare(`INSERT INTO llm_job_entry_runs (
    id, user_id, application_id, date_applied, application_status, idempotency_key, submitted_url, canonical_url, source_mode, status, provider, model, reasoning_effort, prompt_version,
    provider_request_ids_json, source_urls_json, prompt_tokens, completion_tokens, total_tokens, cost_amount_nanos, cost_unit, cost_is_estimated, cost_pricing_version,
    usage_json, warnings_json, error_code, error_message, attempt_count, created_at, started_at, finished_at, updated_at, duration_ms, failure_stage
  ) VALUES (
    @id, @user_id, @application_id, @date_applied, @application_status, @idempotency_key, @submitted_url, @canonical_url, @source_mode, @status, @provider, @model, @reasoning_effort, @prompt_version,
    @provider_request_ids_json, @source_urls_json, @prompt_tokens, @completion_tokens, @total_tokens, @cost_amount_nanos, @cost_unit, @cost_is_estimated, @cost_pricing_version,
    @usage_json, @warnings_json, @error_code, @error_message, @attempt_count, @created_at, @started_at, @finished_at, @updated_at, @duration_ms, @failure_stage
  )`).run(run);
  return getLlmRun(db, userId, run.id);
}

function saveLlmRunSource(db, userId, runId, encryptedSourceText) {
  db.prepare(`INSERT INTO llm_job_entry_run_sources (run_id, user_id, encrypted_source_text, created_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(run_id) DO UPDATE SET encrypted_source_text = excluded.encrypted_source_text, created_at = excluded.created_at`)
    .run(runId, userId, encryptedSourceText, new Date().toISOString());
}

function getLlmRunSource(db, userId, runId) {
  const row = db.prepare("SELECT encrypted_source_text FROM llm_job_entry_run_sources WHERE run_id = ? AND user_id = ?").get(runId, userId);
  return row ? row.encrypted_source_text : null;
}

function deleteLlmRunSource(db, userId, runId) {
  return db.prepare("DELETE FROM llm_job_entry_run_sources WHERE run_id = ? AND user_id = ?").run(runId, userId).changes > 0;
}

function deleteLlmRunSourcesForTerminalRuns(db) {
  return db.prepare(`DELETE FROM llm_job_entry_run_sources
    WHERE run_id IN (SELECT id FROM llm_job_entry_runs WHERE status IN ('succeeded', 'failed', 'duplicate', 'interrupted'))`).run().changes;
}

function getLlmRun(db, userId, id) {
  const row = db.prepare("SELECT * FROM llm_job_entry_runs WHERE id = ? AND user_id = ?").get(id, userId);
  return row ? rowToLlmRun(row) : null;
}

function getLlmRunByIdempotencyKey(db, userId, idempotencyKey) {
  const row = db.prepare("SELECT * FROM llm_job_entry_runs WHERE user_id = ? AND idempotency_key = ?").get(userId, idempotencyKey);
  return row ? rowToLlmRun(row) : null;
}

function claimNextLlmRun(db) {
  const claim = db.transaction(() => {
    const row = db.prepare("SELECT * FROM llm_job_entry_runs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1").get();
    if (!row) return null;
    const now = new Date().toISOString();
    const result = db.prepare("UPDATE llm_job_entry_runs SET status = 'running', started_at = ?, attempt_count = attempt_count + 1, updated_at = ? WHERE id = ? AND status = 'queued'").run(now, now, row.id);
    if (!result.changes) return null;
    return rowToLlmRun(db.prepare("SELECT * FROM llm_job_entry_runs WHERE id = ?").get(row.id));
  });
  return claim();
}

function recoverLlmRuns(db) {
  const now = new Date().toISOString();
  return db.prepare(`UPDATE llm_job_entry_runs SET
    status = CASE WHEN provider_request_ids_json = '[]' AND attempt_count <= 1 THEN 'queued' ELSE 'interrupted' END,
    updated_at = ? WHERE status = 'running'`).run(now).changes;
}

function transitionLlmRun(db, userId, id, status, patch = {}) {
  if (!RUN_STATUSES.has(status)) throw new Error("Invalid LLM run status");
  const current = getLlmRun(db, userId, id);
  if (!current) return null;
  if (!RUN_TRANSITIONS[current.status].has(status)) throw new Error(`Invalid LLM run transition: ${current.status} -> ${status}`);
  const now = new Date().toISOString();
  const row = {
    status, application_id: patch.applicationId ?? current.applicationId, provider_request_ids_json: JSON.stringify(patch.providerRequestIds ?? current.providerRequestIds),
    source_urls_json: JSON.stringify(patch.sourceUrls ?? current.sourceUrls), prompt_tokens: patch.promptTokens ?? current.promptTokens,
    completion_tokens: patch.completionTokens ?? current.completionTokens, total_tokens: patch.totalTokens ?? current.totalTokens,
    cost_amount_nanos: patch.costAmountNanos ?? current.costAmountNanos, cost_unit: patch.costUnit ?? current.costUnit,
    cost_is_estimated: patch.costIsEstimated == null ? (current.costIsEstimated ? 1 : 0) : (patch.costIsEstimated ? 1 : 0),
    cost_pricing_version: patch.costPricingVersion === undefined ? current.costPricingVersion : patch.costPricingVersion,
    usage_json: JSON.stringify(patch.usage ?? current.usage), warnings_json: JSON.stringify(patch.warnings ?? current.warnings),
    error_code: patch.errorCode ?? null, error_message: patch.errorMessage ?? null, finished_at: ["succeeded", "failed", "duplicate"].includes(status) ? now : null,
    duration_ms: patch.durationMs ?? current.durationMs ?? null, failure_stage: patch.failureStage ?? current.failureStage ?? null, updated_at: now, id, user_id: userId
  };
  db.prepare(`UPDATE llm_job_entry_runs SET status=@status, application_id=@application_id, provider_request_ids_json=@provider_request_ids_json,
    source_urls_json=@source_urls_json, prompt_tokens=@prompt_tokens, completion_tokens=@completion_tokens, total_tokens=@total_tokens,
    cost_amount_nanos=@cost_amount_nanos, cost_unit=@cost_unit, cost_is_estimated=@cost_is_estimated, cost_pricing_version=@cost_pricing_version,
    usage_json=@usage_json, warnings_json=@warnings_json,
    error_code=@error_code, error_message=@error_message, finished_at=@finished_at, duration_ms=@duration_ms, failure_stage=@failure_stage, updated_at=@updated_at WHERE id=@id AND user_id=@user_id`).run(row);
  return getLlmRun(db, userId, id);
}

function findApplicationByNormalizedUrl(db, userId, normalizedUrl) {
  const row = db.prepare("SELECT application_id FROM application_urls WHERE user_id = ? AND normalized_url = ?").get(userId, normalizedUrl);
  return row ? getApplication(db, userId, row.application_id) : null;
}

function listLlmCosts(db, userId) {
  return db.prepare(`SELECT provider, model, cost_unit, cost_is_estimated, cost_pricing_version, status, COUNT(*) AS run_count,
    COALESCE(SUM(cost_amount_nanos), 0) AS cost_amount_nanos, MAX(created_at) AS last_used_at
    FROM llm_job_entry_runs WHERE user_id = ?
    GROUP BY provider, model, cost_unit, cost_is_estimated, cost_pricing_version, status ORDER BY last_used_at DESC`).all(userId)
    .map((row) => ({ provider: row.provider, model: row.model, unit: row.cost_unit, status: row.status, runCount: row.run_count,
      costAmountNanos: Number(row.cost_amount_nanos), costIsEstimated: Boolean(row.cost_is_estimated), costPricingVersion: row.cost_pricing_version || null,
      lastUsedAt: row.last_used_at }));
}

function listLlmRunMetrics(db, userId) {
  return db.prepare(`SELECT source_mode, provider, model, reasoning_effort, status, cost_unit, cost_is_estimated, cost_pricing_version, error_code, error_message, failure_stage,
      COUNT(*) AS run_count,
      COALESCE(SUM(cost_amount_nanos), 0) AS cost_amount_nanos,
      AVG(duration_ms) AS average_duration_ms,
      MIN(duration_ms) AS minimum_duration_ms,
      MAX(duration_ms) AS maximum_duration_ms,
      MAX(created_at) AS last_used_at
    FROM llm_job_entry_runs
    WHERE user_id = ?
    GROUP BY source_mode, provider, model, reasoning_effort, status, cost_unit, cost_is_estimated, cost_pricing_version, error_code, error_message, failure_stage
    ORDER BY last_used_at DESC`).all(userId)
    .map((row) => ({
      sourceMode: row.source_mode || "fetched", provider: row.provider, model: row.model,
      reasoningEffort: row.reasoning_effort || "medium", status: row.status, runCount: row.run_count,
      failureCode: row.error_code || null, failureDescription: row.error_message || null, failureStage: row.failure_stage || null,
      costAmountNanos: Number(row.cost_amount_nanos), costUnit: row.cost_unit || "USD",
      costIsEstimated: Boolean(row.cost_is_estimated), costPricingVersion: row.cost_pricing_version || null,
      averageDurationMs: row.average_duration_ms == null ? null : Math.round(row.average_duration_ms),
      minimumDurationMs: row.minimum_duration_ms, maximumDurationMs: row.maximum_duration_ms,
      lastUsedAt: row.last_used_at
    }));
}

function getLlmGenerationForApplication(db, userId, applicationId) {
  const row = db.prepare(`SELECT * FROM llm_job_entry_runs WHERE user_id = ? AND application_id = ? AND status = 'succeeded'
    ORDER BY finished_at DESC LIMIT 1`).get(userId, applicationId);
  if (!row) return null;
  const run = rowToLlmRun(row);
  return { runId: run.id, provider: run.provider, model: run.model, promptVersion: run.promptVersion,
    cost: { amount: nanosToDecimal(run.costAmountNanos), unit: run.costUnit, isEstimated: run.costIsEstimated, pricingVersion: run.costPricingVersion }, promptTokens: run.promptTokens,
    completionTokens: run.completionTokens, createdAt: run.createdAt };
}

function nanosToDecimal(nanos) {
  const value = BigInt(nanos || 0);
  const whole = value / 1_000_000_000n;
  const fraction = (value % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function rowToLlmRun(row) {
  return {
    id: row.id, userId: row.user_id, applicationId: row.application_id, dateApplied: row.date_applied, applicationStatus: row.application_status, idempotencyKey: row.idempotency_key, submittedUrl: row.submitted_url, canonicalUrl: row.canonical_url, sourceMode: row.source_mode || "fetched",
    status: row.status, provider: row.provider, model: row.model, reasoningEffort: row.reasoning_effort || "medium", promptVersion: row.prompt_version, providerRequestIds: parseJson(row.provider_request_ids_json, []),
    sourceUrls: parseJson(row.source_urls_json, []), promptTokens: row.prompt_tokens, completionTokens: row.completion_tokens, totalTokens: row.total_tokens,
    costAmountNanos: Number(row.cost_amount_nanos || 0), costUnit: row.cost_unit, costIsEstimated: Boolean(row.cost_is_estimated),
    costPricingVersion: row.cost_pricing_version || null, usage: parseJson(row.usage_json, {}), warnings: parseJson(row.warnings_json, []),
    errorCode: row.error_code, errorMessage: row.error_message, failureStage: row.failure_stage || null, durationMs: row.duration_ms == null ? null : Number(row.duration_ms), attemptCount: row.attempt_count, createdAt: row.created_at, startedAt: row.started_at,
    finishedAt: row.finished_at, updatedAt: row.updated_at
  };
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
  getUserSettings,
  updateUserSettings,
  getProviderCredential,
  saveProviderCredential,
  deleteProviderCredential,
  createLlmRun,
  saveLlmRunSource,
  getLlmRunSource,
  deleteLlmRunSource,
  deleteLlmRunSourcesForTerminalRuns,
  getLlmRun,
  getLlmRunByIdempotencyKey,
  claimNextLlmRun,
  recoverLlmRuns,
  transitionLlmRun,
  findApplicationByNormalizedUrl,
  listLlmCosts,
  listLlmRunMetrics,
  getLlmGenerationForApplication,
  rowToLlmRun,
  listApplications,
  createApplication,
  updateApplication,
  deleteApplication,
  getApplication,
  upsertApplicationByUrls,
  rowToApplication
};
