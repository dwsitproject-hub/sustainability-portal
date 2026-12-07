import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './modules/auth/auth.module';
import { AdminAuthModule } from './modules/admin-auth/admin-auth.module';
import { UsersModule } from './modules/users/users.module';
import { RolesModule } from './modules/roles/roles.module';
import { OrganizationsModule } from './modules/organizations/organizations.module';
import { CategoriesModule } from './modules/categories/categories.module';
import { SubContentsModule } from './modules/sub-contents/sub-contents.module';
import { CertificationsModule } from './modules/certifications/certifications.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { GrievancesModule } from './modules/grievances/grievances.module';
import { LicensesModule } from './modules/licenses/licenses.module';
import { PublicModule } from './modules/public/public.module';
import { TagsModule } from './modules/tags/tags.module';
import { TraceabilityModule } from './modules/traceability/traceability.module';
import { UploadModule } from './modules/upload/upload.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module';
import { AdminUsersModule } from './modules/admin-users/admin-users.module';
import { AdminAdminsModule } from './modules/admin-admins/admin-admins.module';
import { NotificationEngineModule } from './modules/notification-engine/notification-engine.module';
import { HealthModule } from './modules/health/health.module';
import { PlanningActivitiesModule } from './modules/planning-activities/planning-activities.module';
import { OperationalUnitsModule } from './modules/operational-units/operational-units.module';
import configuration from './config/configuration';
import { validate } from './config/env.validation';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AuditLogInterceptor } from './common/interceptors/audit-log.interceptor';
import { AllExceptionsFilter } from './common/filters/http-exception.filter';
import { CsrfGuard } from './common/guards/csrf.guard';
import { defaultThrottle } from './common/throttle';

@Module({
  imports: [
    // Configuration
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validate,
      envFilePath: ['.env.local', '.env'],
    }),

    // Rate limiting per client IP, counted in memory on each node (so with two backends the
    // effective limit is up to twice the configured one). Window/limit: THROTTLE_TTL (ms) and
    // THROTTLE_LIMIT; credential endpoints use @StrictThrottle (AUTH_THROTTLE_*).
    // RATE_LIMIT_ENABLED=false switches it off. The client IP comes from req.ip, so set TRUST_PROXY
    // to the number of proxy hops in front of the API or every user will share one counter.
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        throttlers: [defaultThrottle()],
        skipIf: () => config.get<string>('RATE_LIMIT_ENABLED') === 'false',
      }),
    }),

    // Database
    PrismaModule,

    // Feature modules
    AuthModule,
    AdminAuthModule,
    UsersModule,
    RolesModule,
    OrganizationsModule,
    CategoriesModule,
    SubContentsModule,
    TagsModule,
    DocumentsModule,
    CertificationsModule,
    LicensesModule,
    GrievancesModule,
    TraceabilityModule,
    PublicModule,
    UploadModule,
    NotificationsModule,
    AuditLogsModule,
    AdminUsersModule,
    AdminAdminsModule,
    NotificationEngineModule,
    HealthModule,
    PlanningActivitiesModule,
    OperationalUnitsModule,
  ],
  providers: [
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditLogInterceptor,
    },
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: CsrfGuard,
    },
  ],
})
export class AppModule {}
