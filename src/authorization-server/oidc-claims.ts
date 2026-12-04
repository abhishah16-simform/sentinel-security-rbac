import type { UserProfile } from '../identity/identity.service';

/** The OpenID Connect claims about a User that the email and profile Scopes release. */
export interface ScopedUserClaims {
  /** Present when the email Scope was granted. */
  readonly email?: { readonly email: string; readonly verified: boolean };
  /** Present when the profile Scope was granted. */
  readonly name?: string;
}

/** What the granted Scopes allow an Application to learn about the User: the same for ID tokens and userinfo. */
export function scopedUserClaims(profile: UserProfile, scopes: readonly string[]): ScopedUserClaims {
  return {
    ...(scopes.includes('email') ? { email: { email: profile.email, verified: profile.emailVerified } } : {}),
    ...(scopes.includes('profile') ? { name: `${profile.firstName} ${profile.lastName}`.trim() } : {}),
  };
}
