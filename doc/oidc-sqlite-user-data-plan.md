# OIDC, Accounts, and SQLite Migration Plan

## Goal

Move Jobadoodledoo from one password-protected shared JSON dataset to a
multi-user app where each authenticated user only sees and modifies their own
job applications.

The near-term target is still a small homelab-friendly Node app, but with:

- OIDC login and logout through Keycloak.
- Server-side authorization on every application read/write.
- SQLite persistence instead of `data/applications.json`.
- A migration path for the existing JSON applications.
- A schema that can support user-specific settings later.

## Non-Goals

- Do not set up Keycloak in this repo as part of the app change.
- Do not build Terraform/OpenTofu/Pulumi/PKM automation here unless that becomes
  a separate infrastructure task.
- Do not add application recommendation, apply automation, or broad scraping
  functionality as part of this migration.
- Do not rely on the browser to enforce tenant isolation. The server must scope
  every data access by authenticated user.

## Architecture

### Current State

```mermaid
flowchart LR
  Browser[Static browser UI] --> Server[Node http server]
  Server --> Session[Signed in-memory password session]
  Server --> Json[(data/applications.json)]
  Agent[Agent API bearer token] --> Server
```

Current limitations:

- One password unlocks all application data.
- Sessions are not tied to a durable user identity.
- The JSON store has no user ownership boundary.
- The agent API can upsert into the shared dataset only.

### Target State

```mermaid
flowchart LR
  Browser[Browser UI] --> OIDC[OIDC login/logout flow]
  OIDC --> Keycloak[Keycloak realm/client]
  Browser --> Server[Node app API]
  Server --> TokenVerify[OIDC token/session validation]
  TokenVerify --> Users[(users table)]
  Server --> Apps[(applications table)]
  Server --> Settings[(user_settings table)]
  Agent[Jobadoodledoo API token] --> Server

  Apps -. owner_user_id .-> Users
  Settings -. user_id .-> Users
```

Primary rule: application records are always selected, inserted, updated, and
deleted through a `user_id` ownership predicate.

### Login and Data Access Sequence

```mermaid
sequenceDiagram
  autonumber
  participant User
  participant Browser as Browser UI
  participant Keycloak
  participant API as Jobadoodledoo API
  participant DB as SQLite

  User->>Browser: Click sign in
  Browser->>Keycloak: Start authorization-code + PKCE login
  Keycloak-->>Browser: Redirect back with authorization code
  Browser->>Keycloak: Exchange code + verifier for tokens
  Keycloak-->>Browser: Return ID/access tokens

  Browser->>API: GET /api/me with Bearer access token
  API->>Keycloak: Fetch/cache JWKS when needed
  API->>API: Verify issuer, audience, signature, expiry
  API->>DB: Upsert user by oidc_issuer + oidc_subject
  DB-->>API: Local user id
  API-->>Browser: Current user profile

  Browser->>API: GET /api/applications with Bearer access token
  API->>API: Verify token and resolve local user
  API->>DB: SELECT applications WHERE user_id = current user
  DB-->>API: User-scoped application rows
  API-->>Browser: applications[]

  Browser->>API: POST/PUT/DELETE /api/applications... with Bearer access token
  API->>API: Verify token and resolve local user
  API->>DB: Mutate only rows WHERE user_id = current user
  DB-->>API: Created/updated/deleted result
  API-->>Browser: Updated application response

  User->>Browser: Click logout
  Browser->>Browser: Clear local OIDC token state
  Browser->>Keycloak: Redirect to end-session endpoint
  Keycloak-->>Browser: Redirect to post-logout app URL
```

### OIDC Flow Choice

Preferred first implementation:

- Browser uses `oidc-client-ts` directly from the static UI.
- Keycloak issues authorization-code-with-PKCE tokens to the browser.
- Browser sends the access token to the Node API with
  `Authorization: Bearer <access_token>`.
- Browser uses `oidc-client-ts` token renewal so normal access-token expiry does
  not force an immediate full login.
- Server verifies the JWT issuer, audience, signature, expiry, and relevant
  claims using the provider JWKS.
- Server upserts a local `users` row from stable OIDC claims on successful API
  access.

This fits the current static UI without a React port.

Alternative later:

- Port the UI to React and use `react-oidc-context`.
- This should only be done if the UI is being modernized for other reasons.

Server-side session alternative:

