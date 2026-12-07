import { INestApplication, Logger } from '@nestjs/common';
import { markShuttingDown } from './shutdown-state';

export interface GracefulShutdownOptions {
  /** Time to keep serving while /health/ready already fails, so the ALB can drain this node. */
  drainMs: number;
  /** Hard stop if the app has not closed by then (guideline: exit within ~25 s). */
  forceExitMs: number;
}

export function readShutdownOptions(env: NodeJS.ProcessEnv = process.env): GracefulShutdownOptions {
  const num = (v: string | undefined, fallback: number) => {
    const n = Number(v);
    return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    drainMs: num(env.SHUTDOWN_DRAIN_MS, 0),
    forceExitMs: num(env.SHUTDOWN_FORCE_EXIT_MS, 25000),
  };
}

/**
 * On SIGTERM/SIGINT: fail /health/ready, wait drainMs, finish in-flight requests and close modules
 * (Prisma disconnects in onModuleDestroy), then exit. A timer forces exit if closing hangs.
 */
export function registerGracefulShutdown(
  app: INestApplication,
  options: GracefulShutdownOptions,
  logger = new Logger('Shutdown'),
): void {
  let started = false;
  const shutdown = async (signal: string) => {
    if (started) return;
    started = true;
    markShuttingDown();
    logger.log(`${signal} received: readiness now failing, draining for ${options.drainMs} ms`);

    const force = setTimeout(() => {
      logger.error(`Forced exit after ${options.forceExitMs} ms`);
      process.exit(1);
    }, options.forceExitMs);
    force.unref();

    try {
      if (options.drainMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, options.drainMs));
      }
      await app.close();
      logger.log('Closed cleanly');
      process.exit(0);
    } catch (err) {
      logger.error('Error while closing', (err as Error)?.stack);
      process.exit(1);
    }
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}
