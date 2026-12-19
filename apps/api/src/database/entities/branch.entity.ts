import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  OneToMany,
} from 'typeorm';
import { Booking } from './booking.entity';

@Entity('branches')
export class Branch {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 100 })
  name_ar: string;

  @Column({ type: 'varchar', length: 100 })
  name_en: string;

  @Column({ type: 'text' })
  location: string;

  @Column({
    type: 'enum',
    enum: ['active', 'inactive', 'maintenance'],
    default: 'active',
  })
  status: string;

  @Column({ type: 'text', nullable: true })
  description_ar: string;

  @Column({ type: 'text', nullable: true })
  description_en: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  contactPhone: string;

  @Column({ type: 'json', nullable: true })
  workingHours: {
    [key: string]: { open: string; close: string; closed?: boolean };
  };

  @Column({ type: 'json', nullable: true })
  amenities: string[];

  @Column({ type: 'text', nullable: true })
  videoUrl: string;

  @Column({ type: 'text', nullable: true })
  videoCoverUrl: string | null;

  @Column({ type: 'text', nullable: true })
  coverImage: string | null;

  @Column({ type: 'json', nullable: true })
  images: string[];

  @Column({ type: 'decimal', precision: 10, scale: 8, nullable: true })
  latitude: number | null;

  @Column({ type: 'decimal', precision: 11, scale: 8, nullable: true })
  longitude: number | null;

  @Column({ type: 'boolean', default: true })
  hasEventBookings: boolean;

  @Column({ type: 'boolean', default: true })
  hasSchoolTrips: boolean;

  @Column({ type: 'int', nullable: true })
  schoolTripMinimumStudents: number | null;

  /** From this headcount up a trip has the hall to itself (null = 100). */
  @Column({ type: 'int', nullable: true })
  schoolTripExclusiveStudents: number | null;

  @Column({ type: 'int', nullable: true })
  schoolTripDepositPercentage: number | null;

  @Column({ type: 'json', nullable: true })
  schoolTripMonthlyPrices: Record<string, number> | null;

  @Column({ type: 'boolean', default: false })
  isDecorated: boolean;

  @Column({ type: 'json', nullable: true })
  hallFeatures: string[];

  @Column({ type: 'json', nullable: true })
  hallImages: string[];

  @Column({ type: 'varchar', length: 500, nullable: true })
  hallVideoUrl: string;

  @Column({
    type: 'enum',
    enum: ['available', 'maintenance', 'reserved'],
    default: 'available',
  })
  hallStatus: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  // Soft-delete (archive). When set, TypeORM automatically excludes the branch
  // from default queries while keeping all related data (subscriptions,
  // bookings, payments, etc.) intact for reporting.
  @DeleteDateColumn({ nullable: true })
  deletedAt: Date | null;

  @OneToMany(() => Booking, (booking) => booking.branch)
  bookings: Booking[];
}