- Use an OIDC server middleware flow and set an app session cookie after the
  callback.
- This simplifies API requests from the browser but requires more server routes
  and secure callback handling.
- It is viable, but less aligned with the explicit `oidc-client-ts` preference.

## Data Model

SQLite database path:

- Development default: `./data/jobadoodledoo.sqlite`
- Docker/production default: `/data/jobadoodledoo.sqlite`
- Configurable with `DATABASE_URL` or `DATABASE_FILE`

Initial schema:

```sql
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

CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
```

Notes:

- Keep `source_urls_json` and `job_details_json` as JSON text initially. This
  avoids premature normalization while moving away from file persistence.
- `application_urls` supports the existing dedupe/upsert behavior by normalized
  listing URL, but makes the uniqueness user-scoped.
- `users.id` should be an internal UUID. Do not use the OIDC subject directly as
  a foreign key throughout the app.
- Use `oidc_issuer + oidc_subject` as the durable external identity key.
- Add `user_settings` now, even if the UI does not expose settings yet.

## External Dependencies and Config

### App Runtime Dependencies

Likely dependencies:

- `better-sqlite3` or `sqlite`/`sqlite3` for SQLite access.
- `jose` for JWT and JWKS verification.
- `oidc-client-ts` for browser OIDC login/logout.

Decision point:

- `better-sqlite3` is simple and reliable for a small single-process homelab app,
  but includes a native module.
- `sqlite`/`sqlite3` is async but also native.
- If avoiding native modules is more important than ergonomics, evaluate a WASM
  SQLite package before implementation.

### Environment Variables

Development:

```bash
PORT=3000
DATABASE_FILE=./data/jobadoodledoo.sqlite
OIDC_ISSUER=http://localhost:8080/realms/jobadoodledoo
OIDC_CLIENT_ID=jobadoodledoo
OIDC_AUDIENCE=jobadoodledoo
OIDC_REDIRECT_URI=http://localhost:3000/
OIDC_POST_LOGOUT_REDIRECT_URI=http://localhost:3000/
AGENT_TOKEN=dev-agent-token
```

Temporary defaults are acceptable during implementation. The production issuer,
client id, audience, redirect URI, and post-logout redirect URI must remain
environment-driven and should not be hardcoded in application code.

Production:

```bash
PORT=3000
DATABASE_FILE=/data/jobadoodledoo.sqlite
OIDC_ISSUER=https://auth.example.com/realms/jobadoodledoo
OIDC_CLIENT_ID=jobadoodledoo
OIDC_AUDIENCE=jobadoodledoo
OIDC_REDIRECT_URI=https://jobs.example.com/
OIDC_POST_LOGOUT_REDIRECT_URI=https://jobs.example.com/
AGENT_TOKEN=replace-with-user-scoped-or-admin-ingest-token
TRUST_PROXY=true
```

Remove after migration:

- `APP_PASSWORD`
- `SESSION_SECRET`, unless the server-side session alternative is selected.

### Keycloak Requirements

The Keycloak setup will happen separately, but the app needs these values and
behaviors:

- Realm dedicated to homelab apps or to Jobadoodledoo.
- Public OIDC client for the browser PKCE flow.
- Standard flow enabled.
- Direct access grants disabled unless explicitly needed elsewhere.
- Valid redirect URIs:
  - Development: `http://localhost:3000/*`
  - Production: `https://jobs.example.com/*`
- Valid post-logout redirect URIs matching the app base URLs.
- Web origins:
  - Development: `http://localhost:3000`
  - Production: `https://jobs.example.com`
- Stable claims available in access token or userinfo:
  - `iss`
  - `sub`
  - `email`
  - `preferred_username`
  - `name`
- Audience/client validation that the server can check. Either configure an
  audience mapper for `jobadoodledoo` or document the exact client-id audience
  behavior used by the realm.
- Token/session lifetime settings documented for the app:
  - Access token lifespan.
  - SSO session idle lifespan.
  - SSO session max lifespan.
  - Whether refresh tokens are issued to the public PKCE client.
  - Refresh token rotation/reuse behavior.
  - Required settings for `oidc-client-ts` automatic silent renew.
- Optional groups/roles for future authorization:
  - `jobadoodledoo:user`
  - `jobadoodledoo:admin`

Infrastructure-as-code note:

- Keycloak realm/client/user bootstrap belongs in the infrastructure repository
  or personal knowledge management workflow, not in this app repo, unless the
  repo scope changes.
