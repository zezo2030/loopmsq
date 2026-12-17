import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type NotificationSendStatus =
  | 'queued'
  | 'retrying'
  | 'sent'
  | 'partial'
  | 'failed';

/** One row per admin push send; the push processor fills in the results. */
@Entity('notification_send_logs')
@Index(['createdAt'])
export class NotificationSendLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 255 })
  title: string;

  @Column({ type: 'text' })
  body: string;

  @Column({ type: 'varchar', length: 20 })
  target: 'all' | 'users' | 'branch';

  @Column({ type: 'uuid', nullable: true })
  branchId?: string | null;

  @Column({ type: 'uuid', array: true, nullable: true })
  userIds?: string[] | null;

  @Column({ type: 'int', default: 0 })
  recipientCount: number;

  @Column({ type: 'int', default: 0 })
  deviceCount: number;

  @Column({ type: 'int', default: 0 })
  successCount: number;

  @Column({ type: 'int', default: 0 })
  failureCount: number;

  @Column({ type: 'varchar', length: 20, default: 'queued' })
  status: NotificationSendStatus;

  @Column({ type: 'varchar', length: 500, nullable: true })
  lastError?: string | null;

  @Column({ type: 'uuid', nullable: true })
  createdBy?: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
