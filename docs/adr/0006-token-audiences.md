# Access tokens and ID tokens have different audiences and purposes, and Sentinel checks aud

Sentinel issues three kinds of JWT, all signed with the same key: access tokens for its own console and API, access tokens for an Application (from the Authorization Code flow), and ID tokens. Every verifier checks `aud`; where `aud` alone can't tell two kinds apart (an Application's access token and its ID token share it), the `typ` header does, and the other kinds are told apart by their claims (a Client Credentials token has `client_id`, a User's has no `client_id`). We chose this over a single token type that every endpoint accepts, because a token that is valid everywhere can be replayed anywhere: an Application that receives a User's token could otherwise call Sentinel's own API as that User.

- **Sentinel's own access token**: `aud` is Sentinel's issuer URL. It authorizes calls to Sentinel's API. Sentinel's guards accept only this audience and only tokens with a User, so neither an Application's token nor a Client Credentials token works against the console.
- **An Application's access token for a User**: `aud` is the Application's client ID, header `typ: at+jwt` (RFC 9068). It authorizes calls to that Application's API, and to Sentinel's endpoints meant for it: an Access Check by that same Application, and `GET /v1/oauth/userinfo`. Another Application can't use it, because its `aud` names someone else.
- **ID token**: `aud` is also the client ID, header `typ: JWT`. It is the Application's proof of who logged in, when and how (OpenID Connect Core section 2). It is read once by the Application that asked for it and is never sent as a credential. Because it shares `aud` and `sub` with the access token, the `typ` header is what keeps one from passing as the other: every access token check demands `at+jwt` for any audience but Sentinel's.

## Consequences

- Applications must check `aud` (their own client ID) and `iss` on every token they accept, not only the signature; any signed Sentinel token passes a signature check. Standard OIDC libraries do this for ID tokens, and RFC 9068 libraries for access tokens.
- Userinfo refuses Sentinel's own tokens, Client Credentials tokens and ID tokens with `401 invalid_token`, and an Application token without `openid` with `403 insufficient_scope`.
- Changing `APP_URL` changes the issuer and the audience of Sentinel's own tokens, so it ends every access token in flight.
