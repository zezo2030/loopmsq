import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type WhatsAppMessageSource =
  | 'campaign'
  | 'ticket_batch'
  | 'reward'
  | 'test';

export type WhatsAppMessageStatus =
  | 'queued'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed';

/** One row per WhatsApp template message; the processor and the Meta webhook update its status. */
@Entity('whatsapp_messages')
@Index('IDX_whatsapp_messages_source_ref', ['source', 'referenceId'])
@Index('IDX_whatsapp_messages_createdAt', ['createdAt'])
export class WhatsAppMessage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 20 })
  source: WhatsAppMessageSource;

  @Column({ type: 'varchar', length: 100, nullable: true })
  referenceId?: string | null;

  @Column({ type: 'varchar', length: 64 })
  phoneHash: string;

  // Last digits only (e.g. +9665•••••1234), so an admin can tell numbers apart.
  @Column({ type: 'varchar', length: 20, nullable: true })
  phoneMasked: string | null;

  @Column({ type: 'varchar', length: 100 })
  templateName: string;

  @Column({ type: 'varchar', length: 10 })
  lang: string;

  @Column({ type: 'varchar', length: 20, default: 'queued' })
  status: WhatsAppMessageStatus;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ type: 'varchar', length: 500, nullable: true })
  error?: string | null;

  @Index('IDX_whatsapp_messages_messageId', {
    unique: true,
    where: '"messageId" IS NOT NULL',
  })
  @Column({ type: 'varchar', length: 128, nullable: true })
  messageId?: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
