# Sentinel

A multi-tenant authorization and security compliance service. See [CONTEXT.md](CONTEXT.md) for the domain language and [`.scratch/sentinel/spec.md`](.scratch/sentinel/spec.md) for the specification.

## Requirements

- Node.js 22 (`nvm use` picks it up from `.nvmrc`)
- Docker with `docker-compose`

## Local setup

These steps use a **local PostgreSQL** on port 5432, connecting as the `postgres` user. To run Postgres in Docker instead, use `npm run db:up` (port 5433, password `postgres`) and point `DATABASE_URL` there.

1. Create the database (run once):

   ```bash
   sudo -u postgres createdb sentinel
   ```

2. Create a `.env` file in the project root, using your `postgres` password:

   ```bash
   cat > .env <<'ENV'
   PORT=3000
   DATABASE_URL=postgresql://postgres:YOUR_POSTGRES_PASSWORD@localhost:5432/sentinel
   ENV
   ```

3. Generate the RSA key that signs access tokens. It is written to `keys/jwt-private.pem` (git-ignored), where the app looks by default:

   ```bash
   npm run keys:generate
   ```

4. Start the Mailpit mail catcher (inbox at <http://localhost:8025>):

   ```bash
   npm run mail:up
   ```

5. Install dependencies, apply migrations and start the app:

   ```bash
   npm install
   npm run prisma:deploy
   npm run start:dev
   ```

   Behind a TLS-inspecting proxy such as Zscaler, `npm install` fails when Prisma downloads its engines with `unable to get local issuer certificate`. Tell Node to trust the system certificates, then run the install again:

   ```bash
   export NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt
   ```

6. Open <http://localhost:3000> to sign up and log in, or <http://localhost:3000/v1/health> for the JSON health check. Verification emails land in Mailpit.

## Configuration

Only `DATABASE_URL` is required. Everything else has a local-development default.

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DATABASE_URL` | none | Postgres connection string |
| `APP_URL` | `http://localhost:$PORT` | Public base URL, used for links in emails and as the access tokens' issuer and audience (changing it ends every access token) |
| `JWT_PRIVATE_KEY_FILE` | `keys/jwt-private.pem` | PEM RSA private key (2048 bits or more) that signs access tokens and ID tokens |
| `JWT_PUBLISHED_KEY_FILES` | none | Comma-separated paths to other RSA keys (public or private PEM) to publish in the JWKS and accept on tokens, for [rotating the signing key](#rotating-the-signing-key) |
| `SMTP_HOST` / `SMTP_PORT` | `localhost` / `1025` | SMTP server (Mailpit in development) |
| `SMTP_USER` / `SMTP_PASSWORD` | none | SMTP credentials, if the server needs them |
| `MAIL_FROM` | `Sentinel <no-reply@sentinel.local>` | Sender of Sentinel's emails |
| `CORS_ALLOWED_ORIGINS` | none | Comma-separated extra origins allowed to call the API from a browser, on top of `APP_URL` and every registered Application's allowed origins |
| `NODE_ENV` | `development` | `production` turns on HSTS (one year, `includeSubDomains`) and the CSP's `upgrade-insecure-requests` |
| `TRUST_PROXY` | `false` | Express `trust proxy`: `true`, a hop count such as `1`, or comma-separated proxy addresses or subnets. Set it behind the TLS proxy so `req.ip` and `req.secure` describe the client |
| `RATE_LIMIT_AUTH_LIMIT` / `RATE_LIMIT_AUTH_WINDOW_SECONDS` | `20` / `60` | Unauthenticated auth endpoints, per client IP. See [Rate limiting](#rate-limiting) |
| `RATE_LIMIT_APPLICATION_LIMIT` / `RATE_LIMIT_APPLICATION_WINDOW_SECONDS` | `1000` / `60` | Access Checks and Registered Resource calls, per Application |
| `RATE_LIMIT_CONSOLE_LIMIT` / `RATE_LIMIT_CONSOLE_WINDOW_SECONDS` | `300` / `60` | The authenticated console API, per User |

## Logging in and sessions

- `POST /v1/auth/signup`, `POST /v1/auth/verify-email` and `POST /v1/auth/resend-verification` handle signup and email verification. Passwords are hashed with argon2id.
- `POST /v1/auth/login` returns a 10-minute RS256 access token in the body and sets the refresh token in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie whose path is `/v1/auth/refresh`, so the browser sends it nowhere else.
- `POST /v1/auth/refresh` swaps the cookie for a new refresh token and a new access token. Each refresh token works once. Presenting one that was already used revokes every refresh token from that login.
- `DELETE /v1/auth/refresh` logs out on this device. `POST /v1/auth/logout-all` (Bearer token) logs out everywhere.
- Applications verify access tokens with the public keys at `/.well-known/jwks.json`. Each key ID (`kid`) is the key's RFC 7638 thumbprint, so a new key always gets a new ID. The JWKS can hold more than one key; see [Rotating the signing key](#rotating-the-signing-key).
- Every access token carries `iss` and `aud`, both Sentinel's public URL (`APP_URL`). Sentinel's own guards accept only that audience and only tokens with a User, so neither a token issued to an Application nor an Application's own Client Credentials token works against the console API. See [OAuth: Client Credentials and Scopes](#oauth-client-credentials-and-scopes).
- [`http/auth.http`](http/auth.http) walks through the whole flow.

## MFA, lockout and password reset

- **MFA** is a 6-digit code emailed after the password. `POST /v1/me/mfa` turns it on (verified email required). Turning it off takes a current code: `POST /v1/me/mfa/disable-code`, then `POST /v1/me/mfa/disable` with `{ code }`.
- With MFA on, `POST /v1/auth/login` answers `{ mfaRequired: true, mfaToken, expiresIn }` instead of tokens. `POST /v1/auth/login/mfa` with `{ mfaToken, code }` finishes the login; `POST /v1/auth/login/mfa/resend` emails a new code.
- **Codes** are stored as SHA-256 hashes salted with their challenge ID, last 10 minutes, work once and allow 5 wrong attempts. A new code replaces the previous one, and can be requested at most once a minute and never while the account is locked. An MFA login attempt lasts 30 minutes, so a resent code always gets its full 10.
- **Lockout**: wrong passwords and codes are counted per User in `auth_failures`. The 5th within 15 minutes sets `users.lockedUntil` 15 minutes ahead, and login and code entry answer 429 until then. Only a completed login (or a password reset) clears the count, so a correct password alone can't reset it between code attempts. Password and code checks for one User run one at a time (a transaction-scoped advisory lock): a concurrent attempt gets 429 at once instead of slipping past the lock check. A locked account answers 429 rather than "Invalid email or password", which tells a guesser the address has an account; and a locked User can't finish a password reset until the lock ends.
- **Password reset**: `POST /v1/auth/password-reset` emails a link that works for an hour (it answers before the email is sent, so response time doesn't reveal whether the address has an account). The page it opens asks for a fresh code (`POST /v1/auth/password-reset/code`), then `POST /v1/auth/password-reset/complete` with `{ token, code, password }` sets the password and revokes every refresh token the User holds, in one transaction.
- All of it is recorded in the platform audit chain. Pages: the login page's code step, the Two-step verification card on the overview page, `/forgot-password.html` and `/reset-password.html`. [`http/mfa-reset.http`](http/mfa-reset.http) walks through it.

## Tenants and isolation

- `POST /v1/tenants` creates a Tenant; the caller becomes its first Tenant Admin. Only Users with a verified email may.
- `GET /v1/tenants` lists the caller's Tenants (the Tenant picker). `GET /v1/tenants/current` returns the Active Tenant.
- `PUT /v1/auth/refresh/active-tenant` with `{ "tenantId": "..." }` switches the Active Tenant. It uses the refresh-token cookie and returns new tokens in the same login, with `tid` and `mid` claims.
- Tenant isolation is enforced by Postgres Row-Level Security. Every Tenant-owned table has a `tenantId` column, and its migration must add, by hand, after `prisma migrate dev --create-only`:

  ```sql
  ALTER TABLE "x" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "x" FORCE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON "x"
    USING ("tenantId" = app_current_tenant_id())
    WITH CHECK ("tenantId" = app_current_tenant_id());
  ```

- Tenant-scoped code runs through `ScopedPrisma.inTenant(tenantId, tx => ...)`, which sets `app.tenant_id` for that transaction before any query. At startup the app warns about any table with a `tenantId` column that is missing `ENABLE`, `FORCE` or a policy.
- RLS doesn't apply while the app connects as `postgres` (a superuser). See [Database user](#database-user).
- [`http/tenants.http`](http/tenants.http) walks through it.

## Invitations and Memberships

- Tenant Admins manage the Active Tenant under `/v1/tenants/current/`: `invitations` (list pending, `POST` to invite an email, `POST :id/resend`, `DELETE :id` to cancel) and `memberships` (list, `PATCH :id` with `{ "isTenantAdmin": bool }`, `DELETE :id`). The console page is `/members.html`.
- An Invitation lasts 7 days. Its emailed link is `/invitation.html#token=<tenantId>.<secret>`; only the secret's SHA-256 is stored, and resending replaces it. An email has at most one pending Invitation per Tenant (a partial unique index).
- The invited User answers from the inbox (`GET /v1/me/invitations`, `POST :id/accept` or `:id/decline`, page `/invitations.html`). Only accepting creates a Membership, and it needs a verified email. Someone without an account signs up from the link (`POST /v1/invitations/preview`, `POST /v1/invitations/signup`); the account starts verified, since the link reached the address, and joins the Tenant in the same transaction.
- `DELETE /v1/tenants/:tenantId/membership` leaves a Tenant.
- A change that would leave a Tenant with no Tenant Admin (removing the flag, removing or leaving) gets `409`. Each such change locks the Tenant row first, so concurrent changes can't both pass the check.
- The three lists are paginated like the Audit Log (`limit`, `cursor`, `nextCursor`): Memberships oldest first, Invitations newest first.
- `invitations` is Tenant-owned. Besides `tenant_isolation`, an `own_invitations` policy lets a User with a verified email read Invitations to that email under `ScopedPrisma.asUser()`; the inbox is refused (`403`) until the email is verified. Answering one switches the same transaction to the Invitation's Tenant context (`setTenantContext`) to write, as does signing up from a link, whose transaction also creates the User.
- Every change is recorded in the Tenant's audit chain (`invitation.*`, `membership.*`). [`http/invitations.http`](http/invitations.http) walks through it.

## Platform Admin and Applications

- A Platform Admin is a User with the Platform Admin flag and no Memberships. Create one after `npm run build` with `npm run platform-admin:create -- --email <email> --first-name <name> --last-name <name>`. The password comes from `PLATFORM_ADMIN_PASSWORD`, a hidden terminal prompt, or standard input. An email that already has an account is refused, so an existing User is never promoted.
- Platform Admin endpoints live under `/v1/platform/` and use plain `PrismaService`, never a Tenant context, so RLS keeps Tenant data out of reach. The one exception is the Tenant list's counts (see [Tenant list and suspension](#tenant-list-and-suspension)). `applications`, `resource_types` and `actions` are platform-level tables (no `tenantId`, no RLS).
- `POST /v1/platform/applications` registers an Application with a name, allowed origins (scheme, host and port only), an optional `clientType` (`confidential`, the default, or `public`) and optional `allowedScopes`, and returns a client ID (`app_…`) and a client secret (`null` for a public client). The secret is shown once: only its SHA-256 is stored. `POST /v1/platform/applications/:id/secret` issues a new one, and the old one, with every Client Credentials token issued before it, stops working at once (`409` for a public client).
- `PATCH /v1/platform/applications/:id` with `{ clientType?, allowedScopes? }` changes how the Application may get tokens (`application.updated`). Making it public removes its secret; making it confidential again leaves it without one until a secret is issued.
- The Application Schema: `POST …/:id/resource-types` (with optional `actions`), `POST …/resource-types/:rtId/actions`, and `POST …/deprecate` on either. Entries are never removed. A Deprecated Resource Type makes its Actions count as Deprecated and takes no new Actions. Names are identifiers (a letter, then letters, digits, `_` or `-`), unique ignoring case; CASL's `manage` and `all` are reserved.
- Every Platform Admin action is recorded in the platform audit chain with the Application's ID. The console pages are `/platform-applications.html` and `/platform-application.html?id=…`, shown in a Platform section of the sidebar for Platform Admins only. [`http/platform-applications.http`](http/platform-applications.http) walks through it.

## OAuth: Client Credentials and Scopes

- Scopes are `openid`, `profile`, `email` and `offline_access` (for the Authorization Code flow below) and the Application Scopes `access-check` and `resources:write`, which only Client Credentials tokens carry (`src/access-token/scopes.ts`). A Platform Admin picks each Application's allowed Scopes.
- `POST /v1/oauth/token` (`src/authorization-server/`) takes form-urlencoded `grant_type=client_credentials` and an optional `scope`, with the client ID and secret over HTTP Basic (`client_secret_basic`, never in the body). It returns `{ access_token, token_type: "Bearer", expires_in: 600, scope }` and no refresh token. Without `scope` the token gets every Application Scope the Application is allowed.
- The token is the usual RS256 format with `iss` and `aud` set to Sentinel's URL, `sub` and `client_id` set to the client ID, `scope` and `jti`, and no `pa`, `tid` or `mid`.
- Refusals use the RFC 6749 shape `{ error, error_description }`: `invalid_request` (not form-urlencoded, a repeated parameter, no `grant_type`), `invalid_client` (401 with `WWW-Authenticate: Basic`), `unauthorized_client` (a public client, which may name itself with `client_id`), `unsupported_grant_type` (anything but `client_credentials`, including `password` and `implicit`) and `invalid_scope`. Every response, errors included, has `Cache-Control: no-store`.
- Every issue (`oauth.token_issued`, with the `jti`) and refusal (`oauth.token_refused`, with the error code and client ID) is written to the platform chain with no actor. The endpoint is in the **auth** rate limit category, per client IP, which also bounds the refusals written.
- Access Checks accept the token as `Authorization: Bearer` when it carries `access-check`, and Registered Resource endpoints when it carries `resources:write`, as well as HTTP Basic as before (`@RequiredScope()` on `ClientCredentialsGuard`). A token without the Scope gets `403` with `WWW-Authenticate: Bearer error="insufficient_scope"`. Each use rechecks the Application: removing the Scope, rotating the secret or making the Application public stops its tokens at once.
- An Access Check's `accessToken` may have `aud` set to Sentinel or to the calling Application's client ID.
- [`http/oauth-client-credentials.http`](http/oauth-client-credentials.http) gets a token and runs an Access Check with it.

## OAuth: Authorization Code with PKCE

- A Platform Admin registers each Application's exact redirect URIs (HTTPS, or `http://localhost` for development). `GET /v1/oauth/authorize` takes only `response_type=code`, needs `code_challenge` with `code_challenge_method=S256`, and requires `openid` in `scope`. An unknown client or redirect URI gets a 400 error page and is never redirected; any other error redirects with an RFC 6749 `error` and the `state`.
- A valid request continues on the hosted page `/oauth-authorize.html`: the User logs in (with MFA), picks a Tenant that has enabled the Application and isn't suspended, and approves the Scopes. Its steps post to `POST /v1/auth/refresh/oauth/authorize`, which uses the refresh cookie as the session (read, never rotated). Its Origin check is stricter than other cookie endpoints': only Sentinel's own origin (`APP_URL`), never an Application's allowed origins, since it approves Consents and returns codes. A stored Consent that covers the Scopes skips the consent page unless `prompt=consent`.
- The authorization code is random, stored as its SHA-256, valid for 60 seconds and works once. It is bound to the client, redirect URI, code challenge, User, Membership, Scopes, nonce, and when and how the User logged in (`src/authorization-server/authorization-codes.service.ts`). Presenting a used code again revokes the refresh chain issued from it; its access token can't be recalled and expires within 10 minutes. The Scheduler deletes unused codes once expired, and used ones only once any refresh chain they issued has expired too (14 days), so reuse is still caught.
- `POST /v1/oauth/token` with `grant_type=authorization_code`, `code`, `redirect_uri` and `code_verifier`. A confidential client authenticates with HTTP Basic, a public client sends only `client_id`. It returns `access_token`, `id_token`, `scope` and, with `offline_access`, `refresh_token`.
  - The access token has `aud` set to the client ID, `scope`, `tid`, `mid` and header `typ: at+jwt` (RFC 9068), and no `pa`. Sentinel's own API refuses it; an Access Check by that Application accepts it.
  - The ID token has `iss`, `sub`, `aud`, `exp`, `iat`, `auth_time`, `nonce` (when sent) and `amr`, plus `email` and `email_verified` with `email` and `name` with `profile`. Its header is `typ: JWT`, and access token checks demand `at+jwt` for any audience but Sentinel's, so an ID token never passes as an access token.
  - The refresh token comes in the body, never a cookie. Its chain (`refresh_chains.applicationId`) is bound to the client: `grant_type=refresh_token` rotates it with the same reuse detection as Sentinel's own logins, another client's token is `invalid_grant`, and the cookie endpoints refuse it. It stops working once the Tenant is suspended, the Membership ends or the Tenant disables the Application.
- `GET /v1/me/consents` lists the User's Consents and `DELETE /v1/me/consents/:applicationId` withdraws one, revoking that Application's refresh tokens for the User and any code not yet exchanged. Account settings (`/`) shows them as Connected Applications.
- Audit Log: `oauth.consent_granted` and `oauth.consent_withdrawn` in the platform chain (a Consent spans Tenants); `oauth.authorization_denied`, `oauth.code_issued`, `oauth.code_reused` and `oauth.user_tokens_issued` in the chosen Tenant's chain. Refused authorize requests are `oauth.authorize_refused` and refused token requests `oauth.token_refused`, both in the platform chain with no actor.
- [`http/oauth-authorization-code.http`](http/oauth-authorization-code.http) walks through the flow and the token exchange.
- Why only this flow, and why PKCE even for confidential clients: [ADR 0004](docs/adr/0004-authorization-code-with-pkce-only.md). Why Sentinel is built rather than bought: [ADR 0005](docs/adr/0005-build-sentinel-rather-than-buy.md).

## OpenID Connect: discovery and userinfo

- `GET /.well-known/openid-configuration` (outside `/v1`, next to the JWKS) is the OpenID Connect Discovery document, so a standard OIDC library needs only the issuer URL (`APP_URL`) and a client ID. It lists the issuer, the authorize, token and userinfo endpoints, `jwks_uri`, every Scope, `response_types_supported: ["code"]`, the `authorization_code`, `refresh_token` and `client_credentials` grants, `code_challenge_methods_supported: ["S256"]`, `id_token_signing_alg_values_supported: ["RS256"]`, `token_endpoint_auth_methods_supported: ["client_secret_basic", "none"]` and the claims Sentinel issues (`src/authorization-server/discovery.controller.ts`). Cacheable for 5 minutes and not rate limited, like the JWKS.
- `GET` or `POST /v1/oauth/userinfo` with `Authorization: Bearer` and a User's access token issued to an Application (`aud` = its client ID, `typ: at+jwt`) carrying `openid`. It answers `{ sub }` plus `email` and `email_verified` with the `email` Scope and `name` with `profile`: the same claims as the ID token. `Cache-Control: no-store`.
  - Refused with `401` and `WWW-Authenticate: Bearer error="invalid_token"`: Sentinel's own access tokens, Client Credentials tokens, ID tokens, expired or badly signed tokens, and tokens whose Application is gone, whose User is gone or whose Consent was withdrawn (checked on every call, so withdrawing a Consent stops userinfo at once). Claims are released only for Scopes both the token and the current Consent cover. No token at all gets a bare `Bearer` challenge.
  - A token without `openid` (say, refreshed with a narrower `scope`) gets `403` with `error="insufficient_scope"`.
  - Counted in the **application** rate limit category, by client IP.
- Why access tokens and ID tokens have different audiences, and what checks `aud`: [ADR 0006](docs/adr/0006-token-audiences.md).
- [`http/oidc-discovery-userinfo.http`](http/oidc-discovery-userinfo.http) fetches the discovery document and calls userinfo.

### Rotating the signing key

Every key in the JWKS verifies tokens, and only `JWT_PRIVATE_KEY_FILE` signs. A token names its key in its `kid` header, so old and new tokens verify side by side. To replace the key without logging anyone out or breaking an Application's cached JWKS:

1. **Generate** the new key: `npm run keys:generate -- keys/jwt-next.pem`.
2. **Publish it first.** Set `JWT_PUBLISHED_KEY_FILES=keys/jwt-next.pem` and restart. The JWKS now lists both keys; tokens are still signed with the old one. Wait at least as long as Applications cache the JWKS (Sentinel sends `max-age=300`; allow for longer caches in Applications you don't control).
3. **Switch.** Set `JWT_PRIVATE_KEY_FILE=keys/jwt-next.pem` and `JWT_PUBLISHED_KEY_FILES=keys/jwt-private.pem` (the old key; its public half is enough) and restart. New tokens carry the new `kid`; tokens signed with the old key keep verifying.
4. **Retire the old key** once every token it signed has expired: 10 minutes for access and ID tokens. Remove it from `JWT_PUBLISHED_KEY_FILES` and restart. Refresh tokens are opaque and unaffected.

A key listed in both settings is published once. Each published key must be an RSA key of at least 2048 bits, or the app refuses to start. If the signing key leaks, skip the waits: switch and retire at once, which ends every access token in flight.

## Tenant list and suspension

- `GET /v1/platform/tenants` lists every Tenant for Platform Admins, newest first and paginated: name, Membership count, enabled Application count, creation date and `suspendedAt`. The counts are the only Tenant-owned reads: each is made through `ScopedPrisma.inTenant()` in that Tenant's own RLS context, and only the numbers are returned.
- `POST /v1/platform/tenants/:id/suspend` and `…/reactivate` set and clear `tenants.suspendedAt` (409 when already in that state), locking the Tenant row (switches and refreshes read it `FOR SHARE`, so none can slip past a suspension), and record `tenant.suspended` or `tenant.reactivated` in the platform chain.
- While a Tenant is suspended: switching into it gets `403`; a refresh of a login whose Active Tenant it is drops the Tenant from the login (the new access token has no `tid`, and the Tenant picker shows it as Suspended); `TenantAdminGuard` refuses its console at once, even with an unexpired access token; and every Access Check in it is denied with `tenant-suspended`. Its data is untouched, and Users can still leave it.
- The console page is `/platform-tenants.html`. [`http/platform-tenants.http`](http/platform-tenants.http) walks through it.

## Role Templates and Enablement

- Role Templates are default Roles an Application ships, kept in the platform-level `role_templates` and `role_template_permissions` tables. Platform Admins manage them under `/v1/platform/applications/:id/role-templates` (list, `POST`, `PATCH :tid` for name and description, `DELETE :tid`, `POST :tid/permissions`, `DELETE :tid/permissions/:pid`). A Permission is `{ resourceType, action, inverted }`, CASL's raw-rule shape; a new one must use Schema entries that aren't Deprecated. Changes lock the Application row, like Schema changes, and are recorded in the platform chain (`role_template.*`).
- Tenant Admins browse every registered Application at `GET /v1/tenants/current/applications` and enable or disable one with `POST …/:id/enable` and `POST …/:id/disable`. The console pages are `/applications.html` and `/application.html?id=…`.
- `enablements`, `roles` and `permissions` are Tenant-owned (RLS). The first enable creates the Enablement row and copies each Role Template into the Tenant as an ordinary Role, leaving out Permissions on Deprecated entries. The copies are never synced: later template changes don't reach them. Disabling sets `disabledAt` and keeps the Roles; enabling again clears it and copies nothing. Each change locks the Tenant row and holds the Application row `FOR SHARE`, so templates can't change mid-copy.
- A Permission whose Resource Type or Action is Deprecated keeps working but is flagged (`deprecated: true`) on both consoles, and the Applications list counts them per Application.
- Enablement changes are recorded in the Tenant's chain (`application.enabled`, `application.disabled`). The code lives in `src/access-rules/` (Tenant side), which imports the platform-level `applications` module, never the reverse. [`http/enablement-role-templates.http`](http/enablement-role-templates.http) walks through it.

## Roles and Permissions

- Tenant Admins manage their Tenant's Roles under `/v1/tenants/current/roles` (list with an optional `applicationId` filter, `POST`, `GET :id`, `PATCH :id` for name and description, `DELETE :id`, `POST :id/permissions`, `DELETE :id/permissions/:pid`). `GET /v1/tenants/current/permissions` lists every Permission in the Tenant, filterable by `applicationId` and `resourceType`. The console pages are `/roles.html`, `/role.html?id=…` and `/permissions.html`.
- Creating a Role or adding a Permission needs the Application enabled (409 otherwise). Renaming, deleting and removing Permissions also work while it is disabled, so a Tenant can clean up. Role names are unique within an Application ignoring case; every change locks the Tenant row, and adding a Permission also holds the Application row `FOR SHARE` so its Schema entry can't be Deprecated at the same moment.
- A Permission is `{ resourceType, action, inverted, conditions }`. Conditions are CASL/Mongo-style JSON, checked on save by `parseConditions()` in `src/access-rules/conditions.ts`: only the operators CASL's default matcher evaluates (`$eq`, `$ne`, `$lt`, `$lte`, `$gt`, `$gte`, `$in`, `$nin`, `$all`, `$size`, `$exists`, `$elemMatch`); no `$regex` or `$options`; no `$and`, `$or`, `$nor` or `$not`, which CASL reads as attribute names, so they would never match (use one Permission per alternative); attribute paths are dotted identifiers; the only placeholders are `${user.id}`, `${membership.id}` and `${tenant.id}`, each as a whole string value. The result must also compile with CASL's own matcher. An empty object means no Condition.
- The JSON body parser refuses any `__proto__` key (`src/common/json-body.ts`): copying a body into a DTO drops such keys silently, which would let part of a Condition vanish and widen its Permission.
- Every change is recorded in the Tenant's chain (`role.created`, `role.updated`, `role.deleted`, `role.permission_added`, `role.permission_removed`) with the Permission written out, Condition included. [`http/roles-permissions.http`](http/roles-permissions.http) walks through it.

## Role Assignments

- Tenant Admins give Roles to Memberships under `/v1/tenants/current/role-assignments` (list newest first, filterable by `membershipId`, `roleId`, `applicationId` and `status`; `POST` with `{ membershipId, roleId, expiresAt? }`; `GET :id`; `POST :id/revoke`). `GET /v1/tenants/current/memberships/:id/effective-permissions` shows every Permission a Membership holds now, by Application, flagging allows that an unconditional deny of the same Action always beats. The console page is `/role-assignments.html`, linked from each member on `/members.html`.
- A Role Assignment applies across the whole Tenant. Assigning needs the Role's Application enabled (409 otherwise), and a Membership can't hold the same Role twice at once. `expiresAt` (with a time zone, in the future, within 10 years) makes it a Temporary Role Assignment.
- `role_assignments` is Tenant-owned (RLS) and rows are never deleted. Active means not revoked and `expiresAt` empty or later than now (`activeAssignmentWhere()` in `src/access-rules/role-assignment-ending.ts`); every reader that decides access applies it itself, so an assignment stops counting at exactly its expiry time whether or not the Scheduler has marked it yet.
- Revoking sets `revokedAt` and `endReason`. Deleting a Role or removing a Membership (or leaving) revokes its active assignments in the same transaction (`endReason` `ROLE_DELETED` or `MEMBERSHIP_ENDED`), then the foreign key is set to null; the row keeps the User, Application and Role name for reports and Access Reviews. Any new path that deletes a Membership or Role (such as erasure) must call `endRoleAssignments()` the same way; as a backstop, a row whose Membership or Role is gone never counts as active.
- Every change is recorded in the Tenant's chain (`role_assignment.created`, `role_assignment.revoked` with `reason`), targeting the User so the Audit Log's user filter finds it. [`http/role-assignments.http`](http/role-assignments.http) walks through it.

## Scheduler and expiring access

- One `@nestjs/schedule` cron job runs every minute (`src/scheduler/`). It only records what time has already decided; no access decision waits for it. A run still going when the next minute starts is skipped on that instance.
- It marks Temporary Role Assignments whose expiry time has passed (not revoked, not yet marked) by setting `expiryRecordedAt`, and writes `role_assignment.expired` (no actor, `expiresAt` in the payload) to that Tenant's chain, in the same transaction (`RoleAssignmentExpiry` in `src/access-rules/role-assignment-expiry.ts`). RLS hides Role Assignments outside a Tenant context, so it walks the Tenant list and works inside each Tenant in turn, taking the Tenant lock only when something is due. A marked row is never picked again, so a repeated or concurrent run (another instance) changes nothing more; a Tenant that fails is logged and retried next minute.
- The same job closes Access Reviews past their due date (`AccessReviewClosing` in `src/access-reviews/access-review-closing.ts`; see Access Reviews below), deletes rate limit counters whose window has ended (`RateLimitCounters` in `src/rate-limiting/`), and deletes expired authorization codes (`AuthorizationCodeService`). Each task runs even if the one before it failed.
- Tenant Admins see the report at `GET /v1/tenants/current/reports/expiring-role-assignments?withinDays=7` (active Temporary Role Assignments expiring within the look-ahead window, 1 to 365 days, default 7, soonest first) and `GET /v1/tenants/current/reports/expired-role-assignments` (most recently expired first). Both are paginated and keyed on `expiresAt`. The console page is `/expiring-access.html`; [`http/expiry-report.http`](http/expiry-report.http) walks through it.

## Access Reviews

- Tenant Admins run them under `/v1/tenants/current/access-reviews`: `POST` with `{ applicationId, dueAt }` starts one for an enabled Application (`dueAt` with a time zone, in the future, within 365 days) and snapshots every Role Assignment active in it as an item, ordered by member email, then Role name. `409` if the Application isn't enabled, already has an open review, or nobody holds a Role in it. `GET` lists reviews newest first (filters `status` `open` or `closed`, `applicationId`), `GET :id` gives one, and both carry `progress` (`total`, `pending`, `certified`, `revoked`, `autoRevoked`).
- `GET :id/items` lists the items (filter `outcome`: `pending`, `certified`, `revoked`, `auto-revoked`), each with the member, Role, the Role Assignment as it stands now, and who decided it and when. Once the review has closed, this is the Access Review outcome report.
- Any Tenant Admin can `POST :id/items/:itemId/certify` or `.../revoke` until the due date. Revoking ends the Role Assignment at once. A decision is final, and an expired assignment can only be revoked. Revoking a Role Assignment any other way while its item is pending (the Role Assignments page, the per-Registered-Resource view, deleting its Role, removing its Membership) records the item as revoked by that actor (`resolveReviewItemsAsRevoked()` in `src/access-rules/review-item-resolution.ts`, kept with the Role Assignment code so `access-rules` never depends on `access-reviews`). Any new revoke path must call it too. Once the due date has passed it leaves items alone, so what is still undecided then is always auto-revoked, however soon after it the Scheduler runs.
- The per-Registered-Resource view (`GET /v1/tenants/current/registered-resources/:id/access`) lists each member's active Role Assignments in the Application (`assignments`, with `decidesAnswer` and `pendingReviewItemId`) and names the open review (`openReview`), so `/registered-resource.html` can revoke them.
- At the due date, decisions stop. Within a minute, the Scheduler revokes each pending item's Role Assignment if it is still active (`endReason` `AUTO_REVOKED`, no actor), records the item as auto-revoked, and closes the review. It works in batches of 50 items per transaction, so an interrupted run carries on next minute.
- Audit Log entries are `access_review.started`, `.item_certified`, `.item_revoked`, `.item_auto_revoked` (no actor) and `.closed` (no actor, with the final counts), plus `role_assignment.revoked` with `accessReviewId` whenever a decision ends an assignment. Every decision locks the Tenant row, like other Role Assignment changes.
- `access_reviews` and `access_review_items` are Tenant-owned (RLS). A partial unique index allows one open review per Application. The console pages are `/access-reviews.html` and `/access-review.html?id=`. [`http/access-reviews.http`](http/access-reviews.http) walks through it.

## Access Checks

- An Application asks `POST /v1/access-checks` with its client ID and secret over HTTP Basic (`ClientCredentialsGuard` in `src/applications/client-credentials.guard.ts`, 401 with a `WWW-Authenticate` challenge otherwise) and a body of `{ accessToken, action, resourceType, resource?: { id?, attributes? } }`, where `accessToken` is the User's Sentinel access token with an Active Tenant. The answer is `200 { allowed, reason }`, plus `roleId` and `permissionId` for `matched-allow` and `matched-deny`. The other reasons are `no-matching-permission`, `tenant-suspended`, `application-not-enabled` and `no-membership`.
- An Action or Resource Type outside the Application Schema is a 400, not a deny. Names match exactly, so `invoice` against `Invoice` is a 400. Deprecated entries can still be asked about, because existing Permissions may use them. An invalid or expired access token is a 401, and a token without an Active Tenant is a 400.
- Order: the Application is authenticated, then the User's token is verified, then, inside one transaction in the token's Tenant, the Schema is checked (so an unknown Action is a 400 even for a suspended Tenant: it's a bug in the Application, not a question), then the Tenant (`tenants.suspendedAt`; ticket 12 adds the endpoints that set it), the Enablement, the Membership (the token's `mid`, which must still exist for that User), and the Permissions of the Membership's active Role Assignments in this Application. Then the engine runs and the Audit Log entry is written. Everything is read fresh from Postgres, so a Temporary Role Assignment stops counting at exactly its expiry time.
- The engine, `evaluateAccess()` in `src/access-check/access-check-engine.ts`, is a pure function with no HTTP or Prisma. It replaces placeholder values (`${user.id}`, `${membership.id}`, `${tenant.id}`, only as whole strings) in a copy of each Condition, adds all allows before all denies so a matching Deny Rule always wins, and asks CASL for the rule that decides the request. If no Permission matches, including when there are no Roles, the answer is deny.
- Every Access Check is written to the Tenant's Audit Log as `access_check.allowed` or `access_check.denied`, with the Membership, Action, Resource Type, resource ID, reason and deciding Role and Permission. The resource's attributes are not stored. Requests refused with a 400 or 401 never become Access Checks and aren't recorded. These entries are unchained (`AuditLog.recordUnchainedIn()`: no `seq` or hashes, and no chain-head lock), so concurrent checks don't queue, and integrity verification skips them. [`http/access-checks.http`](http/access-checks.http) walks through the whole flow.
- Tenant Admins can try one from the console at `/test-access.html` (linked from each member on `/members.html`): `POST /v1/tenants/current/test-access` with `{ membershipId, applicationId, action, resourceType, resource? }` runs the same gates and engine for one of the Tenant's Memberships and returns the same answer, without the client secret. An unknown Membership or Application is a 404. A test isn't an Access Check, so it isn't written to the Audit Log. [`http/test-access.http`](http/test-access.http) shows it.

## Registered Resources

- An Application tells Sentinel about specific resources with its client ID and secret over HTTP Basic, under `/v1/registered-resources/:tenantId`: `PUT :resourceType/:resourceId` with `{ "attributes": { ... } }` registers one (`201`) or replaces its attributes (`200`), `GET` reads it, `DELETE` removes it (`204`), and `GET` on the Tenant lists the Application's own, newest first (`resourceType` filter). `resourceId` is the Application's own ID, URL-encoded in the path, as it sends in an Access Check's `resource.id`.
- The Tenant must have the Application enabled; otherwise, or for an unknown Tenant, it is a `403`. A Resource Type outside the Application Schema is a `400`; Deprecated ones are accepted. Attributes are a JSON object of at most 16 KiB and 8 levels.
- Each change is in the Tenant's audit chain with no actor (`registered_resource.created`, `.updated` with the changed attribute names, `.deleted`); attribute values are left out. A `PUT` that changes nothing writes nothing.
- `registered_resources` is Tenant-owned (RLS).
- Tenant Admins see them at `/registered-resources.html`: `GET /v1/tenants/current/registered-resources` (filters `applicationId`, `resourceType`, `resourceId`) and `GET .../:id`. They can also register one by hand from that page: `POST /v1/tenants/current/registered-resources` with `{ applicationId, resourceType, resourceId, attributes? }` (`201`; `409` if already registered or the Application isn't enabled, `404` for an unknown Application, `400` for a Resource Type outside its Schema). Its audit entry has the Tenant Admin as actor; keeping attributes current is still the Application's job. The access-by-Registered-Resource report, `GET .../:id/access` and the page `/registered-resource.html?id=`, runs the Access Check gates and engine for each Membership with an active Role in the resource's Application (oldest first, paginated), for each Action of its Resource Type, against the stored attributes. Each answer is the Access Check's `{ allowed, reason, roleId?, permissionId? }`; `deniedBecause` names a suspension or missing Enablement that denies them all.
- [`http/registered-resources.http`](http/registered-resources.http) walks through it.

## Audit Log

- Every authentication event, admin change and Access Check goes through one writer (`AuditLog`), in the same transaction as the change it records. See `src/audit/audit-event-types.ts` for the event types.
- Entries are hash-chained: `hash = SHA-256(prevHash || canonical JSON of the entry)`, starting from 64 zeros. Each Tenant has its own chain. Events not tied to a Tenant (signup, verification, logins, logging out everywhere, profile changes, and later Platform Admin actions) go to the platform chain. Session events (refresh, reuse, logout) join the login's Active Tenant's chain once one is chosen.
- Admin-change routes declare their event with `@Auditable('<event type>')` (type-checked against `AuditEventType`), and their service writes it with `AuditLog.recordDeclared(tx, { tenantId, target, payload })` inside the change's transaction, so the entry and the change commit or roll back together. The global `AuditContextInterceptor` supplies the event type and actor (the access token's User) and never writes entries itself; if a successful `@Auditable` request didn't write its entry, it logs an error naming the route. A request that changes nothing calls `AuditLog.skipDeclared()` instead. A handler that throws writes nothing for its declared event. `tenant.created`, `user.mfa_enabled` and `user.mfa_disabled` are the reference examples. Authentication flows keep calling `recordIn` with explicit event types, since their outcomes are decided inside services.
- Every entry written during a request records its `requestId` (the `X-Request-Id`), `ip` (`req.ip`, which respects `TRUST_PROXY`) and `userAgent` (cut to 512 characters), Access Checks included. Scheduler and startup entries have none. The hash covers each of the three only when it is set, so entries from before they existed still verify.
- Writes to one chain are serialized by locking its row in `audit_chain_heads` until the transaction ends. The head also records the newest entry, so removing entries from the end is detected too.
- `audit_events` is the one table whose `tenantId` may be null (platform entries). RLS shows a Tenant's entries in its context, and platform entries only when no Tenant context is set. A trigger rejects `UPDATE`, `DELETE` and `TRUNCATE`.
- Tenant Admins: `GET /v1/audit-events` (filters `from`, `to` (exclusive), `user` (ID or email, as actor or target), `eventType`, `applicationId`; paginated with `limit` and `cursor`), `GET /v1/audit-events/types` and `GET /v1/audit-events/integrity`, which reports the first broken link, if any. The console page is `/audit-log.html`.
- Platform Admins: `GET /v1/platform/audit-events` and `GET /v1/platform/audit-events/integrity` for the platform chain.
- The chain proves entries weren't changed, removed or inserted by anyone who can't also rewrite `audit_chain_heads`. A database superuser who rewinds the head after deleting the newest entries goes undetected; anchoring head hashes outside the database (in a signed export, say) would close that.
- [`http/audit.http`](http/audit.http) walks through it, including how to tamper with an entry to see the check fail.

## Security Alerts

- `AuditLog` runs the fixed rules (`src/security-alerts/security-alert-rules.ts`) on every entry it writes, chained or not, in the same transaction, so an alert commits or rolls back with the entry that raised it. Raising an alert writes no audit entry, so the rules never see their own output.
- **Repeated failed logins:** 5 or more within 15 minutes for one User (`auth.login_failed`, plus `auth.email_code_failed` while finishing an MFA login). Attempts refused because another check for the account was running (`busy`, `attempt-in-progress`) don't count. Raised in every Tenant where the User has a Membership, at most once per Tenant per 15 minutes. A failure for an email nobody uses raises nothing.
- **Refresh-token reuse:** raised in the Tenant recorded in the reused token. Each refresh token stores the Active Tenant it was issued for (`refresh_tokens.activeTenantId`), and `auth.refresh_token_reused` joins that Tenant's chain, even if the login has since switched or dropped it. Nothing is raised for a token issued before a Tenant was chosen.
- **Denied Access Checks:** 50 or more `access_check.denied` for one Application in one Tenant within 5 minutes, then not again until 5 minutes after that alert. Concurrent checks take an advisory lock per Tenant and Application before raising; a partial index on denials keeps the count cheap.
- **Tenant Admin flag:** every `membership.admin_granted` and `membership.admin_revoked`, naming the member and the Tenant Admin who changed it. A Tenant Admin's Membership being removed or left (`membership.removed` or `membership.left` with `wasTenantAdmin: true`) also takes the flag away, so it raises one too (`membershipEnded` in the details).
- Raw SQL that compares a `timestamp` column (stored as UTC) with a `Date` parameter must convert the parameter with `AT TIME ZONE 'UTC'`; otherwise Postgres shifts it by the session's `TimeZone` (see `utc()` in the rules).
- `security_alerts` is Tenant-owned (RLS). Tenant Admins list alerts with `GET /v1/tenants/current/security-alerts` (newest first; filters `status` `open` or `acknowledged`, `rule` `repeated-failed-logins`, `refresh-token-reused`, `access-check-denials-spike` or `tenant-admin-changed`; paginated) and acknowledge one with `POST .../:alertId/acknowledge` (`409` if already acknowledged; writes `security_alert.acknowledged`). The console page is `/security-alerts.html`; [`http/security-alerts.http`](http/security-alerts.http) walks through it.

## API security

- `helmet` sets security headers on every response. The Content-Security-Policy allows scripts only from Sentinel's own files (`script-src 'self'`, no inline scripts or `on…` attributes), so every page loads its script from `public/*.js`. Framing is denied. HSTS is sent only when `NODE_ENV=production`; production expects TLS from a reverse proxy (`TRUST_PROXY`).
- One list of trusted browser origins (`TrustedOrigins`): `APP_URL`, the `CORS_ALLOWED_ORIGINS` entries and every registered Application's allowed origins. CORS allows exactly these.
- Endpoints that read the refresh cookie (`POST` and `DELETE /v1/auth/refresh`, `PUT /v1/auth/refresh/active-tenant`) use `CookieOriginGuard`: the `Origin` (or `Referer`) must be a trusted origin. Anything else, and a request with neither header, gets 403. This is CSRF defence on top of `SameSite`. Later cookie endpoints (the social login callback, the OAuth pages) use the same guard.
- Every request gets an ID: an incoming `X-Request-Id` that is a UUID is kept, anything else is replaced. It comes back in the `X-Request-Id` header (exposed to CORS callers), is tagged onto log lines written during the request (`[request <id>]`), and is in every error body. `currentRequestId()` (`src/common/request-context.ts`) reads it anywhere in the request.
- One global exception filter answers every error with `{ statusCode, message, requestId }`. Client errors keep their message; anything unexpected (a Prisma error, a bug) is logged with its stack and answered with a generic `500 Internal server error` (a failed health check with just `503 Service unavailable`), so database details, stack traces and file paths never reach the client. Request bodies that can't be parsed get a 400 (413 if too large) in the same shape, without the parser's own wording.
- Raw SQL uses only Prisma's tagged templates; ESLint forbids `$queryRawUnsafe` and `$executeRawUnsafe`.
- [`http/security-hardening.http`](http/security-hardening.http) walks through it.

## Rate limiting

- `@nestjs/throttler` with its storage in Postgres (`rate_limit_counters`, a platform-level table), per [ADR 0002](docs/adr/0002-no-redis.md). Counters are fixed windows: each request bumps its caller's counter for the current window with one upsert, and the Scheduler's cron job deletes counters whose window has ended.
- Three limits, each a number of requests per window from [Configuration](#configuration). Every route in a category shares one counter per caller:
  - **auth**, per client IP: signup, email verification, login, MFA code and resend, password reset, and the Invitation link endpoints. Marked with `@RateLimit('auth')`; on `SessionsController` it is the class default, and the refresh and logout-everywhere endpoints opt back into `console`. The OAuth token endpoint is in it too; the authorize endpoint will join it when it lands.
  - **application**, per Application: Access Checks and Registered Resource calls (`@RateLimit('application')`).
  - **console**, per User: everything else, the default for an unmarked route. That includes the refresh-cookie endpoints, which have no access token, so they count per IP.
- The limiter runs before the routes' own guards, so it identifies the caller itself: it verifies the access token, or looks up the client credentials or Client Credentials token (shared with `ClientCredentialsGuard`, so it happens once per request). A caller it can't identify, such as a wrong client secret or an expired token, is counted per IP in that category. A flood of bad credentials is limited too, but can't use up a real Application's or User's own limit.
- Over the limit: `429 Too many requests` with `Retry-After` (seconds until the window ends). Every limited response has `X-RateLimit-Limit`, `-Remaining` and `-Reset`, and CORS exposes them. Health, the JWKS and the discovery document are exempt (`@SkipThrottle()`).
- Reaching a limit is logged once per caller per window (`[RateLimit] Rate limit reached for console:user:<id>`), not audited, so a flood can't fill the Audit Log.
- Lockout ([MFA, lockout and password reset](#mfa-lockout-and-password-reset)) still protects each account. Rate limits protect the service.
- **Cost.** Every limited request writes to Postgres: one upsert on a small table, about as cheap as a write gets, but still a write and a WAL record on the hot path, Access Checks included. That's fine at this project's scale. Redis (an in-memory `INCR` with expiry) is worth adding when that write shows up in latency or database load, for example with many app instances or thousands of Access Checks a second. Swapping it in only means another `ThrottlerStorage`. Application endpoints also look up the client before counting, but that is the lookup `ClientCredentialsGuard` needs anyway (done once per request); only a refused flood of bad credentials pays it without getting further.
- Behind a proxy, set `TRUST_PROXY` so the per-IP limit sees the client's address rather than the proxy's.
- [`http/rate-limiting.http`](http/rate-limiting.http) walks through it.

## Commands

| Command | What it does |
|---|---|
| `npm run mail:up` | Start only Mailpit (when using a local PostgreSQL) |
| `npm run db:up` / `npm run db:down` | Start or stop Postgres and Mailpit in Docker |
| `npm run start:dev` | Run the app with reload on change |
| `npm run build` | Compile to `dist/` |
| `npm run lint` | Lint with ESLint |
| `npm run typecheck` | Typecheck with `tsc --noEmit` |
| `npm run prisma:migrate` | Create a migration file and apply it (development) |
| `npm run prisma:deploy` | Apply existing migrations (deployment) |
| `npm run keys:generate` | Create the access-token signing key at `keys/jwt-private.pem` |

## Database user

The app and migrations both connect as the `postgres` user. Because `postgres` is a superuser, Postgres never applies Row-Level Security to it, so the app logs a warning at startup.
