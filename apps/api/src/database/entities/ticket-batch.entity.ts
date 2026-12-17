import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  ManyToOne,
  JoinColumn,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Branch } from './branch.entity';
import { OfferProduct } from './offer-product.entity';

export type TicketBatchStatus = 'processing' | 'completed';
export type TicketBatchRecipientStatus = 'pending' | 'issued' | 'failed';

/** A bulk issue of free tickets to a phone list, sent over WhatsApp. */
@Entity('ticket_batches')
export class TicketBatch {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ type: 'uuid' })
  branchId: string;

  @ManyToOne(() => Branch)
  @JoinColumn({ name: 'branchId' })
  branch?: Branch;

  // Ticket type: an offer of the branch, or null for plain hall entry.
  @Column({ type: 'uuid', nullable: true })
  offerProductId: string | null;

  @ManyToOne(() => OfferProduct, { nullable: true })
  @JoinColumn({ name: 'offerProductId' })
  offerProduct?: OfferProduct | null;

  // 0 when the offer has no fixed hours.
  @Column({ type: 'int' })
  durationHours: number;

  @Column({ type: 'timestamp', nullable: true })
  expiresAt: Date | null;

  @Column({ type: 'varchar', length: 20, default: 'processing' })
  status: TicketBatchStatus;

  @Column({ type: 'int', default: 0 })
  total: number;

  @Column({ type: 'uuid' })
  createdBy: string;

  @Column({ type: 'timestamp', nullable: true })
  completedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}

@Entity('ticket_batch_recipients')
@Index('UQ_ticket_batch_recipients_batch_phone', ['batchId', 'phoneHash'], {
  unique: true,
})
export class TicketBatchRecipient {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  batchId: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  name: string | null;

  // Encrypted with EncryptionService.
  @Column({ type: 'text' })
  phone: string;

  @Index('IDX_ticket_batch_recipients_phoneHash')
  @Column({ type: 'varchar', length: 64 })
  phoneHash: string;

  @Column({ type: 'varchar', length: 20 })
  phoneMasked: string;

  @Column({ type: 'varchar', length: 20, default: 'pending' })
  status: TicketBatchRecipientStatus;

  @Column({ type: 'varchar', length: 500, nullable: true })
  error: string | null;

  // Null until the number belongs to an account; the booking is held by the batch creator meanwhile.
  @Column({ type: 'uuid', nullable: true })
  userId: string | null;

  @Column({ type: 'timestamp', nullable: true })
  linkedAt: Date | null;

  @Column({ type: 'uuid', nullable: true })
  bookingId: string | null;

  @Column({ type: 'uuid', nullable: true })
  ticketId: string | null;

  // Set instead of bookingId/ticketId when the batch issues an offer's ticket.
  @Column({ type: 'uuid', nullable: true })
  offerTicketId: string | null;

  // sha256 of the public token: the /t/<token> link and the QR in the message.
  @Index('IDX_ticket_batch_recipients_qr', { unique: true })
  @Column({ type: 'varchar', length: 64, nullable: true })
  qrTokenHash: string | null;

  @Column({ type: 'uuid', nullable: true })
  whatsappMessageId: string | null;

  @CreateDateColumn()
  createdAt: Date;
}
