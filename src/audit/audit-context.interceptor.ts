import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { Observable, tap } from 'rxjs';
import { verifiedClaimsOf } from '../access-token/access-token.guard';
import { currentRequestId } from '../common/request-context';
import { type AuditContext, auditUserAgent, DeclaredAuditEvent, runWithAuditContext } from './audit-context';
import { Auditable } from './auditable';

/**
 * Puts an audit context (request ID, client IP, user agent, actor and declared event) in
 * AsyncLocalStorage for every request, so AuditLog can copy it into entries. It never writes an
 * entry itself: that happens inside the change's transaction. After a successful @Auditable()
 * request it logs an error if the declared entry was never written, so audit gaps show up.
 * Global interceptors run after guards, so the access token is already verified here.
 */
@Injectable()
export class AuditContextInterceptor implements NestInterceptor {
  private readonly logger = new Logger('AuditContext');

  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Request>();
    const eventType = this.reflector.get(Auditable, context.getHandler());
    const declared = eventType === undefined ? null : new DeclaredAuditEvent(eventType);
    const auditContext: AuditContext = {
      requestId: currentRequestId() ?? null,
      ip: req.ip ?? null,
      userAgent: auditUserAgent(req.get('user-agent')),
      actorUserId: verifiedClaimsOf(req)?.sub ?? null,
      declared,
    };
    const route = `${req.method} ${req.path} (${context.getClass().name}.${context.getHandler().name})`;

    // next.handle() binds the handler to the async context it is called in, so call it inside run.
    return new Observable((subscriber) =>
      runWithAuditContext(auditContext, () =>
        next
          .handle()
          .pipe(
            tap({
              complete: () => {
                if (declared?.pending) {
                  this.logger.error(`${route} succeeded without writing its declared ${declared.eventType} audit entry`);
                }
              },
            }),
          )
          .subscribe(subscriber),
      ),
    );
  }
}
