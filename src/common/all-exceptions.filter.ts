import { inspect } from 'node:util';
import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { sendErrorBody } from './error-body';

const INTERNAL_SERVER_ERROR: number = HttpStatus.INTERNAL_SERVER_ERROR;
const SERVICE_UNAVAILABLE: number = HttpStatus.SERVICE_UNAVAILABLE;

function isMessage(value: unknown): value is string | string[] {
  return typeof value === 'string' || (Array.isArray(value) && value.every((item) => typeof item === 'string'));
}

/** The message a 4xx HttpException was thrown with (an array for validation failures). */
function clientMessage(exception: HttpException): string | string[] {
  const response = exception.getResponse();
  if (typeof response === 'string') return response;
  if (typeof response === 'object' && response !== null && 'message' in response && isMessage(response.message)) {
    return response.message;
  }
  return exception.message;
}

/**
 * The one exception filter. 4xx HttpExceptions keep their status and message. Everything else (a
 * Prisma error, a bug, a failed dependency such as the health check's database) is logged with its
 * stack and answered with only its status and a generic message, so database details, stack traces
 * and file paths never reach the client. Every body carries the request ID.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const status = exception instanceof HttpException ? exception.getStatus() : INTERNAL_SERVER_ERROR;
    if (exception instanceof HttpException && status < INTERNAL_SERVER_ERROR) {
      sendErrorBody(res, status, clientMessage(exception));
      return;
    }
    this.logger.error(
      exception instanceof Error ? exception.message : inspect(exception),
      exception instanceof Error ? exception.stack : undefined,
    );
    sendErrorBody(res, status, status === SERVICE_UNAVAILABLE ? 'Service unavailable' : 'Internal server error');
  }
}
