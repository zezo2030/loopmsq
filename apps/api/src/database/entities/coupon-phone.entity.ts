import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Coupon } from './coupon.entity';

/**
 * Phones allowed to use an audience='phone_list' coupon, stored as a SHA-256
 * of the normalized phone so the list itself never holds raw numbers.
 */
@Entity('coupon_phones')
@Index(['couponId', 'phoneHash'], { unique: true })
export class CouponPhone {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  couponId: string;

  @Index('IDX_coupon_phones_phoneHash')
  @Column({ type: 'varchar', length: 64 })
  phoneHash: string;

  // The account this number signed in or registered as, set once.
  @Column({ type: 'uuid', nullable: true })
  userId: string | null;

  @Column({ type: 'timestamp', nullable: true })
  linkedAt: Date | null;

  @ManyToOne(() => Coupon, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'couponId' })
  coupon: Coupon;
}
