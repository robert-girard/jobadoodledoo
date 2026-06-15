const crypto = require("crypto");
const fs = require("fs/promises");
const http = require("http");
const path = require("path");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const DATA_FILE = process.env.DATA_FILE || path.join(DATA_DIR, "applications.json");
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const APP_PASSWORD = process.env.APP_PASSWORD || "";
const AGENT_TOKEN = process.env.AGENT_TOKEN || "";
const SESSION_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 14;

const PUBLIC_DIR = path.join(__dirname, "public");
const sessions = new Map();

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

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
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
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(DATA_FILE);
  } catch {
    await fs.writeFile(DATA_FILE, JSON.stringify({ applications: [] }, null, 2));
  }
}

async function loadStore() {
  await ensureStore();
  const text = await fs.readFile(DATA_FILE, "utf8");
  return JSON.parse(text);
}

async function saveStore(store) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${DATA_FILE}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(store, null, 2));
  await fs.rename(tmp, DATA_FILE);
}

function normalizeApplication(input, existing = {}) {
  const now = new Date().toISOString();
  const workMode = ["remote", "hybrid", "onsite"].includes(input.workMode) ? input.workMode : "remote";
  const status = ["applied", "interviewing", "offer", "rejected", "withdrawn"].includes(input.status)
    ? input.status
    : "applied";

  return {
    id: existing.id || crypto.randomUUID(),
    dateApplied: String(input.dateApplied || existing.dateApplied || new Date().toISOString().slice(0, 10)),
    source: String(input.source || existing.source || ""),
    jobLink: String(input.jobLink || existing.jobLink || ""),
    sourceUrls: normalizeSourceUrls(input, existing),
    company: String(input.company || existing.company || "").trim(),
    companySite: String(input.companySite || existing.companySite || ""),
    role: String(input.role || existing.role || "").trim(),
    salary: String(input.salary || existing.salary || ""),
    workMode,
    officeFrequency: String(input.officeFrequency || existing.officeFrequency || ""),
    jobDescription: String(input.jobDescription || existing.jobDescription || ""),
    resumeUsed: String(input.resumeUsed || existing.resumeUsed || ""),
    coverLetterSubmitted: Boolean(input.coverLetterSubmitted ?? existing.coverLetterSubmitted ?? false),
    coverLetterNotes: String(input.coverLetterNotes || existing.coverLetterNotes || ""),
    status,
    notes: String(input.notes || existing.notes || ""),
    jobDetails: normalizeJobDetails(input.jobDetails ?? existing.jobDetails ?? {}),
    createdAt: existing.createdAt || now,
    updatedAt: now
  };
}

function normalizeSourceUrls(input, existing = {}) {
  const urls = [
    existing.jobLink,
    ...(Array.isArray(existing.sourceUrls) ? existing.sourceUrls : []),
    input.jobLink,
    ...(Array.isArray(input.sourceUrls) ? input.sourceUrls : []),
    ...(Array.isArray(input.alternateJobLinks) ? input.alternateJobLinks : []),
    ...(Array.isArray(input.sourceLinks) ? input.sourceLinks : [])
  ];
  if (typeof input.sourceUrls === "string") urls.push(...extractUrls(input.sourceUrls));
  if (typeof input.alternateJobLinks === "string") urls.push(...extractUrls(input.alternateJobLinks));
  if (typeof input.sourceLinks === "string") urls.push(...extractUrls(input.sourceLinks));
  return uniqueUrls(urls);
}

function uniqueUrls(values) {
  const seen = new Set();
  const urls = [];
  for (const value of values) {
    const url = String(value || "").trim();
    if (!url) continue;
    const key = normalizeUrlForMatch(url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    urls.push(url);
  }
  return urls;
}

function normalizeJobDetails(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      Array.isArray(item) ? item.map((entry) => String(entry)).filter(Boolean) : String(item || "")
    ])
  );
}

