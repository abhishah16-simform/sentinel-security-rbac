import { ConsoleLogger } from '@nestjs/common';
import { currentRequestId } from './request-context';

/** Nest's console logger, with the request ID after the context on lines logged inside a request. */
export class RequestLogger extends ConsoleLogger {
  protected override formatContext(context: string): string {
    const formatted = super.formatContext(context);
    const requestId = currentRequestId();
    return requestId === undefined ? formatted : `${formatted}[request ${requestId}] `;
  }
}