- Record the final issuer URL, client id, redirect URIs, and audience mapping in
  deployment docs once the Keycloak work is complete.

## Existing Data Migration

The current `data/applications.json` has no user ownership. Migration must be
explicit rather than guessing.

Recommended migration modes:

1. Single-owner migration:
   - Operator provides `MIGRATION_OWNER_EMAIL` or `MIGRATION_OWNER_SUB`.
   - Script resolves or creates that local user after the first OIDC login.
   - All existing JSON applications are assigned to that user.

2. Interactive mapping file:
   - Operator creates `data/migration-user-map.json`.
   - The file maps application ids, companies, or source URLs to target OIDC
     users.
   - This is useful only if the existing JSON file already contains mixed-user
     data.

3. Deferred import:
   - Keep the JSON file untouched.
   - Add an admin-only or CLI import command that imports selected records into a
     specific logged-in user later.

Recommended default:

- Use single-owner migration for the first cut because the app has historically
  been private/single-user.
- Existing JSON data should be assigned to the Keycloak user `robert`. The
  migration can start with `MIGRATION_OWNER_USERNAME=robert`, but should prefer
  `MIGRATION_OWNER_EMAIL` or `MIGRATION_OWNER_SUB` once those Keycloak values are
  known.

Migration safety:

- Never delete `data/applications.json` during migration.
- Write a timestamped backup before importing.
- Make the migration idempotent by preserving application ids and URL uniqueness
  per user.
- Report created, skipped, and failed records.
- Require an explicit flag such as `--confirm` before writing to SQLite.

## Agent API Impact

Current behavior:

- One `AGENT_TOKEN` can create or upsert records in the global dataset.

Target behavior:

1. Temporary migration bridge:
   - Keep `AGENT_TOKEN`, but require `AGENT_USER_EMAIL` in env.
   - All agent-created records belong to that configured user.
   - Acceptable only as an interim single-user deployment step.

2. Admin-managed Jobadoodledoo API tokens:
   - Store hashed agent tokens per user in SQLite.
   - Agent requests authenticate as one user and upsert only that user's records.
   - Keycloak identifies human users and grants admin authorization.
   - Admin users manage token creation and revocation from a settings page.
   - Raw token values are shown only once at creation time.
   - Each token carries explicit scopes such as `applications:write`.

Recommended first implementation:

- Use the temporary bridge if agent ingestion must keep working immediately.
- Configure the bridge for `robert` during the first migration step, for example
  with `AGENT_OWNER_USERNAME=robert`.
- Replace the temporary bridge with admin-managed Jobadoodledoo API tokens in
  Phase 5.
- Require a Keycloak admin role, expected to be `jobadoodledoo:admin`, before a
  user can create, revoke, or view metadata for automation tokens.
- Each token must be scoped to exactly one user and must not be able to read,
  create, update, or upsert another user's applications.

## Phased Task Plan

### Phase 0: Decisions and Prep

- [x] Confirm browser OIDC flow: static UI with `oidc-client-ts` and bearer API
      tokens.
- [x] Confirm SQLite package choice: `better-sqlite3`.
- [x] Confirm whether the first migration is single-owner: assign existing data
      to `robert`.
- [x] Confirm production app URL and Keycloak issuer URL are unknown for now and
      must remain configurable through environment variables.
- [x] Decide short-term agent API ownership model: temporary owner bridge for
      `robert`, followed by admin-managed Jobadoodledoo API tokens.
- [ ] Add OIDC and SQLite environment variables to deployment docs.

### Phase 1: SQLite Foundation

- [ ] Add SQLite dependency and database initialization module.
- [ ] Add migration runner using `schema_migrations`.
- [ ] Create initial tables: `users`, `applications`, `application_urls`,
      `user_settings`.
- [ ] Move application normalization helpers so both JSON migration and SQLite
      repository code can reuse them.
- [ ] Implement application repository methods:
      - [ ] `listApplications(userId)`
      - [ ] `createApplication(userId, payload)`
      - [ ] `updateApplication(userId, applicationId, payload)`
      - [ ] `deleteApplication(userId, applicationId)`
      - [ ] `upsertApplicationByUrls(userId, payload)`
- [ ] Preserve existing API response shape so the frontend needs minimal changes.
- [ ] Add tests for SQLite create/list/update/delete/upsert behavior.

