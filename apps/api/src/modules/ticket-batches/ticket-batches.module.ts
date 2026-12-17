import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bull';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Branch } from '../../database/entities/branch.entity';
import {
  TicketBatch,
  TicketBatchRecipient,
} from '../../database/entities/ticket-batch.entity';
import { User } from '../../database/entities/user.entity';
import { EncryptionService } from '../../utils/encryption.util';
import { BookingsModule } from '../bookings/bookings.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OfferBookingsModule } from '../offer-bookings/offer-bookings.module';
import {
  PublicTicketController,
  TicketBatchesController,
} from './ticket-batches.controller';
import { TicketBatchesProcessor } from './ticket-batches.processor';
import {
  TICKET_BATCH_QUEUE,
  TicketBatchesService,
} from './ticket-batches.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([TicketBatch, TicketBatchRecipient, Branch, User]),
    BullModule.registerQueue({ name: TICKET_BATCH_QUEUE }),
    BookingsModule,
    NotificationsModule,
    OfferBookingsModule,
  ],
  controllers: [TicketBatchesController, PublicTicketController],
  providers: [TicketBatchesService, TicketBatchesProcessor, EncryptionService],
})
export class TicketBatchesModule {}
