import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuditContextInterceptor } from './audit-context.interceptor';
import { AuditIntegrity } from './audit-integrity.service';
import { AuditLog } from './audit-log.service';

/**
 * The Audit Log writer and integrity check. Imports no Nest module, so every module can record
 * events through it. The writer runs the Security Alert rules (plain functions in
 * src/security-alerts/) on each entry. The console endpoints live in AuditConsoleModule.
 * It also registers AuditContextInterceptor globally, which gives entries their request context.
 */
@Module({
  providers: [AuditLog, AuditIntegrity, { provide: APP_INTERCEPTOR, useClass: AuditContextInterceptor }],
  exports: [AuditLog, AuditIntegrity],
})
export class AuditModule {}
