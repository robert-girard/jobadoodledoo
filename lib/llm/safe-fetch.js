const dns = require("node:dns/promises");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const zlib = require("node:zlib");

const MAX_REDIRECTS = 3;
const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 12_000;

async function fetchPublicJobPage(value, { lookup = dns.lookup, request = requestUrl, signal } = {}) {
  let url = validatePublicUrl(value);
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    const addresses = await resolvePublicAddresses(url.hostname, lookup);
    const response = await request(url, { addresses, signal });
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      if (!response.headers.location) throw fetchError("FETCH_FAILED", "Job posting redirect was missing a location");
      response.resume();
      url = validatePublicUrl(new URL(response.headers.location, url).toString());
      continue;
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      response.resume();
      throw fetchError("POSTING_NOT_FOUND", "Job posting could not be retrieved");
    }
    const contentType = String(response.headers["content-type"] || "").toLowerCase();
    if (!contentType.includes("text/html") && !contentType.includes("application/json")) throw fetchError("FETCH_FAILED", "Job posting returned an unsupported content type");
    const body = await readBounded(response, response.headers["content-encoding"]);
    return { url: url.toString(), content: compactPageText(body, contentType) };
  }
  throw fetchError("FETCH_FAILED", "Job posting redirected too many times");
}

function validatePublicUrl(value) {
  try {
    const url = new URL(String(value));
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.toString().length > 2048) throw new Error();
    return url;
  } catch { throw fetchError("INVALID_URL", "Job URL must be a safe HTTP(S) URL"); }
}

async function resolvePublicAddresses(hostname, lookup) {
  if (net.isIP(hostname) && isBlockedAddress(hostname)) throw fetchError("FETCH_FAILED", "Job URL resolves to a private network");
  let resolved;
  try { resolved = await lookup(hostname, { all: true, verbatim: true }); }
  catch { throw fetchError("FETCH_FAILED", "Job URL could not be resolved"); }
  const records = Array.isArray(resolved) ? resolved : [resolved];
  if (!records.length || records.some((record) => isBlockedAddress(record.address))) throw fetchError("FETCH_FAILED", "Job URL resolves to a private network");
  return records;
}

function isBlockedAddress(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const [a, b] = address.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (family === 6) {
    const value = address.toLowerCase().split("%")[0];
    const ipv4Mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (ipv4Mapped) return isBlockedAddress(ipv4Mapped[1]);
    const expandedMapped = ipv4MappedFromIpv6(value);
    if (expandedMapped) return isBlockedAddress(expandedMapped);
    return value === "::" || value === "::1" || value.startsWith("fc") || value.startsWith("fd") ||
      value.startsWith("fe8") || value.startsWith("fe9") || value.startsWith("fea") || value.startsWith("feb") ||
      value.startsWith("ff") || value.startsWith("2001:db8");
  }
  return true;
}

function ipv4MappedFromIpv6(value) {
  const sections = value.split("::");
  if (sections.length > 2) return null;
  const left = sections[0] ? sections[0].split(":") : [];
  const right = sections.length === 2 && sections[1] ? sections[1].split(":") : [];
  if (left.some((part) => !/^[0-9a-f]{1,4}$/.test(part)) || right.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (sections.length === 1 && missing !== 0)) return null;
  const groups = [...left, ...Array(missing).fill("0"), ...right].map((part) => Number.parseInt(part, 16));
  if (groups.length !== 8 || groups.slice(0, 5).some((part) => part !== 0) || groups[5] !== 0xffff) return null;
  return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
}

function requestUrl(url, { addresses, signal }) {
  const client = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const request = client.get(url, {
      lookup: (hostname, options, callback) => {
        if (typeof options === "function") callback = options;
        if (options?.all) return callback(null, addresses.map((record) => ({ address: typeof record === "string" ? record : record.address, family: net.isIP(typeof record === "string" ? record : record.address) })));
        const address = typeof addresses[0] === "string" ? addresses[0] : addresses[0]?.address;
        if (!address) return callback(fetchError("FETCH_FAILED", "Job URL did not resolve to an address"));
        callback(null, address, net.isIP(address));
      },
      headers: { "User-Agent": "Jobadoodledoo/0.1 (private job tracker)", Accept: "text/html,application/json" },
      timeout: TIMEOUT_MS,
      signal
    }, resolve);
    request.once("timeout", () => request.destroy(fetchError("PROVIDER_TIMEOUT", "Job page fetch timed out")));
    request.once("error", (error) => reject(signal?.aborted ? signal.reason : ["FETCH_FAILED", "PROVIDER_TIMEOUT", "POSTING_NOT_FOUND"].includes(error.code) ? error : fetchError("FETCH_FAILED", "Job page fetch failed")));
  });
}

function readBounded(response, encoding) {
  return new Promise((resolve, reject) => {
    let stream = response;
    if (encoding === "gzip") stream = response.pipe(zlib.createGunzip());
    if (encoding === "br") stream = response.pipe(zlib.createBrotliDecompress());
    if (encoding === "deflate") stream = response.pipe(zlib.createInflate());
    const chunks = [];
    let size = 0;
    stream.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BYTES) stream.destroy(fetchError("FETCH_FAILED", "Job page exceeded the size limit"));
      else chunks.push(chunk);
    });
    stream.once("error", reject);
    stream.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function compactPageText(input, contentType) {
  if (contentType.includes("application/json")) return String(input).slice(0, 80_000);
  const jsonLd = [...String(input).matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1]);
  const title = String(input).match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "";
  const meta = String(input).match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']+)["']/i)?.[1] || "";
  const text = String(input).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&(?:amp|lt|gt|quot|#39);/g, " ").replace(/\s+/g, " ").trim();
  return [`TITLE: ${decodeEntities(title)}`, `META: ${decodeEntities(meta)}`, `JSON-LD: ${jsonLd.join("\n")}`, `VISIBLE TEXT: ${decodeEntities(text)}`].join("\n").slice(0, 80_000);
}

function decodeEntities(value) { return String(value).replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'"); }
function fetchError(code, message) { const error = new Error(message); error.code = code; return error; }

module.exports = { fetchPublicJobPage, validatePublicUrl, resolvePublicAddresses, isBlockedAddress, compactPageText };
