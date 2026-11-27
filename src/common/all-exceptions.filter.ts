import { inspect } from 'node:util';
import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { currentRequestId } from './request-context';

/** Every error response body. message is an array only for request validation failures. */
export interface ErrorBody {
  readonly statusCode: number;
  readonly message: string | readonly string[];
  readonly requestId: string | null;
}

const INTERNAL_ERROR = 'Internal server error';
const FIRST_SERVER_ERROR: number = HttpStatus.INTERNAL_SERVER_ERROR;
const SERVICE_UNAVAILABLE: number = HttpStatus.SERVICE_UNAVAILABLE;

function isMessage(value: unknown): value is string | string[] {
  return typeof value === 'string' || (Array.isArray(value) && value.every((item) => typeof item === 'string'));
}

/** The message an HttpException was thrown with, or its standard status text. */
function httpMessage(exception: HttpException): string | string[] {
  const response = exception.getResponse();
  if (typeof response === 'string') return response;
  if (typeof response === 'object' && response !== null && 'message' in response && isMessage(response.message)) {
    return response.message;
  }
  return exception.message;
}

/**
 * The one exception filter. HttpExceptions keep their status and message; anything else (a Prisma
 * error, a bug) is logged with its stack and answered with a generic 500, so database details,
 * stack traces and file paths never reach the client. Every body carries the request ID.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const requestId = currentRequestId() ?? null;
    let body: ErrorBody;
    if (exception instanceof HttpException && exception.getStatus() < FIRST_SERVER_ERROR) {
      body = { statusCode: exception.getStatus(), message: httpMessage(exception), requestId };
    } else if (exception instanceof HttpException) {
      // 5xx: a failed dependency (such as the health check's database) may describe itself in the
      // message, so only the status goes out.
      const statusCode = exception.getStatus();
      body = { statusCode, message: statusCode === SERVICE_UNAVAILABLE ? 'Service unavailable' : INTERNAL_ERROR, requestId };
      this.logger.error(exception.message, exception.stack);
    } else {
      body = { statusCode: HttpStatus.INTERNAL_SERVER_ERROR, message: INTERNAL_ERROR, requestId };
      this.logger.error(
        exception instanceof Error ? exception.message : inspect(exception),
        exception instanceof Error ? exception.stack : undefined,
      );
    }
    if (res.headersSent) return;
    res.status(body.statusCode).json(body);
  }
}
