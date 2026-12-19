import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('event_packages')
export class EventPackage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Null: offered at every branch. */
  @Index()
  @Column({ type: 'uuid', nullable: true })
  branchId: string | null;

  @Index()
  @Column({ type: 'varchar', length: 50, default: 'all' })
  eventType: string; // birthday, graduation, etc, or 'all'

  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'decimal', precision: 10, scale: 2 })
  basePrice: number;

  /** Children covered by basePrice. */
  @Column({ type: 'int', default: 0 })
  includedPersons: number;

  /** Each child above includedPersons. */
  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  pricePerPerson: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  pricePerHour: number;

  @Column({ type: 'int', nullable: true })
  minPersons: number | null;

  @Column({ type: 'int', nullable: true })
  maxPersons: number | null;

  @Column({ type: 'int', nullable: true })
  minDuration: number | null;

  @Column({ type: 'int', nullable: true })
  maxDuration: number | null;

  @Column({ type: 'timestamp', nullable: true })
  startsAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  endsAt: Date | null;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;

  /** Services included in the price, as shown to the customer. */
  @Column({ type: 'json', nullable: true })
  items: string[] | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
