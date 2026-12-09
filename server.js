const crypto = require("crypto");
const fs = require("fs/promises");
const http = require("http");
const path = require("path");
const { version: APP_VERSION } = require("./package.json");
const {
  bearerToken,
  oidcConfigFromEnv,
  publicOidcConfig,
  verifyAccessToken
} = require("./lib/auth");
const {
  deleteProviderCredential,
  deleteApplication,
  findUser,
  getLlmGenerationForApplication,
  getLlmRun,
  listApplications,
  listLlmCosts,
  listLlmRunMetrics,
  getProviderCredential,
  openDatabase,
  saveProviderCredential,
  getUserSettings,
  updateUserSettings,
  upsertUser
} = require("./lib/database");
const { createApplicationForUser, updateApplicationForUser } = require("./lib/application-service");
const databaseRepository = require("./lib/database");
const { encryptionKeyFromEnv, encryptCredential, keyHint } = require("./lib/llm/credential-crypto");
const { LlmProviderError } = require("./lib/llm/provider-errors");
const { publicSettings, validateSettings } = require("./lib/llm/settings-service");
const { validateCredential } = require("./lib/llm/providers/openrouter");
const { validateCredential: validateOpenAiCredential } = require("./lib/llm/providers/openai");
const { createRunService, nanosToDecimal } = require("./lib/llm/run-service");
const { createLangfuseTelemetry } = require("./lib/llm/langfuse-exporter");
const {
  findApplicationByUrls,
  normalizeApplication,
  normalizeUrlForMatch,
  validateApplication
} = require("./lib/legacy-store");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const DATA_FILE = process.env.DATA_FILE || path.join(DATA_DIR, "applications.json");
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const APP_PASSWORD = process.env.APP_PASSWORD || "";
const AGENT_TOKEN = process.env.AGENT_TOKEN || "";
const APP_BUILD_SHA = process.env.APP_BUILD_SHA || "";
const APP_BUILD = /^[0-9a-f]{40}$/.test(APP_BUILD_SHA) ? APP_BUILD_SHA.slice(0, 7) : "";
const SESSION_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 14;
const LOCAL_AUTH_ISSUER = "jobadoodledoo:local";

const PUBLIC_DIR = path.join(__dirname, "public");
const NODE_MODULES_DIR = path.join(__dirname, "node_modules");
const sessions = new Map();
let db;
let llmRunService;
let langfuseTelemetry = createLangfuseTelemetry({ environment: process.env.LANGFUSE_TRACING_ENVIRONMENT, release: APP_BUILD || APP_VERSION });
let openRouterCredentialValidator = validateCredential;
let openAiCredentialValidator = validateOpenAiCredential;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".ico": "image/x-icon"
};

function timingSafeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function sign(value) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(value).digest("base64url");
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf("=");
        return [decodeURIComponent(part.slice(0, index)), decodeURIComponent(part.slice(index + 1))];
      })
  );
}

function getSession(req) {
  const raw = parseCookies(req).jobadoodledoo_session;
  if (!raw) return null;
  const [id, signature] = raw.split(".");
  if (!id || !signature || !timingSafeEqual(signature, sign(id))) return null;
  const session = sessions.get(id);
  if (!session || session.expiresAt < Date.now()) {
    sessions.delete(id);
    return null;
  }
  return session;
}

function hasAgentAuth(req) {
  const header = req.headers.authorization || "";
  return Boolean(AGENT_TOKEN && header.startsWith("Bearer ") && timingSafeEqual(header.slice(7), AGENT_TOKEN));
}

function setSession(res) {
  const id = crypto.randomUUID();
  sessions.set(id, { id, expiresAt: Date.now() + SESSION_MAX_AGE_MS });
  const cookie = `${id}.${sign(id)}`;
  res.setHeader("Set-Cookie", [
    `jobadoodledoo_session=${encodeURIComponent(cookie)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(
      SESSION_MAX_AGE_MS / 1000
    )}`
  ]);
}

