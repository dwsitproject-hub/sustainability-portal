import { ExpiryNotificationTask } from './expiry-notification.task';
import { JobLockService } from '../../prisma/job-lock.service';

const stats = { processed: 3, created: 2, emails: 2, errors: 0 };

function build(locks: { acquired: boolean }) {
  const engine = { processExpiryNotifications: jest.fn().mockResolvedValue(stats) };
  const config = { get: jest.fn((_k: string, d?: string) => d) };
  const prisma = { auditLog: { create: jest.fn().mockResolvedValue({}) } };
  const jobLock = {
    runExclusive: jest.fn(async (_name: string, job: () => Promise<unknown>) =>
      locks.acquired ? { acquired: true, result: await job() } : { acquired: false },
    ),
  };
  const task = new ExpiryNotificationTask(engine as any, config as any, prisma as any, jobLock as any);
  return { task, engine, prisma, jobLock };
}

describe('ExpiryNotificationTask with the cross-node lock', () => {
  it('runs the job and audits it when the lock is acquired', async () => {
    const { task, engine, prisma, jobLock } = build({ acquired: true });
    await task.handleExpiryNotifications();
    expect(jobLock.runExclusive).toHaveBeenCalledWith('expiry-notification-check', expect.any(Function));
    expect(engine.processExpiryNotifications).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('skips silently (no emails, no audit row) when another node holds the lock', async () => {
    const { task, engine, prisma } = build({ acquired: false });
    await task.handleExpiryNotifications();
    expect(engine.processExpiryNotifications).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(task.getStatus().isRunning).toBe(false);
  });

  it('manual trigger reports the other node when the lock is held', async () => {
    const { task } = build({ acquired: false });
    await expect(task.runManually()).resolves.toEqual({
      success: false,
      message: 'Job already running on another node',
    });
  });
});

describe('JobLockService', () => {
  function service(locked: boolean, enabled = true) {
    const tx = { $queryRaw: jest.fn().mockResolvedValue([{ locked }]) };
    const prisma = { $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
    const config = { get: jest.fn(() => (enabled ? undefined : 'false')) };
    return { svc: new JobLockService(prisma as any, config as any), tx, prisma };
  }

  it('runs the job when the advisory lock is free', async () => {
    const { svc } = service(true);
    const job = jest.fn().mockResolvedValue('done');
    await expect(svc.runExclusive('x', job)).resolves.toEqual({ acquired: true, result: 'done' });
    expect(job).toHaveBeenCalledTimes(1);
  });

  it('does not run the job when another session holds the lock', async () => {
    const { svc } = service(false);
    const job = jest.fn();
    await expect(svc.runExclusive('x', job)).resolves.toEqual({ acquired: false });
    expect(job).not.toHaveBeenCalled();
  });

  it('bypasses the DB entirely when JOB_LOCK_ENABLED=false', async () => {
    const { svc, prisma } = service(false, false);
    const job = jest.fn().mockResolvedValue(1);
    await expect(svc.runExclusive('x', job)).resolves.toEqual({ acquired: true, result: 1 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
