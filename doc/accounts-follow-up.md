# Accounts Follow-Up

This file tracks decisions and values that should be revisited after the OIDC,
SQLite, and user-scoped data migration is implemented.

## External Values To Fill In Later

- Production app URL.
- Production Keycloak issuer URL.
- Production Keycloak client id.
- Production Keycloak audience value.
- Robert's durable Keycloak identifier:
  - preferred: `sub`
  - acceptable: email or `preferred_username=robert`

## Keycloak Configuration To Confirm

Terraform starter config was added at
`terraform/keycloak-jobadoodledoo.tf`. It assumes the Keycloak instance exists
and creates/manages the Jobadoodledoo realm, browser client, agent client,
roles, audience mappers, and service-agent claims.

- Realm name.
- Public browser client settings:
  - Authorization code flow with PKCE.
  - Valid redirect URI for the app.
  - Valid post-logout redirect URI for the app.
  - Web origin for the app.
  - Audience mapper value expected by Jobadoodledoo.
- Token/session settings:
  - Access token lifespan.
  - SSO idle lifespan.
  - SSO max lifespan.
  - Refresh token rotation/reuse policy.

## Agent Access To Confirm

The implementation can keep the temporary `AGENT_TOKEN` bridge scoped to
`AGENT_OWNER_USERNAME=robert` while Keycloak is being configured.

The final Phase 5 target is Keycloak-authorized agent access. Confirm:

- Which Keycloak flow the agent should use:
  - client credentials
  - token exchange
  - another approved service-account flow
- Which token claim identifies the target Jobadoodledoo user.
- Which role/group/audience grants agent write access.
- Whether the agent should be allowed to read applications or only create/upsert.

## Points Of Interest

- Existing JSON data is treated as Robert's data for the initial migration.
- Production URLs are intentionally environment variables, not hardcoded.
- App-owned per-user agent tokens are a fallback only if Keycloak service-token
  access is not practical.