function clearSession(req, res) {
  const raw = parseCookies(req).jobadoodledoo_session;
  if (raw) sessions.delete(raw.split(".")[0]);
  res.setHeader("Set-Cookie", "jobadoodledoo_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== "string" && !Buffer.isBuffer(body);
  const payload = isJson ? JSON.stringify(body) : body;
  res.writeHead(status, {
    "Content-Type": isJson ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    ...headers
  });
  res.end(payload);
}

async function readJson(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      const err = new Error("JSON body is too large");
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    const err = new Error("Invalid JSON body");
    err.status = 400;
    throw err;
  }
}

async function ensureStore() {
  getDb();
  getLlmRunService();
}

async function loadStore() {
  const user = ensureLocalUser();
  return { applications: listApplications(getDb(), user.id) };
}

function getDb() {
  if (!db) db = openDatabase();
  return db;
}

function setDatabase(nextDb) {
  if (db && db !== nextDb) db.close();
  db = nextDb;
  llmRunService = null;
}

function getLlmRunService() {
  if (!llmRunService) {
    llmRunService = createRunService({ database: { ...databaseRepository, db: getDb() }, telemetry: langfuseTelemetry, runLogger: (event) => console.info(JSON.stringify(event)) });
    llmRunService.recover();
  }
  return llmRunService;
}

function setLlmRunService(nextService) {
  llmRunService = nextService;
}

function setOpenRouterCredentialValidator(nextValidator) {
  openRouterCredentialValidator = nextValidator || validateCredential;
}

function setOpenAiCredentialValidator(nextValidator) {
  openAiCredentialValidator = nextValidator || validateOpenAiCredential;
}

function ensureLocalUser() {
  const username = process.env.LOCAL_USER_USERNAME || "robert";
  return upsertUser(getDb(), {
    issuer: LOCAL_AUTH_ISSUER,
    subject: `agent-owner:${username}`,
    email: "",
    preferredUsername: username,
    name: process.env.LOCAL_USER_NAME || "Robert"
  });
}

async function authContext(req) {
  if (oidcConfigFromEnv().enabled) {
    const claims = await verifyAccessToken(bearerToken(req));
    const user = upsertUser(getDb(), claims);
    return { method: "oidc", user, claims };
  }

  if (!getSession(req)) {
    const err = new Error("Authentication required");
    err.status = 401;
    throw err;
  }
  return { method: "local-password", user: ensureLocalUser(), claims: {} };
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email || "",
    name: user.name || "",
    preferredUsername: user.preferred_username || ""
  };
}

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/vendor/oidc-client-ts.js") {
    return serveFile(res, path.join(NODE_MODULES_DIR, "oidc-client-ts", "dist", "browser", "oidc-client-ts.min.js"));
  }

  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  const safePath = path.normalize(decodeURIComponent(requested)).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, safePath);
  if (!filePath.startsWith(PUBLIC_DIR)) return send(res, 403, "Forbidden");
  return serveFile(res, filePath);
}

async function serveFile(res, filePath) {
  try {
    const body = await fs.readFile(filePath);
    const type = MIME_TYPES[path.extname(filePath)] || "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": body.length,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin"
    });
    res.end(body);
  } catch {
    send(res, 404, "Not found");
  }
}

