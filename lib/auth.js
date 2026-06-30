const jwksCache = new Map();

function oidcConfigFromEnv(env = process.env) {
  const issuer = env.OIDC_ISSUER || "";
  const clientId = env.OIDC_CLIENT_ID || "";
  const redirectUri = env.OIDC_REDIRECT_URI || "";
  const postLogoutRedirectUri = env.OIDC_POST_LOGOUT_REDIRECT_URI || redirectUri;
  const audience = env.OIDC_AUDIENCE || clientId;
  return {
    enabled: Boolean(issuer && clientId),
    issuer,
    clientId,
    audience,
    redirectUri,
    postLogoutRedirectUri,
    jwksUri: env.OIDC_JWKS_URI || (issuer ? `${issuer.replace(/\/+$/, "")}/protocol/openid-connect/certs` : "")
  };
}

function publicOidcConfig(env = process.env) {
  const config = oidcConfigFromEnv(env);
  return {
    enabled: config.enabled,
    authority: config.issuer,
    clientId: config.clientId,
    redirectUri: config.redirectUri,
    postLogoutRedirectUri: config.postLogoutRedirectUri,
    scope: env.OIDC_SCOPE || "openid profile email"
  };
}

function bearerToken(req) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return "";
  return header.slice(7).trim();
}

async function verifyAccessToken(token, env = process.env) {
  const config = oidcConfigFromEnv(env);
  if (!config.enabled) {
    const err = new Error("OIDC is not configured");
    err.status = 500;
    throw err;
  }
  if (!token) {
    const err = new Error("Authentication required");
    err.status = 401;
    throw err;
  }

  const { createRemoteJWKSet, jwtVerify } = await import("jose");
  const jwks = remoteJwks(config.jwksUri, createRemoteJWKSet);
  const verifyOptions = {
    issuer: config.issuer
  };
  if (config.audience) verifyOptions.audience = config.audience;

  try {
    const { payload } = await jwtVerify(token, jwks, verifyOptions);
    return {
      issuer: payload.iss,
      subject: payload.sub,
      email: payload.email || "",
      name: payload.name || "",
      preferredUsername: payload.preferred_username || payload.preferredUsername || "",
      claims: payload
    };
  } catch (error) {
    const err = new Error("Invalid or expired access token");
    err.status = 401;
    err.cause = error;
    throw err;
  }
}

function remoteJwks(jwksUri, createRemoteJWKSet) {
  if (!jwksCache.has(jwksUri)) {
    jwksCache.set(jwksUri, createRemoteJWKSet(new URL(jwksUri)));
  }
  return jwksCache.get(jwksUri);
}

function clearJwksCache() {
  jwksCache.clear();
}

module.exports = {
  oidcConfigFromEnv,
  publicOidcConfig,
  bearerToken,
  verifyAccessToken,
  clearJwksCache
};