function normalizeUrlForMatch(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const linkedIn = raw.match(/linkedin\.com\/jobs\/view\/(?:[^/?#]*-)?(\d+)/i);
  if (linkedIn) return `linkedin:jobs:${linkedIn[1]}`;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    const pathname = url.pathname.replace(/\/+$/, "");
    return `${host}${pathname}`.toLowerCase();
  } catch {
    return raw.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
  }
}

function extractUrls(value) {
  return String(value || "").match(/https?:\/\/[^\s),;\]"']+/g) || [];
}

function applicationMatchUrls(app) {
  const urls = [
    app.jobLink,
    ...(Array.isArray(app.sourceUrls) ? app.sourceUrls : []),
    ...extractUrls(app.notes),
    ...extractUrls(app.jobDescription)
  ];
  const details = app.jobDetails && typeof app.jobDetails === "object" ? app.jobDetails : {};
  for (const value of Object.values(details)) {
    if (Array.isArray(value)) {
      value.forEach((item) => urls.push(...extractUrls(item)));
    } else {
      urls.push(...extractUrls(value));
    }
  }
  return new Set(urls.map(normalizeUrlForMatch).filter(Boolean));
}

function findApplicationByUrls(applications, candidate) {
  const candidateUrls = applicationMatchUrls(candidate);
  if (!candidateUrls.size) return -1;
  return applications.findIndex((app) => {
    const existingUrls = applicationMatchUrls(app);
    for (const url of candidateUrls) {
      if (existingUrls.has(url)) return true;
    }
    return false;
  });
}

function validateApplication(app) {
  const missing = [];
  if (!app.dateApplied) missing.push("dateApplied");
  if (!app.source) missing.push("source");
  if (!app.jobLink) missing.push("jobLink");
  if (!app.company) missing.push("company");
  if (!app.role) missing.push("role");
  if (missing.length) {
    const err = new Error(`Missing required fields: ${missing.join(", ")}`);
    err.status = 400;
    throw err;
  }
}

async function fetchJobPreview(jobLink) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const response = await fetch(jobLink, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Jobadoodledoo/0.1 (+private job tracker)"
      }
    });
    const html = await response.text();
    const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "";
    const description =
      html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["'][^>]*>/i)?.[1] ||
      html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["'][^>]*>/i)?.[1] ||
      "";
    return {
      title: decodeHtml(title).replace(/\s+/g, " ").trim(),
      description: decodeHtml(description).replace(/\s+/g, " ").trim(),
      finalUrl: response.url
    };
  } finally {
    clearTimeout(timeout);
  }
}

function decodeHtml(value) {
  return String(value)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  const safePath = path.normalize(decodeURIComponent(requested)).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, safePath);
  if (!filePath.startsWith(PUBLIC_DIR)) return send(res, 403, "Forbidden");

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
  const authed = Boolean(getSession(req));

  if (url.pathname === "/api/health") return send(res, 200, { ok: true });

  if (url.pathname === "/api/session" && req.method === "GET") {
    return send(res, 200, { authenticated: authed, authConfigured: Boolean(APP_PASSWORD) });
  }

  if (url.pathname === "/api/login" && req.method === "POST") {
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
    setSession(res);
    return send(res, 200, { ok: true });
  }

  if (url.pathname === "/api/logout" && req.method === "POST") {
    clearSession(req, res);
    return send(res, 200, { ok: true });
  }

  if (url.pathname === "/api/agent/applications" && req.method === "POST") {
    if (!hasAgentAuth(req)) return send(res, 401, { error: "Missing or invalid agent token" });
    return createApplication(req, res, { upsert: true });
  }

  if (!authed) return send(res, 401, { error: "Authentication required" });

  if (url.pathname === "/api/applications" && req.method === "GET") {
    const store = await loadStore();
    const applications = store.applications.sort((a, b) => b.dateApplied.localeCompare(a.dateApplied));
    return send(res, 200, { applications });
  }

  if (url.pathname === "/api/applications" && req.method === "POST") {
    return createApplication(req, res);
  }

  if (url.pathname === "/api/preview" && req.method === "POST") {
    const body = await readJson(req);
    if (!body.jobLink) return send(res, 400, { error: "jobLink is required" });
    const preview = await fetchJobPreview(body.jobLink);
    return send(res, 200, preview);
  }

  const match = url.pathname.match(/^\/api\/applications\/([^/]+)$/);
  if (match && req.method === "PUT") {
    const body = await readJson(req);
    const store = await loadStore();
    const index = store.applications.findIndex((app) => app.id === match[1]);
    if (index === -1) return send(res, 404, { error: "Application not found" });
    const next = normalizeApplication(body, store.applications[index]);
    validateApplication(next);
    store.applications[index] = next;
    await saveStore(store);
    return send(res, 200, { application: next });
  }

  if (match && req.method === "DELETE") {
    const store = await loadStore();
    const before = store.applications.length;
    store.applications = store.applications.filter((app) => app.id !== match[1]);
    if (store.applications.length === before) return send(res, 404, { error: "Application not found" });
    await saveStore(store);
    return send(res, 200, { ok: true });
  }

  return send(res, 404, { error: "Not found" });
}

async function createApplication(req, res, options = {}) {
  const body = await readJson(req);
  const app = normalizeApplication(body);
  validateApplication(app);
  const store = await loadStore();
  if (options.upsert) {
    const index = findApplicationByUrls(store.applications, app);
    if (index >= 0) {
      const next = normalizeApplication(body, store.applications[index]);
      validateApplication(next);
      store.applications[index] = next;
      await saveStore(store);
      return send(res, 200, { application: next, upserted: true, created: false });
    }
  }
  store.applications.push(app);
  await saveStore(store);
  return send(res, 201, { application: app, upserted: Boolean(options.upsert), created: true });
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
    send(res, status, { error: status === 500 ? "Internal server error" : error.message });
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
            if (!APP_PASSWORD) console.warn("APP_PASSWORD is not set. Login will be disabled until configured.");
            if (!process.env.SESSION_SECRET) console.warn("SESSION_SECRET is not set. Sessions reset on restart.");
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
}

module.exports = {
  server,
  ensureStore,
  loadStore,
  normalizeApplication,
  normalizeUrlForMatch,
  findApplicationByUrls
};