async function handleApi(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const oidc = publicOidcConfig();

  if (url.pathname === "/api/health") return send(res, 200, { ok: true });

  if (url.pathname === "/api/config" && req.method === "GET") {
    return send(res, 200, { auth: oidc, version: APP_VERSION, build: APP_BUILD });
  }

  if (url.pathname === "/api/session" && req.method === "GET") {
    const localAuthed = !oidc.enabled && Boolean(getSession(req));
    return send(res, 200, {
      authenticated: localAuthed,
      authConfigured: oidc.enabled || Boolean(APP_PASSWORD),
      authMode: oidc.enabled ? "oidc" : "password",
      oidc
    });
  }

  if (url.pathname === "/api/me" && req.method === "GET") {
    const context = await authContext(req);
    return send(res, 200, { authenticated: true, authMode: context.method, user: publicUser(context.user) });
  }

  if (url.pathname === "/api/login" && req.method === "POST") {
    if (oidc.enabled) return send(res, 400, { error: "Use OIDC sign-in" });
    const body = await readJson(req);
    if (!APP_PASSWORD) {
      const err = new Error("Set APP_PASSWORD before using Jobadoodledoo.");
      err.status = 500;
      throw err;
    }
    if (!timingSafeEqual(body.password || "", APP_PASSWORD)) {
      const err = new Error("Invalid password");
      err.status = 401;
      throw err;
    }
    ensureLocalUser();
    setSession(res);
    return send(res, 200, { ok: true });
  }

  if (url.pathname === "/api/logout" && req.method === "POST") {
    clearSession(req, res);
    return send(res, 200, { ok: true });
  }

  if (url.pathname === "/api/agent/applications" && req.method === "POST") {
    const context = await agentAuthContext(req);
    return handleCreateApplication(req, res, context.user.id, { upsert: true });
  }

  const context = await authContext(req);

  if (url.pathname === "/api/llm/settings" && req.method === "GET") {
    return send(res, 200, getLlmSettingsResponse(context.user.id));
  }

  if (url.pathname === "/api/llm/settings" && req.method === "PUT") {
    const settings = validateSettings(await readJson(req));
    updateUserSettings(getDb(), context.user.id, { llm: settings });
    return send(res, 200, getLlmSettingsResponse(context.user.id));
  }

  const credentialMatch = url.pathname.match(/^\/api\/llm\/providers\/([^/]+)\/credential$/);
  if (credentialMatch && req.method === "PUT") {
    const provider = credentialMatch[1];
    const validator = provider === "openrouter" ? openRouterCredentialValidator : provider === "openai" ? openAiCredentialValidator : null;
    if (!validator) return send(res, 404, { error: "Unknown LLM provider" });
    const body = await readJson(req);
    const apiKey = typeof body?.apiKey === "string" ? body.apiKey.trim() : "";
    if (!apiKey) throw new LlmProviderError("API_KEY_REQUIRED");
    let key;
    try { key = encryptionKeyFromEnv(); } catch { key = null; }
    if (!key) throw new LlmProviderError("CREDENTIAL_KEY_UNAVAILABLE");
    const credentialSpan = startCredentialValidationSpan(provider);
    let validation;
    try {
      validation = await validator({ apiKey });
      finishCredentialValidationSpan(credentialSpan, "valid");
    } catch (error) {
      finishCredentialValidationSpan(credentialSpan, "invalid", error);
      throw error;
    }
    saveProviderCredential(getDb(), context.user.id, provider, {
      encrypted_api_key: encryptCredential(apiKey, { userId: context.user.id, provider, key }),
      key_hint: keyHint(apiKey),
      validation_status: validation.status,
      validated_at: validation.validatedAt
    });
    return send(res, 200, getLlmSettingsResponse(context.user.id));
  }

  if (credentialMatch && req.method === "DELETE") {
    const provider = credentialMatch[1];
    if (!["openrouter", "openai"].includes(provider)) return send(res, 404, { error: "Unknown LLM provider" });
    deleteProviderCredential(getDb(), context.user.id, provider);
    const settings = getUserSettings(getDb(), context.user.id);
    if (settings.llm?.activeProvider === provider) updateUserSettings(getDb(), context.user.id, { llm: { activeProvider: "", activeModel: "" } });
    return send(res, 204, "");
  }

  if (url.pathname === "/api/applications" && req.method === "GET") {
    const applications = listApplications(getDb(), context.user.id).map((application) => ({
      ...application,
      llmGeneration: getLlmGenerationForApplication(getDb(), context.user.id, application.id)
    }));
    return send(res, 200, { applications });
  }

  if (url.pathname === "/api/llm/job-entry-runs" && req.method === "POST") {
    const body = await readJson(req, 512 * 1024);
    const result = getLlmRunService().enqueue({ userId: context.user.id, ...body });
    return send(res, result.run.status === "duplicate" ? 200 : result.created ? 202 : 200, { run: publicRun(context.user.id, result.run) });
  }

  const runMatch = url.pathname.match(/^\/api\/llm\/job-entry-runs\/([^/]+)$/);
  if (runMatch && req.method === "GET") {
    const run = getLlmRun(getDb(), context.user.id, runMatch[1]);
    if (!run) return send(res, 404, { error: "Run not found" });
    return send(res, 200, { run: publicRun(context.user.id, run) });
  }

  if (url.pathname === "/api/llm/costs" && req.method === "GET") {
    const groups = listLlmCosts(getDb(), context.user.id).map((group) => ({ ...group, cost: publicCost(group.costAmountNanos, group.unit, group.costIsEstimated, group.costPricingVersion) }));
    return send(res, 200, { groups });
  }

  if (url.pathname === "/api/llm/metrics" && req.method === "GET") {
    const groups = listLlmRunMetrics(getDb(), context.user.id).map((group) => ({
      ...group, cost: publicCost(group.costAmountNanos, group.costUnit, group.costIsEstimated, group.costPricingVersion)
    }));
    return send(res, 200, { groups });
  }

  if (url.pathname === "/api/applications" && req.method === "POST") {
    return handleCreateApplication(req, res, context.user.id);
  }

  const match = url.pathname.match(/^\/api\/applications\/([^/]+)$/);
  if (match && req.method === "PUT") {
    const body = await readJson(req);
    const next = updateApplicationForUser(getDb(), context.user.id, match[1], body);
    if (!next) return send(res, 404, { error: "Application not found" });
    return send(res, 200, { application: next });
  }

  if (match && req.method === "DELETE") {
    const deleted = deleteApplication(getDb(), context.user.id, match[1]);
    if (!deleted) return send(res, 404, { error: "Application not found" });
    return send(res, 200, { ok: true });
  }

  return send(res, 404, { error: "Not found" });
}

