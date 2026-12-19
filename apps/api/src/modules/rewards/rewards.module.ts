import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  RewardGrant,
  RewardRule,
} from '../../database/entities/reward-rule.entity';
import { EncryptionService } from '../../utils/encryption.util';
import { BookingsModule } from '../bookings/bookings.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { WalletModule } from '../wallet/wallet.module';
import {
  RewardsAdminController,
  RewardsController,
} from './rewards.controller';
import { RewardsService } from './rewards.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([RewardRule, RewardGrant]),
    BookingsModule,
    WalletModule,
    forwardRef(() => NotificationsModule),
  ],
  controllers: [RewardsAdminController, RewardsController],
  providers: [RewardsService, EncryptionService],
  exports: [RewardsService],
})
export class RewardsModule {}
