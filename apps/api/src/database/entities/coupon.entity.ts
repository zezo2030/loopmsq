import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { Branch } from './branch.entity';

export const COUPON_PRODUCT_TYPES = [
  'ticket',
  'offer',
  'subscription',
  'event',
  'trip',
] as const;
export type CouponProductType = (typeof COUPON_PRODUCT_TYPES)[number];
export const COUPON_AUDIENCES = [
  'all',
  'new_customer',
  'phone_list',
  'user',
] as const;
export type CouponAudience = (typeof COUPON_AUDIENCES)[number];
export const COUPON_KINDS = [
  'regular',
  'welcome',
  'campaign',
  'reward',
] as const;
export type CouponKind = (typeof COUPON_KINDS)[number];
// Who may use a campaign: anyone eligible, only users who joined the app after
// the campaign was sent, or only users without a completed payment.
export const CAMPAIGN_RULES = ['new_signup', 'first_booking'] as const;
export type CampaignRule = (typeof CAMPAIGN_RULES)[number];

@Entity('coupons')
export class Coupon {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // Temporarily nullable to allow migration - will be enforced via validation
  @Column({ type: 'uuid', nullable: true })
  branchId: string | null;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 50 })
  code: string;

  @Column({
    type: 'enum',
    enum: ['percentage', 'fixed'],
    default: 'percentage',
  })
  discountType: 'percentage' | 'fixed';

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  discountValue: number;

  // Optional cap on the discount a percentage coupon can grant (in currency).
  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  maxDiscountAmount: number | null;

  // Total redemptions allowed across all users. null = unlimited.
  @Column({ type: 'int', nullable: true })
  usageLimit: number | null;

  // Redemptions allowed per user. null = unlimited.
  @Column({ type: 'int', nullable: true })
  perUserLimit: number | null;

  // Running count of successful redemptions (incremented atomically on redeem).
  @Column({ type: 'int', default: 0 })
  usageCount: number;

  @Column({ type: 'timestamp', nullable: true })
  startsAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  endsAt: Date | null;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;

  // Product scope. null/empty = every product type / every product.
  @Column({ type: 'text', array: true, nullable: true })
  productTypes: CouponProductType[] | null;

  @Column({ type: 'uuid', array: true, nullable: true })
  productIds: string[] | null;

  // Multi-branch scope. Takes precedence over branchId when non-empty;
  // branchId is kept for single-branch coupons and branch-manager ownership.
  @Column({ type: 'uuid', array: true, nullable: true })
  branchIds: string[] | null;

  @Column({ type: 'varchar', length: 20, default: 'all' })
  audience: CouponAudience;

  // The one user an audience='user' coupon is issued to.
  @Column({ type: 'uuid', nullable: true })
  targetUserId: string | null;

  // Offered automatically through GET /coupons/applicable.
  @Column({ type: 'boolean', default: false })
  autoApply: boolean;

  @Column({ type: 'varchar', length: 20, default: 'regular' })
  kind: CouponKind;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  minOrderAmount: number | null;

  // Campaign (kind='campaign') fields.
  @Column({ type: 'varchar', length: 500, nullable: true })
  imageUrl: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  campaignRule: CampaignRule | null;

  // Numbers outside the phone list may still use the code by typing it.
  @Column({ type: 'boolean', default: false })
  openCode: boolean;

  // First WhatsApp send; joins after it count as campaign downloads.
  @Column({ type: 'timestamp', nullable: true })
  sentAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  // Relations
  @ManyToOne(() => Branch, (branch) => branch.bookings)
  @JoinColumn({ name: 'branchId' })
  branch: Branch;
}