function startCredentialValidationSpan(provider) {
  try { return langfuseTelemetry?.startSpan?.("llm.credential_validation", { attributes: { "jobadoodledoo.provider": provider, "jobadoodledoo.operation": "settings_credential_validation" } }); } catch { return undefined; }
}
function finishCredentialValidationSpan(span, result, error) {
  if (!span) return;
  try { span.setAttribute?.("jobadoodledoo.result", result); } catch {}
  try { span.setStatus?.(error ? { code: 2, message: "credential validation failed" } : { code: 1 }); } catch {}
  try { span.end?.(); } catch {}
}

function getLlmSettingsResponse(userId) {
  let encryptionAvailable = false;
  try {
    encryptionAvailable = Boolean(encryptionKeyFromEnv());
  } catch {
    encryptionAvailable = false;
  }
  const settings = getUserSettings(getDb(), userId);
  return publicSettings(settings, {
    openrouter: getProviderCredential(getDb(), userId, "openrouter"),
    openai: getProviderCredential(getDb(), userId, "openai")
  }, encryptionAvailable);
}

function publicRun(userId, run) {
  const application = run.applicationId ? getApplicationForRun(userId, run.applicationId) : null;
  return {
    id: run.id, status: run.status, statusUrl: `/api/llm/job-entry-runs/${run.id}`, provider: run.provider, model: run.model, sourceMode: run.sourceMode,
    promptVersion: run.promptVersion, reasoningEffort: run.reasoningEffort, durationMs: run.durationMs, failureStage: run.failureStage, warnings: run.warnings, errorCode: run.errorCode, errorMessage: run.errorMessage,
    application, cost: publicCost(run.costAmountNanos, run.costUnit, run.costIsEstimated, run.costPricingVersion), promptTokens: run.promptTokens,
    completionTokens: run.completionTokens, createdAt: run.createdAt, startedAt: run.startedAt, finishedAt: run.finishedAt
  };
}

function publicCost(amountNanos, unit, isEstimated, pricingVersion) {
  return { amount: nanosToDecimal(amountNanos), unit, isEstimated: Boolean(isEstimated), pricingVersion: pricingVersion || null };
}

function getApplicationForRun(userId, applicationId) {
  return listApplications(getDb(), userId).find((application) => application.id === applicationId) || null;
}

async function agentAuthContext(req) {
  if (hasAgentAuth(req)) return { method: "agent-token", user: ensureAgentOwner() };

  if (oidcConfigFromEnv().enabled && bearerToken(req)) {
    const claims = await verifyAccessToken(bearerToken(req));
    if (!isAgentTokenAuthorized(claims.claims)) return sendUnauthorizedAgent();
    const user = resolveAgentTargetUser(claims.claims);
    return { method: "oidc-agent", user, claims };
  }

  return sendUnauthorizedAgent();
}

function sendUnauthorizedAgent() {
  const err = new Error("Missing or invalid agent token");
  err.status = 401;
  throw err;
}

