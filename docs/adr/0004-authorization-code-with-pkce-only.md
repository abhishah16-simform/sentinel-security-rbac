# Only the Authorization Code flow logs Users in, and PKCE is required from every client

Sentinel's authorization endpoint accepts `response_type=code` only, and every request must carry a `code_challenge` with `code_challenge_method=S256`, from public and confidential clients alike. The token endpoint answers `grant_type=password` and `grant_type=implicit` with `unsupported_grant_type`. We chose this over offering the older grants for convenience because OAuth 2.0 Security Best Current Practice (RFC 9700) and the OAuth 2.1 draft both retire them, and a portfolio-sized provider has no legacy clients that need them.

**Implicit grant.** It returns the access token in the redirect URI's fragment. That token ends up in browser history, can leak through `Referer` and browser extensions, can be injected by an attacker into another User's session, and can't be bound to the client that asked for it. Authorization Code with PKCE gives a browser-only Application (a public client) the same result without any of these problems: only a short-lived, single-use code travels through the browser, and only the party holding the code verifier can redeem it.

**Password grant.** It has the Application collect the User's password itself. That teaches Users to type their Sentinel password into other sites, gives every Application the power to phish it, and skips everything Sentinel does at login: email-code MFA, lockout, social login and Consent. An Application that wants to log Users in sends them to Sentinel's hosted page instead.

**PKCE for confidential clients too.** A client secret authenticates the client at the token endpoint, but it does nothing against a code being injected into a session (an attacker who steals a code from one User's redirect plays it into their own login with the same client). PKCE binds the code to the browser session that started the flow, which the secret can't. Requiring it everywhere also means one code path and one rule to explain, and `plain` is refused because it offers no protection once the authorize request is seen.

## Consequences

- Older libraries that default to the implicit flow, or that skip PKCE for confidential clients, must be configured to use Authorization Code with S256. Every current OIDC library supports this.
- The discovery document advertises exactly this: `response_types_supported: ["code"]` and `code_challenge_methods_supported: ["S256"]`.
- Server-to-server callers with no User keep the Client Credentials grant, which never involves a User's password.
