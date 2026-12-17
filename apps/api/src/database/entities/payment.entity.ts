import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { Booking } from './booking.entity';
import { EventRequest } from './event-request.entity';
import { SchoolTripRequest } from './school-trip-request.entity';
import { OfferBooking } from './offer-booking.entity';
import { SubscriptionPurchase } from './subscription-purchase.entity';
import { GiftOrder } from './gift-order.entity';

export enum PaymentStatus {
  PENDING = 'pending',
  PROCESSING = 'processing',
  COMPLETED = 'completed',
  FAILED = 'failed',
  REFUNDED = 'refunded',
  PARTIALLY_REFUNDED = 'partially_refunded',
}

export enum PaymentMethod {
  CREDIT_CARD = 'credit_card',
  DEBIT_CARD = 'debit_card',
  SAMSUNG_PAY = 'samsung_pay',
  MADA = 'mada', // مدى - بطاقة مدى السعودية
  WALLET = 'wallet',
  BANK_TRANSFER = 'bank_transfer',
  CASH = 'cash',
}

@Entity('payments')
@Index(['gatewayRef'])
@Index(['bookingId'])
@Index(['eventRequestId'])
@Index(['tripRequestId'])
@Index(['bookingId', 'status'])
@Index(['eventRequestId', 'status'])
@Index(['tripRequestId', 'status'])
@Index(['offerBookingId', 'status'])
@Index(['subscriptionPurchaseId', 'status'])
@Index(['giftOrderId'])
@Index(['transactionId'])
@Index(['paidAt'])
export class Payment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', nullable: true })
  bookingId: string;

  @Column({ type: 'uuid', nullable: true })
  eventRequestId: string;

  @Column({ type: 'uuid', nullable: true })
  tripRequestId: string;

  @Column({ type: 'uuid', nullable: true })
  offerBookingId: string;

  @Column({ type: 'uuid', nullable: true })
  subscriptionPurchaseId: string;

  @Column({ type: 'uuid', nullable: true })
  giftOrderId: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  gatewayRef: string;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  amount: number;

  @Column({ type: 'varchar', length: 3, default: 'SAR' })
  currency: string;

  @Column({ type: 'enum', enum: PaymentStatus, default: PaymentStatus.PENDING })
  status: PaymentStatus;

  @Column({ type: 'enum', enum: PaymentMethod })
  method: PaymentMethod;

  @Column({ type: 'json', nullable: true })
  webhookData: any;

  @Column({ type: 'varchar', length: 255, nullable: true })
  transactionId: string;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  refundedAmount: number;

  @Column({ type: 'timestamp', nullable: true })
  paidAt: Date;

  @Column({ type: 'timestamp', nullable: true })
  refundedAt: Date;

  @Column({ type: 'text', nullable: true })
  failureReason: string;

  @Column({ type: 'json', nullable: true })
  gatewayResponse: any;

  // Buyer's choices made before paying, e.g. { reward: { choice: 'gift', ... } }.
  @Column({ type: 'jsonb', nullable: true })
  metadata: Record<string, any> | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  // Relations
  @ManyToOne(() => Booking, (booking) => booking.payments, { nullable: true })
  @JoinColumn({ name: 'bookingId' })
  booking: Booking;

  @ManyToOne(() => EventRequest, { nullable: true })
  @JoinColumn({ name: 'eventRequestId' })
  eventRequest: EventRequest;

  @ManyToOne(() => SchoolTripRequest, { nullable: true })
  @JoinColumn({ name: 'tripRequestId' })
  tripRequest: SchoolTripRequest;

  @ManyToOne(() => OfferBooking, (booking) => booking.payments, {
    nullable: true,
  })
  @JoinColumn({ name: 'offerBookingId' })
  offerBooking: OfferBooking;

  @ManyToOne(() => SubscriptionPurchase, (purchase) => purchase.payments, {
    nullable: true,
  })
  @JoinColumn({ name: 'subscriptionPurchaseId' })
  subscriptionPurchase: SubscriptionPurchase;

  @ManyToOne(() => GiftOrder, (giftOrder) => giftOrder.payments, {
    nullable: true,
  })
  @JoinColumn({ name: 'giftOrderId' })
  giftOrder: GiftOrder;
}
