import { ClientType } from '@prisma/client';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { SCOPES } from '../../access-token/scopes';
import { trimString } from '../../common/transforms';

export const APPLICATION_NAME_MAX_LENGTH = 100;
export const MAX_ALLOWED_ORIGINS = 20;
export const MAX_REDIRECT_URIS = 20;
/** Longer than any real origin; the service checks the format. */
const ORIGIN_MAX_LENGTH = 200;
/** Longer than any sensible redirect URI; the service checks the format. */
const REDIRECT_URI_MAX_LENGTH = 500;
const CLIENT_TYPES: readonly ClientType[] = Object.values(ClientType);

export class RegisterApplicationDto {
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(APPLICATION_NAME_MAX_LENGTH)
  name!: string;

  /** Browser origins such as https://app.example.com. Each is checked and normalized by the service. */
  @IsArray()
  @ArrayMaxSize(MAX_ALLOWED_ORIGINS)
  @IsString({ each: true })
  @MaxLength(ORIGIN_MAX_LENGTH, { each: true })
  allowedOrigins!: string[];

  /** confidential (the default) is issued a secret; public is not. */
  @IsOptional()
  @IsIn(CLIENT_TYPES)
  clientType?: ClientType;

  /** The Scopes the Application may request in a token. None by default. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SCOPES.length)
  @IsIn(SCOPES, { each: true })
  allowedScopes?: string[];

  /** Where the Authorization Code flow may send codes, matched exactly. None by default. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_REDIRECT_URIS)
  @IsString({ each: true })
  @MaxLength(REDIRECT_URI_MAX_LENGTH, { each: true })
  redirectUris?: string[];
}

/** A Platform Admin's change to how an Application may get tokens. Omitted fields stay as they are. */
export class UpdateApplicationDto {
  @IsOptional()
  @IsIn(CLIENT_TYPES)
  clientType?: ClientType;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SCOPES.length)
  @IsIn(SCOPES, { each: true })
  allowedScopes?: string[];

  /** Replaces the whole list. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_REDIRECT_URIS)
  @IsString({ each: true })
  @MaxLength(REDIRECT_URI_MAX_LENGTH, { each: true })
  redirectUris?: string[];
}
