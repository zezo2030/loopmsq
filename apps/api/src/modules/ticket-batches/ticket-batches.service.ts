import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bull';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bull';
import { createHash, randomBytes } from 'crypto';
import { DataSource, IsNull, Not, Repository } from 'typeorm';
import { Branch } from '../../database/entities/branch.entity';
import {
  TicketBatch,
  TicketBatchRecipient,
} from '../../database/entities/ticket-batch.entity';
import { User } from '../../database/entities/user.entity';
import { EncryptionService } from '../../utils/encryption.util';
import { toSaudiE164 } from '../../utils/phone.util';
import { BookingsService } from '../bookings/bookings.service';
import { hashCouponPhone } from '../coupons/coupons.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CreateTicketBatchDto } from './dto/create-ticket-batch.dto';

export const TICKET_BATCH_QUEUE = 'ticket_batches';

export const hashTicketToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

/** Valid Saudi mobiles from the uploaded rows, first occurrence wins. */
export function cleanBatchRows(rows: { name?: string; phone: string }[]) {
  const byHash = new Map<string, { name: string | null; phone: string }>();
  let invalid = 0;
  let duplicates = 0;
  for (const r of rows) {
    const phone = toSaudiE164(r.phone ?? '');
    if (!phone) {
      invalid++;
      continue;
    }
    const h = hashCouponPhone(phone);
    if (byHash.has(h)) duplicates++;
    else byHash.set(h, { name: r.name?.trim() || null, phone });
  }
  return { byHash, invalid, duplicates };
}

@Injectable()
export class TicketBatchesService {
  private readonly logger = new Logger(TicketBatchesService.name);

  constructor(
    @InjectRepository(TicketBatch)
    private readonly batches: Repository<TicketBatch>,
    @InjectRepository(TicketBatchRecipient)
    private readonly recipients: Repository<TicketBatchRecipient>,
    @InjectRepository(Branch) private readonly branches: Repository<Branch>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectQueue(TICKET_BATCH_QUEUE) private readonly queue: Queue,
    private readonly dataSource: DataSource,
    private readonly bookings: BookingsService,
    private readonly notifications: NotificationsService,
    private readonly encryption: EncryptionService,
    private readonly config: ConfigService,
  ) {}

  list() {
    return this.dataSource.query(
      `SELECT b.id, b.name, b."branchId", br.name_ar AS "branchName", b."durationHours",
              b."expiresAt", b.status, b.total, b."createdAt", b."completedAt",
              COUNT(r.id) FILTER (WHERE r.status = 'issued')::int AS issued,
              COUNT(t.id) FILTER (WHERE t.status = 'used')::int AS used
         FROM ticket_batches b
         JOIN branches br ON br.id = b."branchId"
         LEFT JOIN ticket_batch_recipients r ON r."batchId" = b.id
         LEFT JOIN tickets t ON t.id = r."ticketId"
        GROUP BY b.id, br.name_ar
        ORDER BY b."createdAt" DESC`,
    );
  }

  /** Saves the batch and its valid, de-duplicated numbers, then issues the tickets in the background. */
  async create(adminId: string, dto: CreateTicketBatchDto) {
    if (!(await this.branches.exists({ where: { id: dto.branchId } }))) {
      throw new NotFoundException('Branch not found');
    }
    if (dto.expiresAt && new Date(dto.expiresAt) <= new Date()) {
      throw new BadRequestException('Expiry must be in the future');
    }
    const { byHash, invalid, duplicates } = cleanBatchRows(dto.recipients);
    if (!byHash.size) throw new BadRequestException('No valid phone numbers');

    const batch = await this.batches.save(
      this.batches.create({
        name: dto.name.trim(),
        branchId: dto.branchId,
        durationHours: dto.durationHours,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        total: byHash.size,
        createdBy: adminId,
      }),
    );
    const rows = [...byHash].map(([phoneHash, r]) => ({
      batchId: batch.id,
      name: r.name,
      phone: this.encryption.encrypt(r.phone),
      phoneHash,
      phoneMasked: `${r.phone.slice(0, 5)}•••${r.phone.slice(-4)}`,
    }));
    for (let i = 0; i < rows.length; i += 1000) {
      await this.recipients.insert(rows.slice(i, i + 1000));
    }
    await this.queue.add(
      'process',
      { batchId: batch.id },
      { jobId: batch.id, attempts: 3, backoff: 60_000, removeOnComplete: true },
    );
    return {
      batch,
      summary: {
        received: dto.recipients.length,
        valid: byHash.size,
        invalid,
        duplicates,
      },
    };
  }

