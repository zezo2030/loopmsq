import { Module } from '@nestjs/common';
import { AdminConfigModule } from '../admin-config/admin-config.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ExpiryRemindersService } from './expiry-reminders.service';

@Module({
  imports: [AdminConfigModule, NotificationsModule],
  providers: [ExpiryRemindersService],
})
export class ExpiryRemindersModule {}
