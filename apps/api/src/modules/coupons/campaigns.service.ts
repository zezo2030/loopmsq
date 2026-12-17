import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomInt } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { Coupon } from '../../database/entities/coupon.entity';
import { EncryptionService } from '../../utils/encryption.util';
import { toSaudiE164 } from '../../utils/phone.util';
import {
  NotificationsService,
  WhatsAppTemplateRecipient,
} from '../notifications/notifications.service';
import { CouponsService, hashCouponPhone } from './coupons.service';
import { CreateCampaignDto, SendCampaignDto } from './dto/campaign.dto';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PRODUCT_LABELS: Record<string, string> = {
  ticket: 'التذاكر',
  offer: 'العروض',
  subscription: 'الاشتراكات',
  event: 'المناسبات',
  trip: 'الرحلات المدرسية',
};

export function generateCampaignCode(): string {
  let code = 'KN';
  for (let i = 0; i < 6; i++)
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

export function campaignDiscountLabel(
  c: Pick<Coupon, 'discountType' | 'discountValue'>,
) {
  const v = Number(c.discountValue);
  return c.discountType === 'percentage' ? `${v}%` : `${v} ريال`;
}

/** WhatsApp campaigns: coupons with kind='campaign', a phone list and a send log. */
@Injectable()
export class CampaignsService {
  private readonly logger = new Logger(CampaignsService.name);

  constructor(
    @InjectRepository(Coupon) private readonly repo: Repository<Coupon>,
    private readonly dataSource: DataSource,
    private readonly coupons: CouponsService,
    private readonly notifications: NotificationsService,
    private readonly encryption: EncryptionService,
    private readonly config: ConfigService,
  ) {}

  list() {
    return this.repo.find({
      where: { kind: 'campaign' },
      order: { createdAt: 'DESC' },
    });
  }

  private async get(id: string): Promise<Coupon> {
    const c = await this.repo.findOne({ where: { id, kind: 'campaign' } });
    if (!c) throw new NotFoundException('Campaign not found');
    return c;
  }

  async create(dto: CreateCampaignDto) {
    let code = generateCampaignCode();
    // 31^6 codes; a clash is rare, retry a few times.
    for (
      let i = 0;
      i < 5 && (await this.repo.exists({ where: { code } }));
      i++
    ) {
      code = generateCampaignCode();
    }
    return this.coupons.create({
      ...dto,
      code,
      kind: 'campaign',
      audience: 'phone_list',
      autoApply: true,
      startsAt: dto.startsAt ? new Date(dto.startsAt) : null,
      endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
    });
  }

  /**
   * Adds the audience to the campaign's phone list and queues one WhatsApp
   * message per number that was not on it yet, so sending again only reaches
   * new numbers.
   */
  async send(id: string, dto: SendCampaignDto) {
    const c = await this.get(id);
    if (!c.isActive || (c.endsAt && c.endsAt < new Date())) {
      throw new BadRequestException('Campaign is inactive or expired');
    }
    if (!c.imageUrl) {
      throw new BadRequestException('Campaign image is required');
    }
    if (dto.audience === 'upload' && !dto.phones?.length) {
      throw new BadRequestException('No phone numbers');
    }
    const raw =
      dto.audience === 'upload'
        ? (dto.phones ?? [])
        : await this.branchCustomersWithoutApp(c);

    const byHash = new Map<string, string>();
    let invalid = 0;
    let duplicates = 0;
    for (const p of raw) {
      const e164 = toSaudiE164(p ?? '');
      if (!e164) {
        invalid++;
        continue;
      }
      const h = hashCouponPhone(e164);
      if (byHash.has(h)) duplicates++;
      else byHash.set(h, e164);
    }
    const summary = {
      received: raw.length,
      valid: byHash.size,
      invalid,
      duplicates,
      alreadyListed: 0,
      queued: 0,
    };
    if (dto.dryRun || !byHash.size) {
      if (dto.dryRun) {
        summary.alreadyListed = await this.countListed(c.id, [
          ...byHash.keys(),
        ]);
      }
      return summary;
    }

    const added = new Set<string>();
    const hashes = [...byHash.keys()];
    for (let i = 0; i < hashes.length; i += 1000) {
      const rows: { phoneHash: string }[] = await this.dataSource.query(
        `INSERT INTO coupon_phones ("couponId", "phoneHash")
         SELECT $1, h FROM unnest($2::varchar[]) AS h
         ON CONFLICT ("couponId", "phoneHash") DO NOTHING
         RETURNING "phoneHash"`,
        [c.id, hashes.slice(i, i + 1000)],
      );
      rows.forEach((r) => added.add(r.phoneHash));
    }
    summary.alreadyListed = byHash.size - added.size;
    if (!added.size) return summary;

    if (!c.sentAt) {
      c.sentAt = new Date();
      await this.repo.update(c.id, { sentAt: c.sentAt });
    }
    const recipients = [...added].map((h) =>
      this.recipient(c, byHash.get(h)!, dto.template ?? 'campaign'),
    );
    await this.notifications.queueWhatsAppTemplates({
      source: 'campaign',
      template:
        (dto.template ?? 'campaign') === 'offer'
          ? { name: 'offer', lang: 'ar' }
          : 'campaign',
      recipients,
    });
    summary.queued = recipients.length;
    return summary;
  }

  private async countListed(couponId: string, hashes: string[]) {
    if (!hashes.length) return 0;
    const [{ n }]: { n: number }[] = await this.dataSource.query(
      `SELECT COUNT(*)::int AS n FROM coupon_phones
        WHERE "couponId" = $1 AND "phoneHash" = ANY($2::varchar[])`,
      [couponId, hashes],
    );
    return n;
  }

  private recipient(
    c: Coupon,
    phone: string,
    template: 'campaign' | 'offer',
  ): WhatsAppTemplateRecipient {
    const base =
      this.config.get<string>('APP_BASE_URL') || 'https://kinetic-app-sa.org';
    const image = c.imageUrl!.startsWith('/')
      ? `${base}${c.imageUrl}`
      : c.imageUrl!;
    if (template === 'offer') {
      // offer: image header, fixed body, copy-code button only.
      return {
        phone,
        referenceId: c.id,
        headerImageUrl: image,
        buttons: [{ type: 'copy_code', index: 0, value: c.code }],
      };
    }
    const products = c.productTypes?.length
      ? c.productTypes.map((t) => PRODUCT_LABELS[t] ?? t).join('، ')
      : 'جميع المنتجات';
    const expiry = c.endsAt
      ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
          c.endsAt,
        )
      : 'غير محدد';
    // kinetic_app_campaign: {{1}} discount, {{2}} products, {{3}} expiry;
    // button 0 copies the code, button 1 opens /c/<code>.
    return {
      phone,
      referenceId: c.id,
      headerImageUrl: image,
      bodyParams: [campaignDiscountLabel(c), products, expiry],
      buttons: [
        { type: 'copy_code', index: 0, value: c.code },
        { type: 'url', index: 1, value: c.code },
      ],
    };
  }

  /** Customers who booked at the campaign's branches (any branch if none) and have no registered device. */
  private async branchCustomersWithoutApp(c: Coupon): Promise<string[]> {
    const branches = c.branchIds?.length
      ? c.branchIds
      : c.branchId
        ? [c.branchId]
        : null;
    const rows: { phone: string }[] = await this.dataSource.query(
      `SELECT u.phone FROM users u
        WHERE u.phone IS NOT NULL AND u."isActive" = true
          AND 'user' = ANY(u.roles::text[])
          AND NOT EXISTS (SELECT 1 FROM device_tokens d WHERE d."userId" = u.id)
          AND u.id IN (
            SELECT "userId" FROM bookings WHERE $1::uuid[] IS NULL OR "branchId" = ANY($1::uuid[])
            UNION SELECT "userId" FROM offer_bookings WHERE $1::uuid[] IS NULL OR "branchId" = ANY($1::uuid[])
            UNION SELECT "userId" FROM subscription_purchases WHERE $1::uuid[] IS NULL OR "branchId" = ANY($1::uuid[])
            UNION SELECT "requesterId" FROM event_requests WHERE $1::uuid[] IS NULL OR "branchId" = ANY($1::uuid[])
            UNION SELECT "requesterId" FROM school_trip_requests WHERE $1::uuid[] IS NULL OR "branchId" = ANY($1::uuid[])
          )`,
      [branches],
    );
    const phones: string[] = [];
    for (const r of rows) {
      try {
        const p = this.encryption.decrypt(r.phone);
        if (p) phones.push(p);
      } catch {
        // unreadable row: skip
      }
    }
    return phones;
  }

  /** Targets, message statuses, downloads (joins after sending), usage, discount and sales. */
  async report(id: string) {
    const c = await this.get(id);
    const [[phones], statuses, [usage]] = await Promise.all([
      this.dataSource.query<{ targeted: number; joined: number }[]>(
        `SELECT COUNT(*)::int AS targeted,
                COUNT(*) FILTER (WHERE "linkedAt" IS NOT NULL
                                   AND "linkedAt" >= $2)::int AS joined
           FROM coupon_phones WHERE "couponId" = $1`,
        [c.id, c.sentAt ?? c.createdAt],
      ),
      this.dataSource.query<{ status: string; n: number }[]>(
        `SELECT status, COUNT(*)::int AS n FROM whatsapp_messages
          WHERE source = 'campaign' AND "referenceId" = $1 GROUP BY status`,
        [c.id],
      ),
      this.dataSource.query<
        {
          uses: number;
          users: number;
          listedUses: number;
          discount: number;
          gross: number;
        }[]
      >(
        `SELECT COUNT(*)::int AS uses,
                COUNT(DISTINCT r."userId")::int AS users,
                COUNT(*) FILTER (WHERE r."userId" IN (
                  SELECT "userId" FROM coupon_phones
                   WHERE "couponId" = $1 AND "userId" IS NOT NULL))::int AS "listedUses",
                COALESCE(SUM(r."discountAmount"), 0)::float AS discount,
                COALESCE(SUM(r."orderAmount"), 0)::float AS gross
           FROM coupon_redemptions r WHERE r."couponId" = $1`,
        [c.id],
      ),
    ]);
    const messages: Record<string, number> = {
      queued: 0,
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
    };
    for (const s of statuses) messages[s.status] = s.n;
    return {
      campaign: { id: c.id, code: c.code, sentAt: c.sentAt },
      targeted: phones.targeted,
      messages,
      // Delivered/read come from Meta's webhook and also count as sent.
      sent: messages.sent + messages.delivered + messages.read,
      failed: messages.failed,
      downloads: phones.joined,
      uses: usage.uses,
      users: usage.users,
      listedUses: usage.listedUses,
      codeOnlyUses: usage.uses - usage.listedUses,
      discount: usage.discount,
      gross: usage.gross,
      sales: usage.gross - usage.discount,
    };
  }

  /**
   * Called after sign-in or registration: links every live campaign listing
   * this number to the account (once) and tells the user they have a discount.
   * Never throws.
   */
  async linkPhone(userId: string, plainPhone: string): Promise<number> {
    const linked = await this.linkCampaignPhones(userId, plainPhone);
    await this.linkBatchTickets(userId, plainPhone);
    return linked;
  }

  private async linkCampaignPhones(userId: string, plainPhone: string) {
    try {
      const res: unknown = await this.dataSource.query(
        `UPDATE coupon_phones cp SET "userId" = $1, "linkedAt" = now()
           FROM coupons c
          WHERE c.id = cp."couponId" AND cp."phoneHash" = $2 AND cp."userId" IS NULL
            AND c.kind IN ('campaign', 'reward') AND c."isActive" = true
            AND (c."endsAt" IS NULL OR c."endsAt" > now())
          RETURNING c.code, c."discountType", c."discountValue", c."endsAt"`,
        [userId, hashCouponPhone(plainPhone)],
      );
      // UPDATE ... RETURNING comes back as [rows, affected] from the pg driver.
      const rows = (
        Array.isArray(res) && Array.isArray(res[0]) ? res[0] : res
      ) as Pick<Coupon, 'code' | 'discountType' | 'discountValue' | 'endsAt'>[];
      for (const r of rows) {
        await this.notifications.enqueue({
          type: 'CAMPAIGN_DISCOUNT',
          to: { userId },
          data: { code: r.code, discount: campaignDiscountLabel(r) },
          channels: ['push'],
        });
      }
      return rows.length;
    } catch (e) {
      this.logger.warn(`Campaign link failed for ${userId}: ${String(e)}`);
      return 0;
    }
  }

  /**
   * Free tickets sent to a number before it had an account (batches and gifted
   * rewards) are held by an admin; hand them to the account that now owns it.
   */
  private async linkBatchTickets(userId: string, plainPhone: string) {
    try {
      await this.dataSource.query(
        `WITH r AS (
           UPDATE ticket_batch_recipients SET "userId" = $1, "linkedAt" = now()
            WHERE "phoneHash" = $2 AND "userId" IS NULL
              AND ("bookingId" IS NOT NULL OR "offerTicketId" IS NOT NULL)
            RETURNING "bookingId", "offerTicketId"),
         g AS (
           UPDATE reward_grants SET "recipientUserId" = $1
            WHERE "recipientPhoneHash" = $2 AND "recipientUserId" IS NULL
              AND "qrTokenHash" IS NOT NULL
            RETURNING "bookingId"),
         ot AS (
           UPDATE offer_tickets t SET "userId" = $1 FROM r
            WHERE t.id = r."offerTicketId" RETURNING t."offerBookingId"),
         ob AS (
           UPDATE offer_bookings o SET "userId" = $1 FROM ot
            WHERE o.id = ot."offerBookingId")
         UPDATE bookings SET "userId" = $1
          WHERE id IN (SELECT "bookingId" FROM r UNION SELECT "bookingId" FROM g)`,
        [userId, hashCouponPhone(plainPhone)],
      );
    } catch (e) {
      this.logger.warn(`Ticket batch link failed for ${userId}: ${String(e)}`);
    }
  }
}
