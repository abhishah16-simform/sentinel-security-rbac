import type { OidcUserClaims } from '../access-token/access-token.service';
import type { UserProfile } from '../identity/identity.service';

/** What the granted Scopes allow an Application to learn about the User: the same for ID tokens and userinfo. */
export function scopedUserClaims(profile: UserProfile, scopes: readonly string[]): OidcUserClaims {
  return {
    ...(scopes.includes('email') ? { email: profile.email, email_verified: profile.emailVerified } : {}),
    ...(scopes.includes('profile') ? { name: `${profile.firstName} ${profile.lastName}`.trim() } : {}),
  };
}
