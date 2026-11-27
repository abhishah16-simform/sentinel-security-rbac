import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { sendErrorBody } from './error-body';
import { PrototypeKeyError } from './json-body';

/** The fields body-parser sets on the errors it raises (malformed JSON, too large, bad charset). */
interface BodyParserError {
  readonly status: number;
  readonly expose: boolean;
  readonly type: string;
  readonly message: string;
}

function isBodyParserError(error: unknown): error is Error & BodyParserError {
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

/** What the client is told: never the parser's own wording, which describes its internals. */
function clientMessage(error: BodyParserError): string {
  if (error instanceof PrototypeKeyError) return error.message;
  if (error.type === 'entity.parse.failed') return 'Request body is not valid JSON';
  if (error.type === 'entity.too.large') return 'Request body is too large';
  return 'Request body could not be read';
}

const logger = new Logger('BodyParser');

/**
 * Answers a request whose body couldn't be parsed, in the usual error shape. Register it right
 * after the body parsers: the error must not travel further, because @nestjs/serve-static's error
 * middleware turns every error on an API route into a 404.
 */
export function bodyParseErrorHandler(error: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (!isBodyParserError(error)) {
    next(error);
    return;
  }
  if (error.status >= 500 || !error.expose) {
    logger.error(error.message, error.stack);
    sendErrorBody(res, 500, 'Internal server error');
    return;
  }
  sendErrorBody(res, error.status, clientMessage(error));
}