function ensureAgentOwner() {
  const username = process.env.AGENT_OWNER_USERNAME || process.env.LOCAL_USER_USERNAME || "robert";
  const email = process.env.AGENT_OWNER_EMAIL || "";
  const subject = process.env.AGENT_OWNER_SUB || `agent-owner:${username}`;
  const existing =
    (email && findUser(getDb(), { email })) ||
    (username && findUser(getDb(), { username })) ||
    (process.env.AGENT_OWNER_SUB && findUser(getDb(), { issuer: process.env.OIDC_ISSUER || LOCAL_AUTH_ISSUER, subject }));
  if (existing) return existing;
  return upsertUser(getDb(), {
    issuer: process.env.OIDC_ISSUER || LOCAL_AUTH_ISSUER,
    subject,
    email,
    preferredUsername: username,
    name: username
  });
}

function isAgentTokenAuthorized(claims) {
  const roles = new Set([
    ...claimArray(claims.roles),
    ...claimArray(claims.groups),
    ...claimArray(claims.realm_access?.roles),
    ...Object.values(claims.resource_access || {}).flatMap((item) => claimArray(item.roles))
  ]);
  return roles.has("jobadoodledoo:agent") || roles.has("jobadoodledoo-agent") || claims.jobadoodledoo_agent === true;
}

function resolveAgentTargetUser(claims) {
  const email = claims.jobadoodledoo_user_email || claims.target_user_email || "";
  const username = claims.jobadoodledoo_username || claims.target_username || "";
  const subject = claims.jobadoodledoo_user_sub || claims.target_user_sub || "";
  const issuer = process.env.OIDC_ISSUER || claims.iss || "";

  const user =
    (subject && findUser(getDb(), { issuer, subject })) ||
    (email && findUser(getDb(), { email })) ||
    (username && findUser(getDb(), { username }));
  if (user) return user;
  if (!subject && !email && !username) {
    const err = new Error("Agent token does not identify a target user");
    err.status = 403;
    throw err;
  }
  return upsertUser(getDb(), {
    issuer,
    subject: subject || `agent-target:${username || email}`,
    email,
    preferredUsername: username,
    name: username || email
  });
}

function claimArray(value) {
  return Array.isArray(value) ? value : [];
}

async function handleCreateApplication(req, res, userId, options = {}) {
  const body = await readJson(req);
  const result = createApplicationForUser(getDb(), userId, body, options);
  return send(res, result.created ? 201 : 200, result);
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.url.startsWith("/api/")) {
      await handleApi(req, res);
    } else {
      await serveStatic(req, res);
    }
  } catch (error) {
    const status = error.status || 500;
    const body = { error: status === 500 ? "Internal server error" : error.message };
    if (error instanceof LlmProviderError) body.code = error.code;
    send(res, status, body);
    if (status === 500) console.error(error);
  }
});

function start() {
  return ensureStore()
    .then(
      () =>
        new Promise((resolve) => {
          server.listen(PORT, HOST, () => {
            console.log(`Jobadoodledoo listening on http://${HOST}:${PORT}`);
            if (!oidcConfigFromEnv().enabled && !APP_PASSWORD) {
              console.warn("Neither OIDC nor APP_PASSWORD is configured. Login will be disabled until configured.");
            }
            if (!process.env.SESSION_SECRET && !oidcConfigFromEnv().enabled) {
              console.warn("SESSION_SECRET is not set. Local password sessions reset on restart.");
            }
            resolve(server);
          });
        })
    )
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}

if (require.main === module) {
  start();
  if (langfuseTelemetry.enabled) {
    let shuttingDown = false;
    const shutdown = async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      const timeout = setTimeout(() => process.exit(0), 2500);
      timeout.unref();
      server.close();
      try { await langfuseTelemetry.shutdown(); } catch { /* Telemetry must not prevent process shutdown. */ }
      process.exit(0);
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
  }
}

module.exports = {
  server,
  ensureStore,
  loadStore,
  normalizeApplication,
  normalizeUrlForMatch,
  validateApplication,
  findApplicationByUrls,
  getDb,
  setDatabase,
  setLlmRunService,
  setOpenRouterCredentialValidator,
  setOpenAiCredentialValidator
};
