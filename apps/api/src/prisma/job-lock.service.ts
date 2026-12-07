import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from './prisma.service';

export type ExclusiveResult<T> = { acquired: true; result: T } | { acquired: false };

/**
 * Run a job on one node at a time using a Postgres transaction-level advisory lock.
 * The lock lives in a transaction that stays open while the job runs, so it is released
 * automatically on commit, on error, or if this node dies (its connection drops).
 * Set JOB_LOCK_ENABLED=false to bypass (single-node behaviour).
 */
@Injectable()
export class JobLockService {
  private readonly logger = new Logger(JobLockService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async runExclusive<T>(
    name: string,
    job: () => Promise<T>,
    maxDurationMs = 60 * 60 * 1000,
  ): Promise<ExclusiveResult<T>> {
    if (this.config.get<string>('JOB_LOCK_ENABLED') === 'false') {
      return { acquired: true, result: await job() };
    }

    const key = `slms:${name}`;
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<Array<{ locked: boolean }>>`
          SELECT pg_try_advisory_xact_lock(hashtext(${key})) AS locked`;
        if (!rows[0]?.locked) {
          this.logger.log(`Job "${name}" is running on another node, skipping`);
          return { acquired: false } as ExclusiveResult<T>;
        }
        return { acquired: true, result: await job() } as ExclusiveResult<T>;
      },
      { timeout: maxDurationMs, maxWait: 10_000 },
    );
  }
}
