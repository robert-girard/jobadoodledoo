const crypto = require("crypto");

const VERSION = "v1";

function encryptionKeyFromEnv(env = process.env) {
  const value = env.LLM_CREDENTIAL_ENCRYPTION_KEY;
  if (!value) return null;
  const key = Buffer.from(value, "base64");
  if (key.length !== 32 || key.toString("base64") !== value) {
    throw new Error("LLM_CREDENTIAL_ENCRYPTION_KEY must be a canonical base64-encoded 32-byte key");
  }
  return key;
}

function credentialAad(userId, provider) {
  return Buffer.from(`jobadoodledoo:llm-credential:${userId}:${provider}`, "utf8");
}

function runSourceAad(userId, runId) {
  return Buffer.from(`jobadoodledoo:llm-run-source:${userId}:${runId}`, "utf8");
}

function encryptCredential(apiKey, { userId, provider, key }) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(credentialAad(userId, provider));
  const ciphertext = Buffer.concat([cipher.update(String(apiKey), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, nonce.toString("base64url"), ciphertext.toString("base64url"), tag.toString("base64url")].join(".");
}

function decryptCredential(envelope, { userId, provider, key }) {
  const [version, nonceValue, ciphertextValue, tagValue, extra] = String(envelope).split(".");
  if (version !== VERSION || !nonceValue || !ciphertextValue || !tagValue || extra) throw new Error("Credential envelope is invalid");
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(nonceValue, "base64url"));
    decipher.setAAD(credentialAad(userId, provider));
    decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertextValue, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("Credential cannot be decrypted with this encryption key");
  }
}

function encryptRunSourceText(sourceText, { userId, runId, key }) {
  return encryptEnvelope(sourceText, runSourceAad(userId, runId), key);
}

function decryptRunSourceText(envelope, { userId, runId, key }) {
  try {
    return decryptEnvelope(envelope, runSourceAad(userId, runId), key);
  } catch {
    throw new Error("Temporary pasted source cannot be decrypted with this encryption key");
  }
}

function encryptEnvelope(value, aad, key) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, nonce.toString("base64url"), ciphertext.toString("base64url"), tag.toString("base64url")].join(".");
}

function decryptEnvelope(envelope, aad, key) {
  const [version, nonceValue, ciphertextValue, tagValue, extra] = String(envelope).split(".");
  if (version !== VERSION || !nonceValue || !ciphertextValue || !tagValue || extra) throw new Error("Invalid envelope");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(nonceValue, "base64url"));
  decipher.setAAD(aad);
  decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertextValue, "base64url")), decipher.final()]).toString("utf8");
}

function keyHint(apiKey) {
  const value = String(apiKey || "");
  return value.length >= 4 ? value.slice(-4) : "";
}

module.exports = { encryptionKeyFromEnv, encryptCredential, decryptCredential, encryptRunSourceText, decryptRunSourceText, keyHint };
