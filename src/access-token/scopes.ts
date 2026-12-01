/** The OpenID Connect Scopes, used by the Authorization Code flow. */
export const OIDC_SCOPES = ['openid', 'profile', 'email', 'offline_access'] as const;

/** The Application Scopes, which only Client Credentials tokens carry. */
export const APPLICATION_SCOPES = ['access-check', 'resources:write'] as const;

export type ApplicationScope = (typeof APPLICATION_SCOPES)[number];

/** Every Scope a Platform Admin can allow an Application to request. */
export const SCOPES: readonly string[] = [...OIDC_SCOPES, ...APPLICATION_SCOPES];

export function isApplicationScope(scope: string): scope is ApplicationScope {
  return APPLICATION_SCOPES.some((known) => known === scope);
}

/** RFC 6749 section 3.3: scope-token = 1*( %x21 / %x23-5B / %x5D-7E ). */
const SCOPE_TOKEN = /^[\x21\x23-\x5B\x5D-\x7E]+$/;

/** The Scopes in a space-delimited scope string, without repeats, or null if it isn't well formed. */
export function parseScopeList(raw: string): readonly string[] | null {
  const scopes = raw.split(' ');
  if (scopes.some((scope) => !SCOPE_TOKEN.test(scope))) return null;
  return [...new Set(scopes)];
}
