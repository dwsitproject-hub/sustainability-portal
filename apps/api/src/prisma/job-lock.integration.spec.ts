import { PrismaClient } from '@prisma/client';
import { JobLockService } from './job-lock.service';

/**
 * Real-Postgres check of the cross-node job lock. Two separate clients stand in for two nodes.
 * Skipped unless TEST_DATABASE_URL points at a throwaway database:
 *   TEST_DATABASE_URL=postgresql://postgres:pw@127.0.0.1:55432/slms_pilot_test pnpm jest job-lock.integration
 */
const url = process.env.TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

d('JobLockService against Postgres (two nodes)', () => {
  let nodeA: PrismaClient;
  let nodeB: PrismaClient;
  const config = { get: () => undefined } as any;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  beforeAll(async () => {
    nodeA = new PrismaClient({ datasources: { db: { url } } });
    nodeB = new PrismaClient({ datasources: { db: { url } } });
    await Promise.all([nodeA.$connect(), nodeB.$connect()]);
  });
  afterAll(async () => {
    await Promise.all([nodeA?.$disconnect(), nodeB?.$disconnect()]);
  });

  it('lets only one node run the job while the other skips', async () => {
    const a = new JobLockService(nodeA as any, config);
    const b = new JobLockService(nodeB as any, config);
    let runs = 0;
    const job = async () => {
      runs++;
      await sleep(800);
      return 'ok';
    };
    const [ra, rb] = await Promise.all([a.runExclusive('it-job', job), b.runExclusive('it-job', job)]);
    expect([ra.acquired, rb.acquired].filter(Boolean)).toHaveLength(1);
    expect(runs).toBe(1);
  });

  it('releases the lock after the job, so the next run acquires it', async () => {
    const a = new JobLockService(nodeA as any, config);
    const b = new JobLockService(nodeB as any, config);
    await expect(a.runExclusive('it-job2', async () => 1)).resolves.toMatchObject({ acquired: true });
    await expect(b.runExclusive('it-job2', async () => 2)).resolves.toMatchObject({ acquired: true });
  });

  it('releases the lock when the job throws', async () => {
    const a = new JobLockService(nodeA as any, config);
    const b = new JobLockService(nodeB as any, config);
    await expect(a.runExclusive('it-job3', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    await expect(b.runExclusive('it-job3', async () => 'after')).resolves.toMatchObject({ acquired: true });
  });

  it('different job names do not block each other', async () => {
    const a = new JobLockService(nodeA as any, config);
    const b = new JobLockService(nodeB as any, config);
    const [x, y] = await Promise.all([
      a.runExclusive('it-x', async () => { await sleep(400); return 1; }),
      b.runExclusive('it-y', async () => { await sleep(400); return 2; }),
    ]);
    expect(x.acquired && y.acquired).toBe(true);
  });
});
