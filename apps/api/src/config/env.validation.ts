import { plainToInstance } from 'class-transformer';
import { IsEnum, IsNumber, IsOptional, IsString, validateSync } from 'class-validator';

enum Environment {
  Development = 'development',
  Production = 'production',
  Test = 'test',
}

class EnvironmentVariables {
  @IsEnum(Environment)
  @IsOptional()
  NODE_ENV: Environment = Environment.Development;

  @IsNumber()
  @IsOptional()
  PORT: number = 3001;

  @IsString()
  DATABASE_URL: string;

  @IsString()
  JWT_SECRET: string;

  @IsString()
  @IsOptional()
  JWT_EXPIRES_IN: string = '8h';

  @IsString()
  JWT_REFRESH_SECRET: string;

  @IsString()
  @IsOptional()
  JWT_REFRESH_EXPIRES_IN: string = '7d';

  @IsString()
  @IsOptional()
  CORS_ORIGINS: string = 'http://localhost:3000,http://localhost:3002,http://localhost:3003';

  @IsString()
  @IsOptional()
  API_PREFIX: string = 'api/v1';

  @IsString()
  @IsOptional()
  SWAGGER_ENABLED: string = 'true';

  // Email / App URLs (used for verification links and notifications)
  @IsString()
  @IsOptional()
  APP_BASE_URL?: string;

  @IsString()
  @IsOptional()
  SMTP_HOST?: string;

  @IsNumber()
  @IsOptional()
  SMTP_PORT?: number;

  @IsString()
  @IsOptional()
  SMTP_USER?: string;

  @IsString()
  @IsOptional()
  SMTP_PASS?: string;

  @IsString()
  @IsOptional()
  SMTP_SECURE?: string;

  @IsString()
  @IsOptional()
  MAIL_FROM_NAME?: string;

  @IsString()
  @IsOptional()
  MAIL_FROM_ADDRESS?: string;

  // Admin JWT
  @IsString()
  JWT_ADMIN_SECRET: string;

  // Document storage (filesystem mount)
  @IsString()
  @IsOptional()
  STORAGE_ROOT_PATH: string = '/app/storage';

  // DWS Hub OIDC (optional; routes 404 until these are set)
  @IsString()
  @IsOptional()
  OIDC_DISCOVERY_URL?: string;

  @IsString()
  @IsOptional()
  OIDC_CLIENT_ID?: string;

  @IsString()
  @IsOptional()
  OIDC_REDIRECT_URI?: string;

  @IsString()
  @IsOptional()
  OIDC_SCOPES?: string;

  @IsString()
  @IsOptional()
  FRONTEND_URL?: string;

  @IsString()
  @IsOptional()
  SESSION_COOKIE_SAMESITE?: string;

  @IsString()
  @IsOptional()
  SESSION_COOKIE_SECURE?: string;

  // HA / multi-node (all optional; unset keeps single-node behaviour)
  @IsString()
  @IsOptional()
  TRUST_PROXY?: string; // hops (e.g. 2), true/false, or CSV of IPs/CIDRs

  @IsString()
  @IsOptional()
  PG_POOL_MAX?: string; // Prisma connection_limit per container

  @IsString()
  @IsOptional()
  READINESS_REQUIRE_STORAGE?: string; // "true": /health/ready fails when the document store is missing

  @IsString()
  @IsOptional()
  STORAGE_MOUNT_MARKER?: string; // file under STORAGE_ROOT_PATH that proves the share is mounted

  @IsString()
  @IsOptional()
  JOB_LOCK_ENABLED?: string; // "false" bypasses the cross-node job lock

  @IsString()
  @IsOptional()
  SHUTDOWN_DRAIN_MS?: string;

  @IsString()
  @IsOptional()
  SHUTDOWN_FORCE_EXIT_MS?: string;

  // Throttling (rate limiting)
  @IsNumber()
  @IsOptional()
  THROTTLE_TTL?: number;

  @IsNumber()
  @IsOptional()
  THROTTLE_LIMIT?: number;

  @IsString()
  @IsOptional()
  RATE_LIMIT_ENABLED?: string; // "false" switches rate limiting off

  @IsNumber()
  @IsOptional()
  AUTH_THROTTLE_TTL?: number; // ms, login/register/password-reset window

  @IsNumber()
  @IsOptional()
  AUTH_THROTTLE_LIMIT?: number; // requests per window per IP
}

export function validate(config: Record<string, unknown>) {
  const validatedConfig = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });

  const errors = validateSync(validatedConfig, {
    skipMissingProperties: false,
  });

  if (errors.length > 0) {
    const messages = errors.map((e) => {
      const prop = e.property;
      const constraints = e.constraints ? Object.values(e.constraints).join(', ') : 'invalid';
      return `${prop}: ${constraints}`;
    });
    throw new Error(
      `Environment validation failed:\n${messages.join('\n')}\n\n` +
        'Check apps/api/.env (or .env.local). Required: DATABASE_URL, JWT_SECRET, JWT_REFRESH_SECRET, JWT_ADMIN_SECRET.',
    );
  }

  return validatedConfig;
}
