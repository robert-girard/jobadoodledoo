#!/usr/bin/env node
const fs = require("fs/promises");
const path = require("path");
const {
  findUser,
  openDatabase,
  upsertApplicationByUrls,
  upsertUser
} = require("../lib/database");

async function runMigration(options = {}) {
  const config = {
    jsonFile: options.jsonFile || process.env.DATA_FILE || path.join(process.env.DATA_DIR || "data", "applications.json"),
    databaseFile: options.databaseFile || process.env.DATABASE_FILE,
    ownerUsername: options.ownerUsername || process.env.MIGRATION_OWNER_USERNAME || "robert",
    ownerEmail: options.ownerEmail || process.env.MIGRATION_OWNER_EMAIL || "",
    ownerSubject: options.ownerSubject || process.env.MIGRATION_OWNER_SUB || "",
    ownerIssuer: options.ownerIssuer || process.env.MIGRATION_OWNER_ISSUER || process.env.OIDC_ISSUER || "jobadoodledoo:migration",
    confirm: Boolean(options.confirm)
  };

  const text = await fs.readFile(config.jsonFile, "utf8");
  const store = JSON.parse(text);
  const applications = Array.isArray(store.applications) ? store.applications : [];
  const report = {
    dryRun: !config.confirm,
    jsonFile: config.jsonFile,
    databaseFile: config.databaseFile || "default",
    owner: {
      issuer: config.ownerIssuer,
      subject: config.ownerSubject || `migration-owner:${config.ownerUsername}`,
      email: config.ownerEmail,
      username: config.ownerUsername
    },
    total: applications.length,
    created: 0,
    updated: 0,
    skipped: 0,
    failed: 0,
    errors: []
  };

  if (!config.confirm) return report;

  await backupDatabase(config.databaseFile);
  const db = openDatabase(config.databaseFile);
  try {
    const owner = resolveOrCreateOwner(db, config);
    for (const app of applications) {
      try {
        const result = upsertApplicationByUrls(db, owner.id, app, { preserveId: true });
        if (result.created) report.created += 1;
        else report.updated += 1;
      } catch (error) {
        report.failed += 1;
        report.errors.push({ id: app.id || "", company: app.company || "", role: app.role || "", error: error.message });
      }
    }
  } finally {
    db.close();
  }

  return report;
}

function resolveOrCreateOwner(db, config) {
  const existing =
    (config.ownerSubject && findUser(db, { issuer: config.ownerIssuer, subject: config.ownerSubject })) ||
    (config.ownerEmail && findUser(db, { email: config.ownerEmail })) ||
    (config.ownerUsername && findUser(db, { username: config.ownerUsername }));
  if (existing) return existing;

  return upsertUser(db, {
    issuer: config.ownerIssuer,
    subject: config.ownerSubject || `migration-owner:${config.ownerUsername}`,
    email: config.ownerEmail,
    preferredUsername: config.ownerUsername,
    name: config.ownerUsername
  });
}

async function backupDatabase(databaseFile) {
  if (!databaseFile) return;
  try {
    await fs.access(databaseFile);
  } catch {
    return;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await fs.copyFile(databaseFile, `${databaseFile}.${stamp}.bak`);
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--confirm") options.confirm = true;
    else if (arg === "--json-file") options.jsonFile = argv[++index];
    else if (arg === "--database-file") options.databaseFile = argv[++index];
    else if (arg === "--owner-username") options.ownerUsername = argv[++index];
    else if (arg === "--owner-email") options.ownerEmail = argv[++index];
    else if (arg === "--owner-sub") options.ownerSubject = argv[++index];
    else if (arg === "--owner-issuer") options.ownerIssuer = argv[++index];
    else if (arg === "--help") options.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function usage() {
  return `Usage: node scripts/migrate-json-to-sqlite.js [options]

Options:
  --confirm                  Write to SQLite. Without this, the command is a dry run.
  --json-file <path>          Source JSON file. Defaults to DATA_FILE or data/applications.json.
  --database-file <path>      Target SQLite file. Defaults to DATABASE_FILE or app default.
  --owner-username <value>    Owner username. Defaults to MIGRATION_OWNER_USERNAME or robert.
  --owner-email <value>       Owner email, preferred once known.
  --owner-sub <value>         Owner OIDC subject, preferred once known.
  --owner-issuer <value>      Owner issuer. Defaults to MIGRATION_OWNER_ISSUER or OIDC_ISSUER.
`;
}

if (require.main === module) {
  Promise.resolve()
    .then(async () => {
      const options = parseArgs(process.argv.slice(2));
      if (options.help) {
        console.log(usage());
        return;
      }
      const report = await runMigration(options);
      console.log(JSON.stringify(report, null, 2));
      if (!options.confirm) {
        console.error("Dry run only. Re-run with --confirm to write to SQLite.");
      }
      if (report.failed) process.exitCode = 1;
    })
    .catch((error) => {
      console.error(error.message);
      process.exit(1);
    });
}

module.exports = {
  runMigration
};
