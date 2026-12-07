import { parseTrustProxy } from './trust-proxy';
import { isShuttingDown, markShuttingDown, resetShutdownState } from './shutdown-state';
import { readShutdownOptions } from './graceful-shutdown';
import { withPoolLimit } from '../prisma/database-url';

describe('parseTrustProxy', () => {
  it('leaves the setting alone when unset or blank', () => {
    expect(parseTrustProxy(undefined)).toBeUndefined();
    expect(parseTrustProxy('  ')).toBeUndefined();
  });
  it('parses booleans, hop counts and strings', () => {
    expect(parseTrustProxy('true')).toBe(true);
    expect(parseTrustProxy('FALSE')).toBe(false);
    expect(parseTrustProxy('2')).toBe(2);
    expect(parseTrustProxy('172.28.80.0/20, loopback')).toBe('172.28.80.0/20, loopback');
  });
});

describe('shutdown state', () => {
  afterEach(() => resetShutdownState());
  it('flips once marked', () => {
    expect(isShuttingDown()).toBe(false);
    markShuttingDown();
    expect(isShuttingDown()).toBe(true);
  });
});

describe('readShutdownOptions', () => {
  it('defaults to no drain and a 25 s force exit', () => {
    expect(readShutdownOptions({})).toEqual({ drainMs: 0, forceExitMs: 25000 });
  });
  it('reads env and ignores invalid values', () => {
    expect(readShutdownOptions({ SHUTDOWN_DRAIN_MS: '5000', SHUTDOWN_FORCE_EXIT_MS: 'abc' })).toEqual({
      drainMs: 5000,
      forceExitMs: 25000,
    });
  });
});

describe('withPoolLimit', () => {
  const base = 'postgresql://u:p@host:5432/db?schema=public';
  it('is a no-op when PG_POOL_MAX is unset or invalid', () => {
    expect(withPoolLimit(base, undefined)).toBe(base);
    expect(withPoolLimit(base, '0')).toBe(base);
    expect(withPoolLimit(base, 'x')).toBe(base);
  });
  it('appends connection_limit', () => {
    expect(withPoolLimit(base, '10')).toBe(`${base}&connection_limit=10`);
    expect(withPoolLimit('postgresql://u:p@host/db', '10')).toBe('postgresql://u:p@host/db?connection_limit=10');
  });
  it('keeps an explicit connection_limit', () => {
    const url = `${base}&connection_limit=3`;
    expect(withPoolLimit(url, '10')).toBe(url);
  });
  it('passes undefined through', () => {
    expect(withPoolLimit(undefined, '10')).toBeUndefined();
  });
});
