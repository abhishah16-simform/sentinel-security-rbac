import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { calculateJwkThumbprint, createLocalJWKSet, exportJWK, type JWK, type JWTVerifyGetKey } from 'jose';
import type { Env } from '../config/env';

export const ACCESS_TOKEN_ALGORITHM = 'RS256';
const MIN_RSA_MODULUS_BITS = 2048;

export interface JsonWebKeySet {
  readonly keys: readonly JWK[];
}

function readPem(path: string, hint: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error: unknown) {
    throw new Error(`Could not read the key at ${path}. ${hint}`, { cause: error });
  }
}

function requireStrongRsa(key: KeyObject, path: string): KeyObject {
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
  if (key.asymmetricKeyType !== 'rsa' || bits < MIN_RSA_MODULUS_BITS) {
    throw new Error(`The key at ${path} must be an RSA key of at least ${MIN_RSA_MODULUS_BITS} bits`);
  }
  return key;
}

function loadRsaPrivateKey(path: string): KeyObject {
  return requireStrongRsa(createPrivateKey(readPem(path, 'Run "npm run keys:generate" or set JWT_PRIVATE_KEY_FILE.')), path);
}

/** A published key's public half, read from a public or a private PEM. */
function loadRsaPublicKey(path: string): KeyObject {
  return requireStrongRsa(createPublicKey(readPem(path, 'Check the paths in JWT_PUBLISHED_KEY_FILES.')), path);
}

async function toPublishedJwk(key: KeyObject): Promise<JWK> {
  const jwk = await exportJWK(key);
  const kid = await calculateJwkThumbprint(jwk);
  return { ...jwk, kid, alg: ACCESS_TOKEN_ALGORITHM, use: 'sig' };
}

interface PublishedKeys {
  readonly signingKeyId: string;
  readonly jwks: JsonWebKeySet;
  readonly resolver: JWTVerifyGetKey;
}

/**
 * The RSA key that signs every token Sentinel issues, plus any other keys it publishes, loaded from
 * configuration at startup. Each key ID is the RFC 7638 thumbprint of the public key, so a new key
 * always gets a new ID. Every published key is in the JWKS and verifies tokens, so a key can be
 * published before it starts signing and kept after it stops (README "Rotating the signing key").
 */
@Injectable()
export class SigningKey {
  readonly privateKey: KeyObject;
  private readonly publicKeys: readonly KeyObject[];
  private published: Promise<PublishedKeys> | undefined;

  constructor(config: ConfigService<Env, true>) {
    this.privateKey = loadRsaPrivateKey(config.get('JWT_PRIVATE_KEY_FILE', { infer: true }));
    const others = config.get('JWT_PUBLISHED_KEY_FILES', { infer: true }).map(loadRsaPublicKey);
    this.publicKeys = [createPublicKey(this.privateKey), ...others];
  }

  async keyId(): Promise<string> {
    return (await this.publishedKeys()).signingKeyId;
  }

  /** The signing key first, then the other published keys, each once. */
  async jwks(): Promise<JsonWebKeySet> {
    return (await this.publishedKeys()).jwks;
  }

  /** Picks the published key a token names in its kid header; tokens without a known kid fail. */
  async verificationKeys(): Promise<JWTVerifyGetKey> {
    return (await this.publishedKeys()).resolver;
  }

  private publishedKeys(): Promise<PublishedKeys> {
    this.published ??= (async (): Promise<PublishedKeys> => {
      const jwks = await Promise.all(this.publicKeys.map(toPublishedJwk));
      // The same key listed twice (say, the signing key also in JWT_PUBLISHED_KEY_FILES) is published once.
      const unique = jwks.filter((jwk, index) => jwks.findIndex((other) => other.kid === jwk.kid) === index);
      const keys = { keys: unique };
      return { signingKeyId: unique[0]?.kid ?? '', jwks: keys, resolver: createLocalJWKSet({ keys: unique }) };
    })();
    return this.published;
  }
}
