import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Response } from 'express';
import type { ApplicationSummary } from '../applications/applications.service';
import { BASIC_CHALLENGE } from '../applications/client-credentials.guard';
import { AllExceptionsFilter } from '../common/all-exceptions.filter';

/** The RFC 6749 section 5.2 error codes the token endpoint answers with. */
export type OAuthErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unauthorized_client'
  | 'unsupported_grant_type'
  | 'invalid_scope';

/** The RFC 6749 error body. */
export interface OAuthErrorBody {
  readonly error: OAuthErrorCode;
  readonly error_description: string;
}

/** How far a refused request got: the client ID it named, and the Application once that is known. */
export interface RefusedClient {
  readonly clientId?: string;
  readonly application?: ApplicationSummary;
}

/** A token endpoint refusal, answered as { error, error_description }. */
export class OAuthError extends HttpException {
  constructor(
    readonly code: OAuthErrorCode,
    readonly description: string,
    readonly client: RefusedClient = {},
  ) {
    // invalid_client is 401 with a challenge (section 5.2); every other refusal is 400.
    super(description, code === 'invalid_client' ? HttpStatus.UNAUTHORIZED : HttpStatus.BAD_REQUEST);
  }

  get body(): OAuthErrorBody {
    return { error: this.code, error_description: this.description };
  }
}

/**
 * Answers OAuth refusals in the RFC 6749 shape, and every response of the OAuth endpoints (errors
 * included) with Cache-Control: no-store. Anything else is handled as everywhere else.
 */
@Catch()
export class OAuthErrorFilter implements ExceptionFilter {
  private readonly fallback = new AllExceptionsFilter();

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (!res.headersSent) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Pragma', 'no-cache');
    }
    if (!(exception instanceof OAuthError)) {
      this.fallback.catch(exception, host);
      return;
    }
    if (res.headersSent) return;
    if (exception.code === 'invalid_client') res.setHeader('WWW-Authenticate', BASIC_CHALLENGE);
    res.status(exception.getStatus()).json(exception.body);
  }
}
