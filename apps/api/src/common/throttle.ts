import { Throttle } from '@nestjs/throttler';

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? n : fallback;
};

/** Global default window/limit per client IP (and per node), from THROTTLE_TTL (ms) / THROTTLE_LIMIT. */
export const defaultThrottle = () => ({
  ttl: num(process.env.THROTTLE_TTL, 60_000),
  limit: num(process.env.THROTTLE_LIMIT, 600),
});

/**
 * Stricter limit for credential and email-sending endpoints (login, register, password reset ...),
 * from AUTH_THROTTLE_TTL (ms) / AUTH_THROTTLE_LIMIT. Read per request so env changes need no rebuild.
 */
export const StrictThrottle = () =>
  Throttle({
    default: {
      ttl: () => num(process.env.AUTH_THROTTLE_TTL, 60_000),
      limit: () => num(process.env.AUTH_THROTTLE_LIMIT, 10),
    },
  });
