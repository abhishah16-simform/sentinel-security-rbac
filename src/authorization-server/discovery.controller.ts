import { Controller, Get, Header } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AccessTokenService } from '../access-token/access-token.service';
import { JWKS_PATH } from '../access-token/jwks.controller';
import { SCOPES } from '../access-token/scopes';
import { ACCESS_TOKEN_ALGORITHM } from '../access-token/signing-key';

export const DISCOVERY_PATH = '.well-known/openid-configuration';

/** The OpenID Connect Discovery 1.0 provider metadata (section 3) Sentinel publishes. */
export interface ProviderMetadata {
  readonly issuer: string;
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly userinfo_endpoint: string;
  readonly jwks_uri: string;
  readonly scopes_supported: readonly string[];
  readonly response_types_supported: readonly string[];
  readonly response_modes_supported: readonly string[];
  readonly grant_types_supported: readonly string[];
  readonly subject_types_supported: readonly string[];
  readonly id_token_signing_alg_values_supported: readonly string[];
  readonly token_endpoint_auth_methods_supported: readonly string[];
  readonly code_challenge_methods_supported: readonly string[];
  readonly claims_supported: readonly string[];
  readonly request_parameter_supported: boolean;
  readonly request_uri_parameter_supported: boolean;
}

/**
 * The OpenID Connect discovery document, so standard OIDC client libraries find Sentinel's endpoints
 * and keys from the issuer URL alone. Lives outside /v1, next to the JWKS, where Discovery 1.0 section
 * 4 puts it. Its values only change on a deploy, so it is cacheable and exempt from rate limits.
 */
@Controller()
@SkipThrottle()
export class DiscoveryController {
  private readonly metadata: ProviderMetadata;

  constructor(accessTokens: AccessTokenService) {
    const issuer = accessTokens.issuer;
    this.metadata = {
      issuer,
      authorization_endpoint: `${issuer}/v1/oauth/authorize`,
      token_endpoint: `${issuer}/v1/oauth/token`,
      userinfo_endpoint: `${issuer}/v1/oauth/userinfo`,
      jwks_uri: `${issuer}/${JWKS_PATH}`,
      // Every Scope a Platform Admin can allow; the Application Scopes only with client_credentials.
      scopes_supported: SCOPES,
      // Implicit and hybrid flows are refused: ADR 0004.
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token', 'client_credentials'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: [ACCESS_TOKEN_ALGORITHM],
      // Confidential clients use HTTP Basic; public clients send only client_id.
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'none'],
      code_challenge_methods_supported: ['S256'],
      claims_supported: ['sub', 'iss', 'aud', 'exp', 'iat', 'auth_time', 'nonce', 'amr', 'email', 'email_verified', 'name'],
      request_parameter_supported: false,
      request_uri_parameter_supported: false,
    };
  }

  @Get(DISCOVERY_PATH)
  @Header('Cache-Control', 'public, max-age=300')
  configuration(): ProviderMetadata {
    return this.metadata;
  }
}
