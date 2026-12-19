import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CouponProductType } from './coupon.entity';

export const REWARD_TYPES = [
  'free',
  'percentage',
  'fixed',
  // Credit in the buyer's wallet: a % of what was paid, or a fixed amount.
  'wallet_percentage',
  'wallet_fixed',
] as const;
export type RewardType = (typeof REWARD_TYPES)[number];
export const REWARD_BENEFICIARIES = ['self', 'gift', 'both'] as const;
export type RewardBeneficiary = (typeof REWARD_BENEFICIARIES)[number];
export type RewardChoice = 'keep' | 'gift';
/** 'referral': N new customers brought by the user, instead of N products bought. */
export type RewardConditionType = CouponProductType | 'referral';

/** "Buy `conditionQuantity` of a product, get a reward" (one per payment). */
@Entity('reward_rules')
export class RewardRule {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;

  // null = every branch.
  @Column({ type: 'uuid', array: true, nullable: true })
  branchIds: string[] | null;

  @Column({ type: 'varchar', length: 20 })
  conditionProductType: RewardConditionType;

  @Column({ type: 'uuid', nullable: true })
  conditionProductId: string | null;

  @Column({ type: 'int', default: 1 })
  conditionQuantity: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  minAmount: number | null;

  @Column({ type: 'varchar', length: 20 })
  rewardType: RewardType;

  // percentage: the %, fixed: SAR off, free: optional cap on the discount.
  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  rewardValue: number | null;

  @Column({ type: 'varchar', length: 20 })
  rewardProductType: CouponProductType;

  @Column({ type: 'uuid', nullable: true })
  rewardProductId: string | null;

  // Hours of a free ticket kept by the buyer (free + ticket).
  @Column({ type: 'int', nullable: true })
  ticketHours: number | null;

  @Column({ type: 'varchar', length: 10, default: 'both' })
  beneficiary: RewardBeneficiary;

  // How long the reward stays usable after it is granted.
  @Column({ type: 'int', default: 30 })
  validityDays: number;

  @Column({ type: 'int', nullable: true })
  perCustomerLimit: number | null;

  // "First N people": how many different customers may earn it.
  @Column({ type: 'int', nullable: true })
  totalLimit: number | null;

  // Giftable only to a number that has no account yet.
  @Column({ type: 'boolean', default: false })
  giftNewUsersOnly: boolean;

  @Column({ type: 'timestamp', nullable: true })
  startsAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  endsAt: Date | null;

  // WhatsApp header of the gift message.
  @Column({ type: 'varchar', length: 500, nullable: true })
  imageUrl: string | null;

  @Column({ type: 'uuid', nullable: true })
  createdBy: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('reward_grants')
@Index('IDX_reward_grants_rule_user', ['ruleId', 'userId'])
export class RewardGrant {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  ruleId: string;

  // The payment that earned it; a referral goal has none and uses a key
  // derived from rule, customer and goal number (see goalKey).
  @Index('UQ_reward_grants_payment', { unique: true })
  @Column({ type: 'uuid' })
  paymentId: string;

  // The buyer.
  @Column({ type: 'uuid' })
  userId: string;

  @Column({ type: 'varchar', length: 10 })
  choice: RewardChoice;

  @Column({ type: 'varchar', length: 60, nullable: true })
  recipientName: string | null;

  @Index('IDX_reward_grants_recipient')
  @Column({ type: 'varchar', length: 64, nullable: true })
  recipientPhoneHash: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  recipientPhoneMasked: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  message: string | null;

  @Column({ type: 'uuid', nullable: true })
  couponId: string | null;

  @Column({ type: 'uuid', nullable: true })
  bookingId: string | null;

  // Credited to the buyer's wallet (wallet rewards).
  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  walletAmount: number | null;

  // Gifted free ticket: the hall ticket, the sha256 of its /t/<token> link and
  // QR, and the recipient's account once the number has one.
  @Column({ type: 'uuid', nullable: true })
  ticketId: string | null;

  @Index('IDX_reward_grants_qr', { unique: true })
  @Column({ type: 'varchar', length: 64, nullable: true })
  qrTokenHash: string | null;

  @Column({ type: 'uuid', nullable: true })
  recipientUserId: string | null;

  @Column({ type: 'uuid', nullable: true })
  whatsappMessageId: string | null;

  @Column({ type: 'timestamp' })
  expiresAt: Date;

  @CreateDateColumn()
  createdAt: Date;
}