  /**
   * Issues one free ticket per pending recipient and queues its WhatsApp
   * message. Only pending rows are touched, so a retried job resumes.
   */
  async process(batchId: string) {
    const batch = await this.batches.findOne({
      where: { id: batchId },
      relations: ['branch'],
    });
    if (!batch) return;
    const accounts = await this.accountsByPhoneHash();
    const base =
      this.config.get<string>('APP_BASE_URL') || 'https://kinetic-app-sa.org';
    const expiry = batch.expiresAt
      ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
          batch.expiresAt,
        )
      : 'غير محدد';
    const pending = await this.recipients.find({
      where: { batchId, status: 'pending' },
      order: { createdAt: 'ASC' },
    });

    for (const r of pending) {
      const token = randomBytes(18).toString('base64url');
      const userId = accounts.get(r.phoneHash) ?? null;
      try {
        const { booking, tickets } =
          await this.bookings.createFreeTicketForAdmin(
            batch.createdBy,
            {
              userId: userId ?? batch.createdBy,
              branchId: batch.branchId,
              durationHours: batch.durationHours,
              persons: 1,
              notes: `دفعة تذاكر مجانية: ${batch.name}${r.name ? ` — ${r.name}` : ''}`,
            },
            {
              notify: false,
              metadata: {
                ticketBatchId: batch.id,
                expiresAt: batch.expiresAt?.toISOString() ?? null,
              },
            },
          );
        await this.recipients.update(r.id, {
          status: 'issued',
          bookingId: booking.id,
          ticketId: tickets[0].id,
          qrTokenHash: hashTicketToken(token),
          userId,
          linkedAt: userId ? new Date() : null,
        });
      } catch (e) {
        this.logger.warn(`Batch ${batchId} recipient ${r.id}: ${String(e)}`);
        await this.recipients.update(r.id, {
          status: 'failed',
          error: String(e).slice(0, 500),
        });
        continue;
      }
      try {
        // kinetic_free_ticket: {{1}} name, {{2}} branch, {{3}} valid until;
        // button 0 opens /t/<token>, button 1 is the static /app link.
        const [messageId] = await this.notifications.queueWhatsAppTemplates({
          source: 'ticket_batch',
          template: 'ticket',
          recipients: [
            {
              phone: this.encryption.decrypt(r.phone),
              referenceId: batch.id,
              headerImageUrl: `${base}/t/${token}/qr.png`,
              bodyParams: [r.name || 'بك', batch.branch?.name_ar || '', expiry],
              buttons: [{ type: 'url', index: 0, value: token }],
            },
          ],
        });
        await this.recipients.update(r.id, { whatsappMessageId: messageId });
      } catch (e) {
        await this.recipients.update(r.id, {
          error: `WHATSAPP: ${String(e)}`.slice(0, 500),
        });
      }
    }
    await this.batches.update(batchId, {
      status: 'completed',
      completedAt: new Date(),
    });
  }

  // shortcut: decrypts every user's phone once per batch; add a users.phoneHash column when users grow past ~100k.
  private async accountsByPhoneHash(): Promise<Map<string, string>> {
    const rows = await this.users.find({
      where: { phone: Not(IsNull()) },
      select: ['id', 'phone'],
    });
    const map = new Map<string, string>();
    for (const u of rows) {
      try {
        const plain = this.encryption.decrypt(u.phone!);
        if (plain) map.set(hashCouponPhone(plain), u.id);
      } catch {
        // unreadable row: skip
      }
    }
    return map;
  }

  /** Created, delivery, registration and use at the branch, plus one row per number. */
  async report(id: string) {
    const batch = await this.batches.findOne({
      where: { id },
      relations: ['branch'],
    });
    if (!batch) throw new NotFoundException('Batch not found');
    const rows: {
      id: string;
      name: string | null;
      phoneMasked: string;
      status: string;
      error: string | null;
      registered: boolean;
      linkedAt: string | null;
      messageStatus: string | null;
      ticketStatus: string | null;
      scannedAt: string | null;
      usedBranch: string | null;
    }[] = await this.dataSource.query(
      `SELECT r.id, r.name, r."phoneMasked", r.status, r.error,
              (r."userId" IS NOT NULL) AS registered, r."linkedAt",
              m.status AS "messageStatus", t.status AS "ticketStatus",
              t."scannedAt", br.name_ar AS "usedBranch"
         FROM ticket_batch_recipients r
         LEFT JOIN whatsapp_messages m ON m.id = r."whatsappMessageId"
         LEFT JOIN tickets t ON t.id = r."ticketId"
         LEFT JOIN bookings bk ON bk.id = r."bookingId"
         LEFT JOIN branches br ON br.id = bk."branchId" AND t.status = 'used'
        WHERE r."batchId" = $1
        ORDER BY r."createdAt" ASC`,
      [id],
    );
    const count = (f: (r: (typeof rows)[number]) => boolean) =>
      rows.filter(f).length;
    const usedByBranch: Record<string, number> = {};
    for (const r of rows) {
      if (r.usedBranch)
        usedByBranch[r.usedBranch] = (usedByBranch[r.usedBranch] ?? 0) + 1;
    }
    return {
      batch: {
        id: batch.id,
        name: batch.name,
        branchName: batch.branch?.name_ar,
        durationHours: batch.durationHours,
        expiresAt: batch.expiresAt,
        status: batch.status,
        createdAt: batch.createdAt,
        completedAt: batch.completedAt,
      },
      total: rows.length,
      pending: count((r) => r.status === 'pending'),
      issued: count((r) => r.status === 'issued'),
      failed: count((r) => r.status === 'failed'),
      registered: count((r) => r.registered),
      messages: {
        queued: count((r) => r.messageStatus === 'queued'),
        // Delivered/read come from Meta's webhook and also count as sent.
        sent: count((r) =>
          ['sent', 'delivered', 'read'].includes(r.messageStatus ?? ''),
        ),
        delivered: count((r) =>
          ['delivered', 'read'].includes(r.messageStatus ?? ''),
        ),
        read: count((r) => r.messageStatus === 'read'),
        failed: count((r) => r.messageStatus === 'failed'),
      },
      used: count((r) => r.ticketStatus === 'used'),
      usedByBranch,
      recipients: rows,
    };
  }

  /** The public ticket behind /t/<token>; null when the token is unknown. */
  async findPublic(token: string) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
    const [row]: {
      name: string | null;
      branchName: string;
      expiresAt: Date | null;
      ticketStatus: string | null;
    }[] = await this.dataSource.query(
      `SELECT r.name, br.name_ar AS "branchName", b."expiresAt", t.status AS "ticketStatus"
         FROM ticket_batch_recipients r
         JOIN ticket_batches b ON b.id = r."batchId"
         JOIN branches br ON br.id = b."branchId"
         LEFT JOIN tickets t ON t.id = r."ticketId"
        WHERE r."qrTokenHash" = $1`,
      [hashTicketToken(token)],
    );
    return row ?? null;
  }
}
