/**
 * Add Prisma's connection_limit to DATABASE_URL from PG_POOL_MAX (per container).
 * Two backend nodes double the connections, so the pool size must come from env.
 * An explicit connection_limit already in the URL wins; unset/invalid PG_POOL_MAX leaves the URL alone.
 */
export function withPoolLimit(url: string | undefined, poolMax: string | undefined): string | undefined {
  if (!url) return url;
  const n = Number(poolMax);
  if (!poolMax || !Number.isInteger(n) || n < 1) return url;
  if (/[?&]connection_limit=/.test(url)) return url;
  return `${url}${url.includes('?') ? '&' : '?'}connection_limit=${n}`;
}
