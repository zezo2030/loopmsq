import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ServeStaticModule } from '@nestjs/serve-static';
import { I18nModule, AcceptLanguageResolver, QueryResolver } from 'nestjs-i18n';
import { join } from 'path';
import * as fs from 'fs';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import { BullModule } from '@nestjs/bull';
import { ScheduleModule } from '@nestjs/schedule';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { getDatabaseConfig } from './config/database.config';
import { getRedisConfig } from './config/redis.config';
import { EncryptionService } from './utils/encryption.util';
import { RedisService } from './utils/redis.service';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { ContentModule } from './modules/content/content.module';
import { BookingsModule } from './modules/bookings/bookings.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { TicketsModule } from './modules/tickets/tickets.module';
import { TripsModule } from './modules/trips/trips.module';
import { EventsModule } from './modules/events/events.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { LoyaltyModule } from './modules/loyalty/loyalty.module';
import { WalletModule } from './modules/wallet/wallet.module';
import { SupportModule } from './modules/support/support.module';
import { FavoritesModule } from './modules/favorites/favorites.module';
import { HomeModule } from './modules/home/home.module';
import { HomeAdminModule } from './modules/home-admin/home-admin.module';
import { ReviewsModule } from './modules/reviews/reviews.module';
import { ReportsModule } from './modules/reports/reports.module';
import { CouponsModule } from './modules/coupons/coupons.module';
import { PackagesModule } from './modules/packages/packages.module';
import { ReferralsModule } from './modules/referrals/referrals.module';
import { SearchModule } from './modules/search/search.module';
import { AdminConfigModule } from './modules/admin-config/admin-config.module';
import { ExpiryRemindersModule } from './modules/expiry-reminders/expiry-reminders.module';
import { RealtimeModule } from './realtime/realtime.module';
import { OfferProductsModule } from './modules/offer-products/offer-products.module';
import { OfferBookingsModule } from './modules/offer-bookings/offer-bookings.module';
import { SubscriptionPlansModule } from './modules/subscription-plans/subscription-plans.module';
import { SubscriptionPurchasesModule } from './modules/subscription-purchases/subscription-purchases.module';
import { GiftOrdersModule } from './modules/gift-orders/gift-orders.module';
import { AdminNotificationsModule } from './modules/admin-notifications/admin-notifications.module';
import { InvoicingModule } from './modules/invoicing/invoicing.module';
import { TicketBatchesModule } from './modules/ticket-batches/ticket-batches.module';
import { RewardsModule } from './modules/rewards/rewards.module';
import { AppVersionMiddleware } from './common/middleware/app-version.middleware';

// Resolve uploads root dynamically to support local and Docker paths, with env override
const defaultUploadsCandidates = [
  join(__dirname, '..', '..', '..', 'uploads'),
  join(__dirname, '..', 'uploads'),
];
function resolveUploadsRootFromEnvOrDefault(config?: ConfigService): string {
  const envPath = config?.get<string>('UPLOAD_DEST');
  const candidates = envPath
    ? [envPath, ...defaultUploadsCandidates]
    : defaultUploadsCandidates;
  const found =
    candidates.find((p) => {
      try {
        return fs.existsSync(p);
      } catch {
        return false;
      }
    }) || candidates[0];
  try {
    fs.mkdirSync(found, { recursive: true });
  } catch {}
  return found;
}

@Module({
  imports: [
    // Static files (serve uploads directory at /uploads)
    ServeStaticModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const rootPath = resolveUploadsRootFromEnvOrDefault(config);
        const indexEnabled =
          (config.get<string>('STATIC_INDEX') || '').toLowerCase() === 'true';
        // ServeStaticModule in current version expects an array of options
        return [
          {
            rootPath,
            serveRoot: '/uploads',
            serveStaticOptions: {
              index: indexEnabled,
            },
          },
        ] as any;
      },
    }),
    // i18n
    I18nModule.forRoot({
      fallbackLanguage: 'en',
      loaderOptions: {
        path: join(__dirname, 'i18n'),
        watch: false,
      } as any,
      resolvers: [
        { use: QueryResolver, options: ['lang'] },
        AcceptLanguageResolver,
      ],
    }),

    // Configuration
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
    }),

    // Database
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: getDatabaseConfig,
      inject: [ConfigService],
    }),

    // Redis & Bull Queue
    BullModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        redis: getRedisConfig(configService),
      }),
      inject: [ConfigService],
    }),

    // Rate Limiting
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => [
        {
          ttl: (configService.get<number>('THROTTLE_TTL') || 60) * 1000,
          limit: configService.get<number>('THROTTLE_LIMIT') || 100,
        },
      ],
      inject: [ConfigService],
    }),

    // Task Scheduling
    ScheduleModule.forRoot(),

    // Feature Modules
    AuthModule,
    UsersModule,
    ContentModule,
    BookingsModule,
    PaymentsModule,
    TicketsModule,
    TripsModule,
    EventsModule,
    NotificationsModule,
    LoyaltyModule,
    WalletModule,
    SupportModule,
    FavoritesModule,
    HomeModule,
    HomeAdminModule,
    ReviewsModule,
    ReportsModule,
    CouponsModule,
    PackagesModule,
    ReferralsModule,
    SearchModule,
    AdminConfigModule,
    ExpiryRemindersModule,
    InvoicingModule,
    TicketBatchesModule,
    RewardsModule,
    RealtimeModule,
    OfferProductsModule,
    OfferBookingsModule,
    SubscriptionPlansModule,
    SubscriptionPurchasesModule,
    GiftOrdersModule,
    AdminNotificationsModule,
  ],
  controllers: [AppController],
  providers: [AppService, EncryptionService, RedisService],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Server-side app-version gate. Reads its own config switch (serverEnforced)
    // at runtime, so it is safe to apply globally — it no-ops while disabled.
    consumer.apply(AppVersionMiddleware).forRoutes('*');
  }
}
