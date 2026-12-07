import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { Controller, Get, INestApplication, Post } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { StrictThrottle, defaultThrottle } from './throttle';

@Controller()
class DemoController {
  @Get('open')
  open() {
    return { ok: true };
  }

  @StrictThrottle()
  @Post('login')
  login() {
    return { ok: true };
  }
}

async function build(env: Record<string, string>, skip = false): Promise<INestApplication> {
  Object.assign(process.env, env);
  const mod = await Test.createTestingModule({
    imports: [ThrottlerModule.forRoot({ throttlers: [defaultThrottle()], skipIf: () => skip })],
    controllers: [DemoController],
    providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
  }).compile();
  const app = mod.createNestApplication();
  await app.listen(0);
  return app;
}

const call = async (app: INestApplication, method: 'GET' | 'POST', path: string) => {
  const url = await app.getUrl();
  return (await fetch(url.replace('[::1]', 'localhost') + path, { method })).status;
};

describe('rate limiting', () => {
  const saved = { ...process.env };
  afterEach(() => {
    for (const k of ['THROTTLE_LIMIT', 'THROTTLE_TTL', 'AUTH_THROTTLE_LIMIT', 'AUTH_THROTTLE_TTL']) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('returns 429 after the strict auth limit and keeps the global limit for other routes', async () => {
    const app = await build({ AUTH_THROTTLE_LIMIT: '3', THROTTLE_LIMIT: '50' });
    for (let i = 0; i < 3; i++) expect(await call(app, 'POST', '/login')).toBe(201);
    expect(await call(app, 'POST', '/login')).toBe(429);
    expect(await call(app, 'GET', '/open')).toBe(200);
    await app.close();
  });

  it('applies the global limit', async () => {
    const app = await build({ THROTTLE_LIMIT: '2', AUTH_THROTTLE_LIMIT: '10' });
    expect(await call(app, 'GET', '/open')).toBe(200);
    expect(await call(app, 'GET', '/open')).toBe(200);
    expect(await call(app, 'GET', '/open')).toBe(429);
    await app.close();
  });

  it('does nothing when skipIf (RATE_LIMIT_ENABLED=false) is true', async () => {
    const app = await build({ AUTH_THROTTLE_LIMIT: '1', THROTTLE_LIMIT: '1' }, true);
    for (let i = 0; i < 5; i++) expect(await call(app, 'POST', '/login')).toBe(201);
    await app.close();
  });
});
