import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { Public } from '../auth/decorators/public.decorator';
import { isShuttingDown } from '../../common/shutdown-state';
import { checkStorageReadiness } from './storage-readiness';

@ApiTags('health')
// ALB health checks hit every 2 s from several addresses: never rate limit them.
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {}

  @Get()
  @Public()
  @ApiOperation({ summary: 'Health check' })
  @ApiResponse({ status: 200, description: 'Service is healthy' })
  async check() {
    let dbStatus = 'disconnected';

    try {
      await this.prisma.$queryRaw`SELECT 1`;
      dbStatus = 'connected';
    } catch (error) {
      dbStatus = 'error';
    }

    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
      service: 'slms-api',
      version: '1.0.0',
      database: dbStatus,
    };
  }

  /**
   * Readiness: 503 while shutting down, when the DB is unreachable, or (READINESS_REQUIRE_STORAGE=true)
   * when the document store is missing.
   */
  @Get('ready')
  @Public()
  @ApiOperation({ summary: 'Readiness check' })
  @ApiResponse({ status: 200, description: 'Service is ready' })
  @ApiResponse({ status: 503, description: 'Service is not ready' })
  async ready() {
    if (isShuttingDown()) {
      throw new ServiceUnavailableException('shutting down');
    }

    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException('database unavailable');
    }

    if (this.config.get<string>('READINESS_REQUIRE_STORAGE') === 'true') {
      const storage = await checkStorageReadiness(
        this.config.get<string>('storage.rootPath') ?? '/app/storage',
        this.config.get<string>('STORAGE_MOUNT_MARKER'),
      );
      if (!storage.ok) {
        throw new ServiceUnavailableException(storage.reason ?? 'storage unavailable');
      }
    }

    return { status: 'ready' };
  }

  @Get('live')
  @Public()
  @ApiOperation({ summary: 'Liveness check' })
  @ApiResponse({ status: 200, description: 'Service is alive' })
  live() {
    return { status: 'alive' };
  }
}
