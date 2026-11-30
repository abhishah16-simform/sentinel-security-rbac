import { Reflector } from '@nestjs/core';
import type { AuditEventType } from './audit-event-types';

/**
 * Declares the Audit Log event a route that changes state records (an admin change, or a User
 * changing their own settings such as MFA). The handler's service writes it with
 * AuditLog.recordDeclared inside the transaction that makes the change; AuditContextInterceptor
 * supplies the event type and actor, and logs an error if a successful request never wrote it.
 */
export const Auditable = Reflector.createDecorator<AuditEventType>();
