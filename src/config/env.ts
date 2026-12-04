/** Environment the running app needs. Only add a variable here once code reads it. */
export interface Env {
  readonly PORT: number;
  readonly DATABASE_URL: string;
  /** Public base URL of this app: links in emails, and the issuer and audience of access tokens. */
  readonly APP_URL: string;
  /** Path to the PEM-encoded RSA private key that signs access tokens. */
  readonly JWT_PRIVATE_KEY_FILE: string;
  /** Paths to other PEM keys (public or private) published in the JWKS and accepted on tokens, for key rotation. */
  readonly JWT_PUBLISHED_KEY_FILES: readonly string[];
  readonly SMTP_HOST: string;
  readonly SMTP_PORT: number;
  readonly SMTP_USER: string | undefined;
  readonly SMTP_PASSWORD: string | undefined;
  readonly MAIL_FROM: string;
  /** Origins allowed to call the API from a browser (CORS), with credentials. */
  readonly CORS_ALLOWED_ORIGINS: readonly string[];
  /** NODE_ENV=production: turns on HSTS and upgrade-insecure-requests. */
  readonly PRODUCTION: boolean;
  /** Express "trust proxy". Set it behind the TLS proxy so req.ip and req.secure describe the client. */
  readonly TRUST_PROXY: TrustProxy;
  /** Requests allowed per fixed window, for each kind of caller. */
  readonly RATE_LIMITS: RateLimits;
}

/**
 * auth: unauthenticated auth endpoints, per client IP. application: Access Checks and Registered
 * Resource calls, per Application. console: the authenticated console API, per User.
 */
export type RateLimitCategory = 'auth' | 'application' | 'console';

export interface RateLimitPolicy {
  readonly limit: number;
  readonly windowSeconds: number;
}

export type RateLimits = Readonly<Record<RateLimitCategory, RateLimitPolicy>>;

/** false (no proxy, the default), true, a hop count, or a comma-separated list of proxy addresses or subnets. */
export type TrustProxy = boolean | number | string;

function requireString(config: Record<string, unknown>, key: string): string {
  const value = config[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Missing required environment variable ${key}`);
  }
  return value;
}

function optionalString(config: Record<string, unknown>, key: string): string | undefined {
  const value = config[key];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function stringWithDefault(config: Record<string, unknown>, key: string, fallback: string): string {
  return optionalString(config, key) ?? fallback;
}

function parsePositiveInt(config: Record<string, unknown>, key: string, fallback: number): number {
  const raw = optionalString(config, key);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Environment variable ${key} must be a positive whole number`);
  }
  return value;
}

/** RATE_LIMIT_<CATEGORY>_LIMIT requests per RATE_LIMIT_<CATEGORY>_WINDOW_SECONDS. */
function parseRateLimit(
  config: Record<string, unknown>,
  category: RateLimitCategory,
  fallback: RateLimitPolicy,
): RateLimitPolicy {
  const prefix = `RATE_LIMIT_${category.toUpperCase()}`;
  return {
    limit: parsePositiveInt(config, `${prefix}_LIMIT`, fallback.limit),
    windowSeconds: parsePositiveInt(config, `${prefix}_WINDOW_SECONDS`, fallback.windowSeconds),
  };
}

function parsePort(config: Record<string, unknown>, key: string, fallback: number): number {
  const raw = config[key];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`Environment variable ${key} must be a valid port number`);
  }
  return value;
}

function parseOrigin(key: string, raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Environment variable ${key} contains an invalid URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Environment variable ${key} must contain http(s) URLs: ${raw}`);
  }
  return url.origin;
}

/** A comma-separated list, trimmed, without empty entries. */
function parseList(config: Record<string, unknown>, key: string): readonly string[] {
  const raw = optionalString(config, key);
  if (raw === undefined) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

function parseOriginList(config: Record<string, unknown>, key: string): readonly string[] {
  return parseList(config, key).map((entry) => parseOrigin(key, entry));
}

function parseTrustProxy(config: Record<string, unknown>, key: string): TrustProxy {
  const raw = optionalString(config, key)?.trim();
  if (raw === undefined || raw === 'false') return false;
  if (raw === 'true') return true;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
}

/** Validates process environment at startup; the app refuses to boot on bad config. */
export function validateEnv(config: Record<string, unknown>): Env {
  const port = parsePort(config, 'PORT', 3000);
  return {
    PORT: port,
    DATABASE_URL: requireString(config, 'DATABASE_URL'),
    APP_URL: parseOrigin('APP_URL', stringWithDefault(config, 'APP_URL', `http://localhost:${port}`)),
    JWT_PRIVATE_KEY_FILE: stringWithDefault(config, 'JWT_PRIVATE_KEY_FILE', 'keys/jwt-private.pem'),
    JWT_PUBLISHED_KEY_FILES: parseList(config, 'JWT_PUBLISHED_KEY_FILES'),
    SMTP_HOST: stringWithDefault(config, 'SMTP_HOST', 'localhost'),
    SMTP_PORT: parsePort(config, 'SMTP_PORT', 1025),
    SMTP_USER: optionalString(config, 'SMTP_USER'),
    SMTP_PASSWORD: optionalString(config, 'SMTP_PASSWORD'),
    MAIL_FROM: stringWithDefault(config, 'MAIL_FROM', 'Sentinel <no-reply@sentinel.local>'),
    CORS_ALLOWED_ORIGINS: parseOriginList(config, 'CORS_ALLOWED_ORIGINS'),
    PRODUCTION: optionalString(config, 'NODE_ENV') === 'production',
    TRUST_PROXY: parseTrustProxy(config, 'TRUST_PROXY'),
    RATE_LIMITS: {
      auth: parseRateLimit(config, 'auth', { limit: 20, windowSeconds: 60 }),
      application: parseRateLimit(config, 'application', { limit: 1000, windowSeconds: 60 }),
      console: parseRateLimit(config, 'console', { limit: 300, windowSeconds: 60 }),
    },
  };
}
