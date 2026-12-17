import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bull';
import { ConfigModule } from '@nestjs/config';
import { NotificationsService } from './notifications.service';
import { SmsProcessor } from './processors/sms.processor';
import { EmailProcessor } from './processors/email.processor';
import { SmsProvider } from './providers/sms.provider';
import { EmailProvider } from './providers/email.provider';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../../database/entities/user.entity';
import { EncryptionService } from '../../utils/encryption.util';
import { NotificationsController } from './notifications.controller';
import { WhatsAppWebhookController } from './whatsapp-webhook.controller';
import { DeviceToken } from '../../database/entities/device-token.entity';
import { Notification } from '../../database/entities/notification.entity';
import { NotificationSendLog } from '../../database/entities/notification-send-log.entity';
import { WhatsAppMessage } from '../../database/entities/whatsapp-message.entity';
import { PushProvider } from './providers/push.provider';
import { PushProcessor } from './processors/push.processor';
import { WhatsAppProvider } from './providers/whatsapp.provider';
import { WhatsAppProcessor } from './processors/whatsapp.processor';
import { RedisService } from '../../utils/redis.service';

@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forFeature([
      User,
      DeviceToken,
      Notification,
      NotificationSendLog,
      WhatsAppMessage,
    ]),
    BullModule.registerQueue(
      { name: 'notifications_sms' },
      { name: 'notifications_email' },
      { name: 'notifications_push' },
      // Template campaigns can be thousands of jobs; stay well under Meta's 80 msg/s.
      { name: 'notifications_whatsapp', limiter: { max: 20, duration: 1000 } },
    ),
  ],
  controllers: [NotificationsController, WhatsAppWebhookController],
  providers: [
    NotificationsService,
    SmsProcessor,
    EmailProcessor,
    PushProcessor,
    WhatsAppProcessor,
    SmsProvider,
    EmailProvider,
    PushProvider,
    WhatsAppProvider,
    EncryptionService,
    RedisService,
  ],
  exports: [NotificationsService, PushProvider],
})
export class NotificationsModule {}