### Phase 2: OIDC Authentication

- [ ] Add server endpoint that returns safe public auth config:
      `/api/config`.
- [ ] Add JWT verification using Keycloak JWKS:
      - [ ] issuer check
      - [ ] audience/client check
      - [ ] expiry check
      - [ ] signature check
- [ ] Add user upsert from verified claims.
- [ ] Replace password session checks with OIDC bearer-token checks for protected
      API routes.
- [ ] Keep `/api/health` public.
- [ ] Decide whether `/api/session` becomes `/api/me` or remains compatible.
- [ ] Update the static UI to initialize `oidc-client-ts`.
- [ ] Configure `oidc-client-ts` token renewal.
- [ ] Confirm Keycloak refresh-token or silent-renew settings for the public PKCE
      client.
- [ ] Refresh or renew tokens before API calls when needed.
- [ ] On renewal failure, clear local OIDC state and require sign-in.
- [ ] Replace password login form with OIDC sign-in action.
- [ ] Implement logout with Keycloak end-session redirect.
- [ ] Show current user identity in the UI without exposing unnecessary claims.
- [ ] Add authentication failure states for expired token, missing config, and
      unauthorized user.

### Phase 3: User-Scoped Data Enforcement

- [ ] Apply `user_id` predicates to every application query and mutation.
- [ ] Ensure update/delete returns `404` for records owned by another user.
- [ ] Ensure URL upsert dedupes only within the authenticated user's records.
- [ ] Preserve job-board identity query parameters during URL normalization,
      including Indeed `viewjob?jk=...`, while still dropping tracking params.
- [ ] Add tests proving User A cannot list, edit, delete, or upsert User B's
      applications.
- [ ] Add tests for duplicate normalized URLs across different users.
- [ ] Review preview endpoint behavior. It can remain authenticated but should
      not access application data.

### Phase 4: JSON Migration

- [ ] Add migration CLI command, for example:
      `node scripts/migrate-json-to-sqlite.js --owner-email user@example.com --confirm`.
- [ ] Read and validate `data/applications.json`.
- [ ] Resolve the target local user by OIDC email or subject.
- [ ] Import applications with preserved ids where possible.
- [ ] Populate `application_urls` for `jobLink`, `sourceUrls`, notes, and
      structured details.
- [ ] Write a migration report to stdout.
- [ ] Add dry-run mode as the default.
- [ ] Test migration against a temporary copy of existing data.
- [ ] Document rollback: stop app, restore prior SQLite backup, leave JSON intact.

### Phase 5: Agent API Update

- [ ] Implement chosen short-term owner mapping for agent-created records.
- [ ] Update `.codex/skills/add-job-application-api` expectations if endpoint
      auth or payload changes.
- [ ] Add an `agent_tokens` table with hashed token, `user_id`, name, scopes,
      created, last-used, optional expiration, and revoked fields.
- [ ] Add admin authorization based on a Keycloak role, expected to be
      `jobadoodledoo:admin`.
- [ ] Add a settings page for admin token management.
- [ ] Add token creation and revocation endpoints guarded by admin auth.
- [ ] Show raw token values only once at creation time.
- [ ] Resolve each token-authenticated agent request to exactly one local user.
- [ ] Enforce token scopes, starting with application create/upsert.
- [ ] Ensure agent upserts use the same user-scoped repository methods as browser
      requests.
- [ ] Add tests proving app-owned API tokens cannot write to another user's
      applications.
- [ ] Add tests proving non-admin users cannot create or revoke API tokens.

### Phase 6: Deployment and Cutover

- [ ] Add Docker image changes for SQLite native dependencies if needed.
- [ ] Update `docker-compose.yml` environment and volume notes.
- [ ] Update `README.md` with OIDC, SQLite, migration, and backup instructions.
- [ ] Start local Keycloak or use a development realm for smoke testing.
- [ ] Run JSON-to-SQLite dry run.
- [ ] Run confirmed import.
- [ ] Start the app against SQLite.
- [ ] Verify login, logout, list, create, edit, delete, and agent ingest.
- [ ] Keep JSON backup for at least one deployment cycle.

### Phase 7: Future User Settings

- [ ] Add `/api/me/settings` GET/PUT endpoints.
- [ ] Store settings in `user_settings.settings_json`.
- [ ] Refresh the application list automatically after API/agent-created records
      are added. Start with simple polling; consider server-sent events if
      polling is not responsive enough.
