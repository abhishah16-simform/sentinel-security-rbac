/**
 * Every kind of Audit Log entry Sentinel writes, with the label the console shows for it.
 * Event types are stored as these strings, so never rename one: add a new type instead.
 */
export const AUDIT_EVENT_TYPES = {
  'user.signed_up': 'Signed up',
  'user.email_verified': 'Verified email address',
  'user.profile_updated': 'Updated profile',
  'user.mfa_enabled': 'Turned on MFA',
  'user.mfa_disabled': 'Turned off MFA',
  'user.password_reset_requested': 'Requested password reset',
  'user.password_reset': 'Reset password',
  'auth.login_succeeded': 'Logged in',
  'auth.login_failed': 'Failed login',
  'auth.email_code_sent': 'Sent email code',
  'auth.email_code_failed': 'Entered wrong email code',
  'auth.account_locked': 'Locked account',
  /** No longer written (routine refreshes were noise); kept so older entries keep their label. */
  'auth.token_refreshed': 'Refreshed session',
  'auth.refresh_token_reused': 'Reused refresh token',
  'auth.logged_out': 'Logged out',
  'auth.logged_out_everywhere': 'Logged out everywhere',
  'tenant.created': 'Created Tenant',
  'tenant.switched': 'Switched Active Tenant',
  'tenant.suspended': 'Suspended Tenant',
  'tenant.reactivated': 'Reactivated Tenant',
  'invitation.sent': 'Sent Invitation',
  'invitation.resent': 'Resent Invitation',
  'invitation.cancelled': 'Cancelled Invitation',
  'invitation.accepted': 'Accepted Invitation',
  'invitation.declined': 'Declined Invitation',
  'membership.removed': 'Removed Membership',
  'membership.left': 'Left Tenant',
  'membership.admin_granted': 'Gave Tenant Admin flag',
  'membership.admin_revoked': 'Removed Tenant Admin flag',
  'platform.admin_created': 'Created Platform Admin',
  'application.registered': 'Registered Application',
  'application.secret_rotated': 'Rotated client secret',
  'application.updated': 'Changed Application client type, Scopes or redirect URIs',
  'application.resource_type_added': 'Added Resource Type',
  'application.resource_type_deprecated': 'Deprecated Resource Type',
  'application.action_added': 'Added Action',
  'application.action_deprecated': 'Deprecated Action',
  'role_template.created': 'Created Role Template',
  'role_template.updated': 'Updated Role Template',
  'role_template.deleted': 'Deleted Role Template',
  'role_template.permission_added': 'Added Permission to Role Template',
  'role_template.permission_removed': 'Removed Permission from Role Template',
  'application.enabled': 'Enabled Application',
  'application.disabled': 'Disabled Application',
  'role.created': 'Created Role',
  'role.updated': 'Updated Role',
  'role.deleted': 'Deleted Role',
  'role.permission_added': 'Added Permission to Role',
  'role.permission_removed': 'Removed Permission from Role',
  'role_assignment.created': 'Assigned Role',
  'role_assignment.revoked': 'Revoked Role Assignment',
  /** No actor: the Scheduler writes it once a Temporary Role Assignment's expiry time has passed. */
  'role_assignment.expired': 'Role Assignment expired',
  'access_review.started': 'Started Access Review',
  'access_review.item_certified': 'Certified Role Assignment in Access Review',
  /** The Tenant Admin who revoked it, from the review or anywhere else while the item was undecided. */
  'access_review.item_revoked': 'Revoked Role Assignment in Access Review',
  /** No actor: the Scheduler writes it for each item still undecided at the due date. */
  'access_review.item_auto_revoked': 'Auto-revoked Role Assignment in Access Review',
  /** No actor: the Scheduler closes a review once its due date has passed. */
  'access_review.closed': 'Closed Access Review',
  /** No actor when the Application wrote it; the Tenant Admin when registered from the console. */
  'registered_resource.created': 'Registered Resource',
  'registered_resource.updated': 'Updated Registered Resource',
  'registered_resource.deleted': 'Removed Registered Resource',
  'security_alert.acknowledged': 'Acknowledged Security Alert',
  'audit.exported': 'Exported Audit Log',
  /** No actor: the Application itself asked, at the token endpoint. */
  'oauth.token_issued': 'Issued Application token',
  'oauth.token_refused': 'Refused Application token',
  /** Authorization Code flow. The User acts; Consents are in the platform chain, the rest in the chosen Tenant's. */
  'oauth.consent_granted': 'Gave Consent to Application',
  'oauth.consent_withdrawn': 'Withdrew Consent from Application',
  'oauth.authorization_denied': 'Refused Application authorization',
  /** No actor: an authorization request the authorize endpoint refused, in the platform chain. */
  'oauth.authorize_refused': 'Refused authorization request',
  'oauth.code_issued': 'Issued authorization code',
  'oauth.code_reused': 'Reused authorization code',
  'oauth.user_tokens_issued': 'Issued tokens to Application',
  /** Access Checks are written unchained (AuditLog.recordUnchainedIn). */
  'access_check.allowed': 'Access Check allowed',
  'access_check.denied': 'Access Check denied',
} as const;

export type AuditEventType = keyof typeof AUDIT_EVENT_TYPES;

export const AUDIT_EVENT_TYPE_NAMES: readonly string[] = Object.keys(AUDIT_EVENT_TYPES);

export function isAuditEventType(value: string): value is AuditEventType {
  return Object.hasOwn(AUDIT_EVENT_TYPES, value);
}
