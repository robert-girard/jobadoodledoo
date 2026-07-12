const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");

const { clearJwksCache, publicOidcConfig, verifyAccessToken } = require("../lib/auth");

async function withJwks(fn) {
  const { exportJWK, generateKeyPair } = await import("jose");
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "test-key";
  jwk.use = "sig";
  jwk.alg = "RS256";

  const server = http.createServer((req, res) => {
    if (req.url === "/jwks") {
      const body = JSON.stringify({ keys: [jwk] });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    await fn({ privateKey, jwksUri: `http://127.0.0.1:${port}/jwks` });
  } finally {
    clearJwksCache();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

async function signToken(privateKey, claims = {}) {
  const { SignJWT } = await import("jose");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    email: "robert@example.test",
    preferred_username: "robert",
    name: "Robert",
    ...claims
  })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer("https://auth.example.test/realms/jobadoodledoo")
    .setSubject("robert-subject")
    .setAudience("jobadoodledoo")
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(privateKey);
}

test("public OIDC config is derived from environment", () => {
  const config = publicOidcConfig({
    OIDC_ISSUER: "https://auth.example.test/realms/jobadoodledoo",
    OIDC_CLIENT_ID: "jobadoodledoo",
    OIDC_REDIRECT_URI: "https://jobs.example.test/",
    OIDC_POST_LOGOUT_REDIRECT_URI: "https://jobs.example.test/logout-done"
  });

  assert.equal(config.enabled, true);
  assert.equal(config.authority, "https://auth.example.test/realms/jobadoodledoo");
  assert.equal(config.clientId, "jobadoodledoo");
  assert.equal(config.redirectUri, "https://jobs.example.test/");
  assert.equal(config.postLogoutRedirectUri, "https://jobs.example.test/logout-done");
});

test("verifyAccessToken accepts valid JWTs from configured JWKS", async () => {
  await withJwks(async ({ privateKey, jwksUri }) => {
    const token = await signToken(privateKey);
    const claims = await verifyAccessToken(token, {
      OIDC_ISSUER: "https://auth.example.test/realms/jobadoodledoo",
      OIDC_CLIENT_ID: "jobadoodledoo-client",
      OIDC_AUDIENCE: "jobadoodledoo",
      OIDC_JWKS_URI: jwksUri
    });

    assert.equal(claims.subject, "robert-subject");
    assert.equal(claims.preferredUsername, "robert");
    assert.equal(claims.email, "robert@example.test");
  });
});

test("verifyAccessToken rejects expired JWTs", async () => {
  await withJwks(async ({ privateKey, jwksUri }) => {
    const { SignJWT } = await import("jose");
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer("https://auth.example.test/realms/jobadoodledoo")
      .setSubject("robert-subject")
      .setAudience("jobadoodledoo")
      .setIssuedAt(now - 600)
      .setExpirationTime(now - 300)
      .sign(privateKey);

    await assert.rejects(
      () =>
        verifyAccessToken(token, {
          OIDC_ISSUER: "https://auth.example.test/realms/jobadoodledoo",
          OIDC_CLIENT_ID: "jobadoodledoo-client",
          OIDC_AUDIENCE: "jobadoodledoo",
          OIDC_JWKS_URI: jwksUri
        }),
      /Invalid or expired access token/
    );
  });
});
