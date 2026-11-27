import type { NextFunction, Request, Response } from 'express';
import type { ErrorBody } from './all-exceptions.filter';
import { currentRequestId } from './request-context';

/** The fields body-parser sets on the errors it raises (malformed JSON, too large, bad charset). */
interface BodyParserError {
  readonly status: number;
  readonly expose: boolean;
  readonly type: string;
  readonly message: string;
}

function isBodyParserError(error: unknown): error is BodyParserError {
  return (
    error instanceof Error &&
    'status' in error &&
    typeof error.status === 'number' &&
    'expose' in error &&
    typeof error.expose === 'boolean' &&
    'type' in error &&
    typeof error.type === 'string'
  );
}

/**
 * Answers a request whose body couldn't be parsed with a 4xx in the usual error shape. Register it
 * right after the body parsers: the error must not travel further, because @nestjs/serve-static's
 * error middleware turns every error on an API route into a 404.
 */
export function bodyParseErrorHandler(error: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (!isBodyParserError(error) || error.status < 400 || error.status >= 500) {
    next(error);
    return;
  }
  const body: ErrorBody = {
    statusCode: error.status,
    message: error.expose ? error.message : 'Invalid request body',
    requestId: currentRequestId() ?? null,
  };
  res.status(body.statusCode).json(body);
}
