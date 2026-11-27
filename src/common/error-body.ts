import type { Response } from 'express';
import { currentRequestId } from './request-context';

/** Every error response body. message is an array only for request validation failures. */
export interface ErrorBody {
  readonly statusCode: number;
  readonly message: string | readonly string[];
  readonly requestId: string | null;
}

/** Answers with { statusCode, message, requestId } unless a response has already started. */
export function sendErrorBody(res: Response, statusCode: number, message: string | readonly string[]): void {
  if (res.headersSent) return;
  const body: ErrorBody = { statusCode, message, requestId: currentRequestId() ?? null };
  res.status(statusCode).json(body);
}