- [ ] Make the sidebar layout static while the application list scrolls, keeping
      logout and navigation controls visible.
- [ ] Candidate settings:
      - [ ] default resume
      - [ ] default source
      - [ ] default work mode
      - [ ] preferred sort/filter
      - [ ] theme/display density
- [ ] Keep settings access scoped to the authenticated user only.

## Development Environment

Local app:

```bash
DATABASE_FILE=./data/jobadoodledoo.sqlite \
OIDC_ISSUER=http://localhost:8080/realms/jobadoodledoo \
OIDC_CLIENT_ID=jobadoodledoo \
OIDC_AUDIENCE=jobadoodledoo \
OIDC_REDIRECT_URI=http://localhost:3000/ \
OIDC_POST_LOGOUT_REDIRECT_URI=http://localhost:3000/ \
AGENT_TOKEN=dev-agent-token \
PORT=3000 \
npm run dev
```

Local Keycloak can be run independently by the infrastructure workstream. The
app implementation should not assume that Keycloak is always present during unit
tests.

Testing strategy for development:

- Unit tests mock verified OIDC claims instead of requiring live Keycloak.
- Integration smoke tests can run against a dev Keycloak realm when available.
- Manual browser smoke test covers the real redirect flow.

## Production Environment

Production assumptions:

- App remains behind NGINX Proxy Manager or Cloudflare Tunnel.
- TLS terminates before traffic reaches the Node container.
- SQLite database lives on a persistent Docker volume or bind mount.
- SQLite backups are filesystem-level copies taken while the app is stopped or
  through SQLite backup tooling.

Production config checklist:

- [ ] `DATABASE_FILE=/data/jobadoodledoo.sqlite`
- [ ] Keycloak issuer uses HTTPS.
- [ ] Redirect URI exactly matches the public app URL.
- [ ] Post-logout redirect URI exactly matches the public app URL.
- [ ] Reverse proxy forwards `Host` and protocol headers correctly.
- [ ] Cookies, if any remain, use secure settings behind HTTPS.
- [ ] Database volume is backed up.
- [ ] Old JSON file is retained as a backup until migration is verified.

## Testing Plan

### Automated Tests

- [ ] `node --check server.js`
- [ ] `node --check public/app.js`
- [ ] `npm test`
- [ ] Database migration tests against temporary SQLite files.
- [ ] Repository tests for CRUD and URL dedupe.
- [ ] Auth tests with generated test JWTs and local JWKS.
- [ ] API tests:
      - [ ] unauthenticated protected requests return `401`
      - [ ] invalid issuer/audience/signature returns `401`
      - [ ] expired access tokens return `401`
      - [ ] authenticated user sees only their own records
      - [ ] cross-user update/delete returns `404`
      - [ ] same URL can exist once per user, not globally

### Manual Smoke Tests

- [ ] Sign in through Keycloak.
- [ ] Refresh page and verify the app restores authenticated state.
- [ ] Wait for or force access-token renewal and verify API calls continue.
- [ ] Force token renewal failure and verify the app returns to sign-in.
- [ ] Create an application.
- [ ] Edit the application.
- [ ] Delete the application.
- [ ] Logout and confirm app data is hidden.
- [ ] Sign in as a second user and confirm the first user's data is absent.
- [ ] Run agent ingestion and verify ownership.
- [ ] Restart the container and verify SQLite persistence.

### Security Review Checklist

- [ ] No application data endpoint works without authentication.
- [ ] No browser-provided `userId` is trusted for ownership.
- [ ] All ownership comes from verified OIDC claims mapped to a local user.
- [ ] Token validation checks issuer, signature, expiry, and audience/client.
- [ ] Logout clears local token state and redirects to Keycloak logout.
- [ ] Logs do not print access tokens or full identity tokens.
- [ ] Agent API cannot write to the wrong user silently.

## Open Questions

- Is the existing JSON dataset all for one person? If yes, which Keycloak user
  should own it?
- Should agent ingestion become user-scoped immediately, or is a temporary
  single-owner bridge acceptable during the first cutover?
- Should the app keep a no-OIDC local development mode, or should development
  always use a dev Keycloak realm?
- Will production use Keycloak groups/roles to restrict access to only approved
  users, or is membership in the client enough?
- Is a static UI plus `oidc-client-ts` still preferred, or should a React port be
  scheduled before OIDC work?
