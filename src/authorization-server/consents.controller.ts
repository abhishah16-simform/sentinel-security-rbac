import { Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { AccessTokenGuard, CurrentClaims } from '../access-token/access-token.guard';
import type { AccessTokenClaims } from '../access-token/access-token.service';
import { type ConsentSummary, ConsentsService } from './consents.service';

/** The logged-in User's Consents: which Applications may receive which Scopes on their behalf. */
@Controller('me/consents')
@UseGuards(AccessTokenGuard)
export class ConsentsController {
  constructor(private readonly consents: ConsentsService) {}

  @Get()
  list(@CurrentClaims() claims: AccessTokenClaims): Promise<ConsentSummary[]> {
    return this.consents.list(claims.sub);
  }

  /** Withdraw a Consent; the Application's refresh tokens for the User stop working. 404 if there is none. */
  @Delete(':applicationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  withdraw(@CurrentClaims() claims: AccessTokenClaims, @Param('applicationId', ParseUUIDPipe) applicationId: string): Promise<void> {
    return this.consents.withdraw(claims.sub, applicationId);
  }
}
