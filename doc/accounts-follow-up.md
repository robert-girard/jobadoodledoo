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
and creates/manages the Jobadoodledoo realm, browser client, roles, and audience
mappers. The browser client is the required path for the current app.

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
`AGENT_OWNER_USERNAME=robert` until in-app API token management exists.

The final Phase 5 target is Jobadoodledoo-managed API tokens authorized by a
Keycloak-authenticated admin settings page. Confirm:

- Which Keycloak role marks an app admin, expected to be `jobadoodledoo:admin`.
- Whether admins can create tokens only for themselves or for any local user.
- Initial token scopes, expected to start with application create/upsert only.
- Token metadata to store: name, owner user, scopes, created time, last-used
  time, revoked time, and optional expiration.
- Whether token management ships as UI only or also includes a CLI/API for
  recovery.

## Data Quality Follow-Up

- Improve URL normalization for job boards whose listing identity lives in query
  parameters. Indeed URLs need to preserve the `jk` parameter, otherwise
  different listings can collapse to the same normalized URL such as
  `ca.indeed.com/viewjob`.
- Add tests covering Indeed `viewjob?jk=...` URLs and any other job-board query
  identifiers we rely on for dedupe.

## UI Convenience Follow-Up

- Refresh the application list automatically when records are added through the
  API or agent path. Consider simple polling first; if it feels wasteful or slow,
  evaluate a lightweight server-sent events endpoint.
- Keep the sidebar static while the application list scrolls, so actions such as
  logout remain visible instead of appearing below the full list of applications.

## Points Of Interest

- Existing JSON data is treated as Robert's data for the initial migration.
- Production URLs are intentionally environment variables, not hardcoded.
- Keycloak remains the source of human identity and admin authorization.
- Jobadoodledoo owns automation token lifecycle and stores only token hashes.
