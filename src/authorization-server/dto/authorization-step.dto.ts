import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

/** Longer than any authorization request the validator accepts (state and nonce are 500 each). */
const REQUEST_MAX_LENGTH = 4000;

/** One step of the hosted OAuth pages: the original authorization request plus the User's choices so far. */
export class AuthorizationStepDto {
  /** The query string the authorize endpoint forwarded to the hosted page, without the leading "?". */
  @IsString()
  @MaxLength(REQUEST_MAX_LENGTH)
  request!: string;

  /** The Tenant the User picked; omitted until they have. */
  @IsOptional()
  @IsUUID()
  tenantId?: string;
}
