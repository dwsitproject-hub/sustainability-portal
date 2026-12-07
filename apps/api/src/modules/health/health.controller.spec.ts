import { mkdtemp, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { ServiceUnavailableException } from '@nestjs/common';
import { HealthController } from './health.controller';
import { checkStorageReadiness } from './storage-readiness';
import { markShuttingDown, resetShutdownState } from '../../common/shutdown-state';

function build(opts: { dbOk?: boolean; env?: Record<string, string> } = {}) {
  const prisma = {
    $queryRaw: jest.fn().mockImplementation(() =>
      opts.dbOk === false ? Promise.reject(new Error('db down')) : Promise.resolve([{ '?column?': 1 }]),
    ),
  };
  const env = opts.env ?? {};
  const config = { get: jest.fn((k: string) => env[k]) };
  return new HealthController(prisma as any, config as any);
}

describe('HealthController.ready', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'slms-health-'));
  });
  afterEach(async () => {
    resetShutdownState();
    await rm(dir, { recursive: true, force: true });
  });

  it('is ready when the DB answers and storage is not required', async () => {
    await expect(build().ready()).resolves.toEqual({ status: 'ready' });
  });

  it('returns 503 when the DB is down', async () => {
    await expect(build({ dbOk: false }).ready()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('returns 503 while shutting down', async () => {
    markShuttingDown();
    await expect(build().ready()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('returns 503 when storage is required and the marker is missing', async () => {
    const ctrl = build({
      env: {
        READINESS_REQUIRE_STORAGE: 'true',
        'storage.rootPath': dir,
        STORAGE_MOUNT_MARKER: '.slms-mounted',
      },
    });
    await expect(ctrl.ready()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('is ready when storage is required and the marker exists', async () => {
    await writeFile(join(dir, '.slms-mounted'), '');
    const ctrl = build({
      env: {
        READINESS_REQUIRE_STORAGE: 'true',
        'storage.rootPath': dir,
        STORAGE_MOUNT_MARKER: '.slms-mounted',
      },
    });
    await expect(ctrl.ready()).resolves.toEqual({ status: 'ready' });
  });

  it('live never touches the DB', () => {
    expect(build({ dbOk: false }).live()).toEqual({ status: 'alive' });
  });
});

describe('checkStorageReadiness', () => {
  it('fails when the root does not exist', async () => {
    const res = await checkStorageReadiness(join(tmpdir(), 'slms-does-not-exist-xyz'));
    expect(res.ok).toBe(false);
  });

  it('rejects a marker that escapes the root', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'slms-health-'));
    try {
      const res = await checkStorageReadiness(dir, '../outside');
      expect(res.ok).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
