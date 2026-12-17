import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Coupon } from '../../database/entities/coupon.entity';
import { CouponRedemption } from '../../database/entities/coupon-redemption.entity';
import { CouponsService } from './coupons.service';
import { EncryptionService } from '../../utils/encryption.util';
import { CouponsController } from './coupons.controller';
import { AdminNotificationsModule } from '../admin-notifications/admin-notifications.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CampaignsService } from './campaigns.service';
import { CampaignsController } from './campaigns.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([Coupon, CouponRedemption]),
    AdminNotificationsModule,
    NotificationsModule,
  ],
  controllers: [CouponsController, CampaignsController],
  providers: [CouponsService, CampaignsService, EncryptionService],
  exports: [CouponsService, CampaignsService],
})
export class CouponsModule {}
