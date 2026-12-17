import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { DataSource, In, IsNull, MoreThan, Not, Repository } from 'typeorm';
import type { CouponProductType } from '../../database/entities/coupon.entity';
import { Coupon } from '../../database/entities/coupon.entity';
import { CouponPhone } from '../../database/entities/coupon-phone.entity';
import {
  OfferCategory,
  OfferProduct,
} from '../../database/entities/offer-product.entity';
import { Payment, PaymentStatus } from '../../database/entities/payment.entity';
import {
  RewardChoice,
  RewardGrant,
  RewardRule,
} from '../../database/entities/reward-rule.entity';
import { User } from '../../database/entities/user.entity';
import { EncryptionService } from '../../utils/encryption.util';
import { accountsByPhoneHash } from '../../utils/phone-accounts.util';
import { toSaudiE164 } from '../../utils/phone.util';
import { BookingsService } from '../bookings/bookings.service';
import {
  campaignDiscountLabel,
  generateCampaignCode,
  PRODUCT_LABELS,
} from '../coupons/campaigns.service';
import { hashCouponPhone } from '../coupons/coupons.service';
import { NotificationsService } from '../notifications/notifications.service';
import { hashTicketToken } from '../ticket-batches/ticket-batches.service';
import {
  CreateRewardRuleDto,
  RewardChoiceDto,
  RewardOffersQueryDto,
  RewardPreviewDto,
  UpdateRewardRuleDto,
} from './dto/reward.dto';

/** One purchase, as the reward rules see it. */
export interface RewardContext {
  userId?: string;
  branchId: string;
  productType: CouponProductType;
  productId?: string | null;
  quantity: number;
  // Tickets bought when the product is a ticket-based offer: the app sells hall
  // tickets this way, so "buy N tickets" rules count them.
  ticketCount?: number | null;
  amount: number;
}

const FREE_LABELS: Record<string, string> = {
  ticket: 'تذكرة دخول مجانية',
  offer: 'عرض مجاني',
  subscription: 'اشتراك مجاني',
  event: 'مناسبة مجانية',
  trip: 'رحلة مدرسية مجانية',
};

/** Rule conditions that need no database: window, branch, product, count, amount. */
export function ruleApplies(
  rule: RewardRule,
  ctx: RewardContext,
  now = new Date(),
): boolean {
  if (!rule.isActive) return false;
  if (rule.startsAt && new Date(rule.startsAt) > now) return false;
  if (rule.endsAt && new Date(rule.endsAt) < now) return false;
  if (rule.branchIds?.length && !rule.branchIds.includes(ctx.branchId))
    return false;
  const asTickets =
    rule.conditionProductType === 'ticket' && ctx.ticketCount != null;
  if (!asTickets && rule.conditionProductType !== ctx.productType) return false;
  if (rule.conditionProductId && rule.conditionProductId !== ctx.productId)
    return false;
  if ((asTickets ? ctx.ticketCount! : ctx.quantity) < rule.conditionQuantity)
    return false;
  if (rule.minAmount != null && ctx.amount < Number(rule.minAmount))
    return false;
  return true;
}

export function rewardLabel(
  rule: Pick<RewardRule, 'rewardType' | 'rewardValue' | 'rewardProductType'>,
): string {
  if (rule.rewardType === 'free') return FREE_LABELS[rule.rewardProductType];
  return `خصم ${campaignDiscountLabel({
    discountType: rule.rewardType === 'fixed' ? 'fixed' : 'percentage',
    discountValue: Number(rule.rewardValue),
  })} على ${PRODUCT_LABELS[rule.rewardProductType]}`;
}

/** «اشترِ 3 من التذاكر واحصل على تذكرة دخول مجانية» — the rule as the app shows it. */
export function ruleDescription(rule: RewardRule): string {
  const what = PRODUCT_LABELS[rule.conditionProductType];
  const min =
    rule.minAmount != null
      ? ` بقيمة ${Number(rule.minAmount)} ر.س أو أكثر`
      : '';
  return `اشترِ ${rule.conditionQuantity} من ${what}${min} واحصل على ${rewardLabel(rule)}`;
}

type MineRow = Pick<
  RewardRule,
  'name' | 'rewardType' | 'rewardValue' | 'rewardProductType'
> & {
  id: string;
  choice: RewardChoice;
  expiresAt: Date;
  bookingId: string | null;
  message: string | null;
  code: string | null;
  usageCount: number | null;
  senderName: string | null;
  received: boolean;
  ticketUsed: boolean;
};

type PurchaseRow = {
  userId: string;
  branchId: string;
  productId: string | null;
  quantity: number | null;
  total: string | null;
};

/** Where each kind of payment keeps its buyer, branch, product and count. */
const PURCHASE_SOURCES: [keyof Payment, CouponProductType, string][] = [
  [
    'bookingId',
    'ticket',
    `SELECT "userId", "branchId", NULL AS "productId", persons AS quantity, NULL AS total
       FROM bookings WHERE id = $1`,
  ],
  [
    'offerBookingId',
    'offer',
    `SELECT "userId", "branchId", "offerProductId" AS "productId", quantity, NULL AS total
       FROM offer_bookings WHERE id = $1`,
  ],
  [
    'subscriptionPurchaseId',
    'subscription',
    `SELECT "userId", "branchId", "subscriptionPlanId" AS "productId", 1 AS quantity, NULL AS total
       FROM subscription_purchases WHERE id = $1`,
  ],
  [
    // Deposit + remainder are two payments; the request total is the purchase.
    'eventRequestId',
    'event',
    `SELECT "requesterId" AS "userId", "branchId", NULL AS "productId", 1 AS quantity,
            COALESCE("totalAmount", "quotedPrice") AS total
       FROM event_requests WHERE id = $1`,
  ],
  [
    'tripRequestId',
    'trip',
    `SELECT "requesterId" AS "userId", "branchId", NULL AS "productId", 1 AS quantity, NULL AS total
       FROM school_trip_requests WHERE id = $1`,
  ],
];

/** WhatsApp rejects template parameters with newlines, tabs or long runs of spaces. */
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Flexible "buy X, get Y" rewards. A completed payment that meets a rule earns
 * one reward: kept by the buyer (personal coupon or free ticket) or gifted to
 * a phone number (a free ticket with its QR, or a coupon for that number, sent
 * over WhatsApp).
 */
@Injectable()
export class RewardsService {
  private readonly logger = new Logger(RewardsService.name);

  constructor(
    @InjectRepository(RewardRule)
    private readonly rules: Repository<RewardRule>,
    @InjectRepository(RewardGrant)
    private readonly grants: Repository<RewardGrant>,
    private readonly dataSource: DataSource,
    private readonly bookings: BookingsService,
    private readonly notifications: NotificationsService,
    private readonly encryption: EncryptionService,
    private readonly config: ConfigService,
  ) {}

  // ---- Admin ----

  list() {
    return this.dataSource.query(
      `SELECT r.*, (SELECT COUNT(*)::int FROM reward_grants g WHERE g."ruleId" = r.id) AS "grantsCount"
         FROM reward_rules r ORDER BY r."createdAt" DESC`,
    );
  }

  private check(rule: Partial<RewardRule>) {
    if (rule.rewardType === 'percentage' && Number(rule.rewardValue) > 100) {
      throw new BadRequestException('Percentage reward cannot exceed 100%');
    }
    if (rule.beneficiary !== 'self' && !rule.imageUrl) {
      throw new BadRequestException('A giftable reward needs an image');
    }
    if (
      rule.startsAt &&
      rule.endsAt &&
      new Date(rule.startsAt) >= new Date(rule.endsAt)
    ) {
      throw new BadRequestException('startsAt must be before endsAt');
    }
  }

  private toEntity(dto: UpdateRewardRuleDto): Partial<RewardRule> {
    const { startsAt, endsAt, branchIds, ...rest } = dto;
    return {
      ...rest,
      ...(branchIds !== undefined
        ? { branchIds: branchIds?.length ? branchIds : null }
        : {}),
      ...(startsAt !== undefined
        ? { startsAt: startsAt ? new Date(startsAt) : null }
        : {}),
      ...(endsAt !== undefined
        ? { endsAt: endsAt ? new Date(endsAt) : null }
        : {}),
    };
  }

  async create(adminId: string, dto: CreateRewardRuleDto) {
    const rule = this.rules.create({
      ...this.toEntity(dto),
      createdBy: adminId,
    });
    this.check(rule);
    return this.rules.save(rule);
  }

  async update(id: string, dto: UpdateRewardRuleDto) {
    const rule = await this.rules.findOne({ where: { id } });
    if (!rule) throw new NotFoundException('Reward rule not found');
    Object.assign(rule, this.toEntity(dto));
    this.check(rule);
    return this.rules.save(rule);
  }

  async remove(id: string) {
    // A gifted ticket's WhatsApp QR is looked up through its grant.
    if (
      await this.grants.exists({
        where: {
          ruleId: id,
          qrTokenHash: Not(IsNull()),
          expiresAt: MoreThan(new Date()),
        },
      })
    ) {
      throw new BadRequestException(
        'This rule has gifted tickets that are still valid; disable it instead',
      );
    }
    // Granted coupons and tickets stay valid; only the rule and its log go.
    await this.rules.delete(id);
    return { success: true };
  }

  // ---- Customer ----

  /** Adds ticketCount when the product is a ticket-based offer. */
  private async withTickets(ctx: RewardContext): Promise<RewardContext> {
    if (ctx.productType !== 'offer' || !ctx.productId) return ctx;
    const perOffer = await this.ticketsPerOffer(ctx.productId);
    return perOffer ? { ...ctx, ticketCount: ctx.quantity * perOffer } : ctx;
  }

  /** Paid tickets in one ticket-based offer; null for any other offer. */
  private async ticketsPerOffer(offerId: string): Promise<number | null> {
    const offer = await this.dataSource.getRepository(OfferProduct).findOne({
      where: { id: offerId },
      select: ['id', 'offerCategory', 'ticketConfig'],
    });
    if (offer?.offerCategory !== OfferCategory.TICKET_BASED) return null;
    return Math.max(1, Number(offer.ticketConfig?.paidTicketCount) || 1);
  }

  /** The rule this purchase earns, best (largest condition) first, within its per-customer limit. */
  async findRule(input: RewardContext): Promise<RewardRule | null> {
    const ctx = await this.withTickets(input);
    const now = new Date();
    const candidates = (
      await this.rules.find({
        where: {
          isActive: true,
          conditionProductType:
            ctx.ticketCount != null
              ? In([ctx.productType, 'ticket'])
              : ctx.productType,
        },
        order: { conditionQuantity: 'DESC', createdAt: 'DESC' },
      })
    ).filter((r) => ruleApplies(r, ctx, now));
    for (const rule of candidates) {
      if (rule.perCustomerLimit != null && ctx.userId) {
        const used = await this.grants.count({
          where: { ruleId: rule.id, userId: ctx.userId },
        });
        if (used >= rule.perCustomerLimit) continue;
      }
      return rule;
    }
    return null;
  }

  /** Active rules for a branch/product page (no buyer: limits are not applied). */
  async offers(q: RewardOffersQueryDto) {
    const now = new Date();
    const ticketOffer =
      q.productType === 'offer' &&
      !!q.productId &&
      (await this.ticketsPerOffer(q.productId)) != null;
    const rules = await this.rules.find({
      where: {
        isActive: true,
        ...(q.productType
          ? {
              conditionProductType: ticketOffer
                ? In([q.productType, 'ticket'])
                : q.productType,
            }
          : {}),
      },
      order: { conditionQuantity: 'ASC', createdAt: 'DESC' },
    });
    return rules
      .filter(
        (r) =>
          (!r.startsAt || new Date(r.startsAt) <= now) &&
          (!r.endsAt || new Date(r.endsAt) >= now) &&
          (!q.branchId ||
            !r.branchIds?.length ||
            r.branchIds.includes(q.branchId)) &&
          (!q.productId ||
            !r.conditionProductId ||
            r.conditionProductId === q.productId),
      )
      .map((r) => ({
        id: r.id,
        name: r.name,
        description: ruleDescription(r),
        conditionProductType: r.conditionProductType,
        conditionQuantity: r.conditionQuantity,
        label: rewardLabel(r),
        beneficiary: r.beneficiary,
        validityDays: r.validityDays,
      }));
  }

  async preview(userId: string, dto: RewardPreviewDto) {
    const rule = await this.findRule({ ...dto, userId });
    if (!rule) return { reward: null };
    return {
      reward: {
        ruleId: rule.id,
        name: rule.name,
        label: rewardLabel(rule),
        rewardType: rule.rewardType,
        rewardValue: rule.rewardValue != null ? Number(rule.rewardValue) : null,
        rewardProductType: rule.rewardProductType,
        rewardProductId: rule.rewardProductId,
        beneficiary: rule.beneficiary,
        validityDays: rule.validityDays,
      },
    };
  }

  /** The buyer's kept rewards and gifts sent to their number. */
  async mine(userId: string) {
    const user = await this.dataSource
      .getRepository(User)
      .findOne({ where: { id: userId }, select: ['id', 'phone'] });
    let phoneHash = '';
    if (user?.phone) {
      let plain = user.phone;
      try {
        plain = this.encryption.decrypt(user.phone) || user.phone;
      } catch {
        /* legacy plain value */
      }
      phoneHash = hashCouponPhone(plain);
    }
    const rows: MineRow[] = await this.dataSource.query(
      `SELECT g.id, g.choice, g."expiresAt", g."createdAt", g."bookingId", g.message,
              r.name, r."rewardType", r."rewardValue", r."rewardProductType",
              c.code, c."usageCount", u.name AS "senderName",
              (g.choice = 'gift') AS received,
              EXISTS (SELECT 1 FROM tickets t
                WHERE t."bookingId" = g."bookingId" AND t.status = 'used') AS "ticketUsed"
         FROM reward_grants g
         JOIN reward_rules r ON r.id = g."ruleId"
         LEFT JOIN coupons c ON c.id = g."couponId"
         LEFT JOIN users u ON u.id = g."userId"
        WHERE (g."userId" = $1 AND g.choice = 'keep')
           OR (g.choice = 'gift' AND g."recipientPhoneHash" = $2)
        ORDER BY g."createdAt" DESC`,
      [userId, phoneHash],
    );
    return rows.map((r) => ({
      id: r.id,
      label: rewardLabel(r),
      name: r.name,
      received: r.received,
      senderName: r.received ? r.senderName : null,
      message: r.received ? r.message : null,
      code: r.code,
      bookingId: r.bookingId,
      used: Number(r.usageCount) > 0 || r.ticketUsed,
      expiresAt: r.expiresAt,
      expired: new Date(r.expiresAt) < new Date(),
    }));
  }

  // ---- After payment ----

  /** Who bought what, read from the entity the payment paid for. */
  private async contextFor(
    payment: Payment,
  ): Promise<(RewardContext & { userId: string; target: string }) | null> {
    if (payment.giftOrderId) return null;
    const flow = payment.webhookData as { flowType?: string } | null;
    if (flow?.flowType === 'wallet_recharge') return null;
    for (const [target, productType, sql] of PURCHASE_SOURCES) {
      const id: unknown = payment[target];
      if (typeof id !== 'string' || !id) continue;
      const [r] = await this.dataSource.query<PurchaseRow[]>(sql, [id]);
      return r
        ? {
            target,
            userId: r.userId,
            branchId: r.branchId,
            productType,
            productId: r.productId,
            quantity: Number(r.quantity) || 1,
            amount: Number(r.total ?? payment.amount),
          }
        : null;
    }
    return null;
  }

  /**
   * Grants the reward a completed payment earned. Called from every payment
   * success path (client confirm, re-confirm, webhook); idempotent per payment
   * and per purchase (a deposit and its remainder earn one reward). Never throws.
   */
  async grantForPayment(paymentId: string): Promise<RewardGrant | null> {
    try {
      const payment = await this.dataSource
        .getRepository(Payment)
        .findOne({ where: { id: paymentId } });
      if (!payment || payment.status !== PaymentStatus.COMPLETED) return null;
      if (await this.grants.exists({ where: { paymentId } })) return null;
      const ctx = await this.contextFor(payment);
      if (!ctx?.userId || !ctx.branchId) return null;
      const already: unknown[] = await this.dataSource.query(
        `SELECT 1 FROM reward_grants g JOIN payments p ON p.id = g."paymentId"
          WHERE p."${ctx.target}" = $1 LIMIT 1`,
        [payment[ctx.target as keyof Payment]],
      );
      if (already.length) return null;
      const rule = await this.findRule(ctx);
      if (!rule) return null;
      return await this.grant(
        rule,
        payment,
        ctx,
        payment.metadata?.reward as Partial<RewardChoiceDto> | undefined,
      );
    } catch (e) {
      this.logger.error(
        `Reward grant failed for payment ${paymentId}: ${String(e)}`,
      );
      return null;
    }
  }

  private async grant(
    rule: RewardRule,
    payment: Payment,
    ctx: RewardContext & { userId: string },
    wish?: Partial<RewardChoiceDto>,
  ): Promise<RewardGrant | null> {
    const giftPhone =
      wish?.choice === 'gift' && wish.phone ? toSaudiE164(wish.phone) : null;
    // A gift needs a valid number and a rule that allows gifting; else the buyer keeps it.
    const choice: RewardChoice =
      giftPhone && rule.beneficiary !== 'self' ? 'gift' : 'keep';
    const expiresAt = new Date(Date.now() + rule.validityDays * 86_400_000);

    // Claim the payment first: the unique paymentId stops a concurrent webhook/confirm.
    let grant: RewardGrant;
    try {
      grant = await this.grants.save(
        this.grants.create({
          ruleId: rule.id,
          paymentId: payment.id,
          userId: ctx.userId,
          choice,
          recipientName:
            choice === 'gift' ? oneLine(wish?.name ?? '') || null : null,
          recipientPhoneHash: giftPhone ? hashCouponPhone(giftPhone) : null,
          recipientPhoneMasked: giftPhone
            ? `${giftPhone.slice(0, 5)}•••${giftPhone.slice(-4)}`
            : null,
          message:
            choice === 'gift' ? oneLine(wish?.message ?? '') || null : null,
          expiresAt,
        }),
      );
    } catch (e) {
      if ((e as { code?: string })?.code === '23505') return null;
      throw e;
    }

    let qrToken: string | null = null;
    try {
      if (rule.rewardType === 'free' && rule.rewardProductType === 'ticket') {
        // A number without an account: an admin holds the ticket until it signs in
        // (CampaignsService.linkPhone), and the WhatsApp QR works meanwhile.
        const recipientId = grant.recipientPhoneHash
          ? ((
              await accountsByPhoneHash(
                this.dataSource.getRepository(User),
                this.encryption,
              )
            ).get(grant.recipientPhoneHash) ?? null)
          : null;
        const holder =
          choice === 'keep'
            ? ctx.userId
            : (recipientId ?? rule.createdBy ?? ctx.userId);
        const { booking, tickets } = await this.bookings.createFreeTicketForAdmin(
          rule.createdBy ?? ctx.userId,
          {
            userId: holder,
            branchId: ctx.branchId,
            durationHours: rule.ticketHours ?? 2,
            persons: 1,
            notes: `مكافأة: ${rule.name}`,
          },
          {
            notify: choice === 'keep' || !!recipientId,
            metadata: {
              rewardGrantId: grant.id,
              expiresAt: expiresAt.toISOString(),
            },
          },
        );
        grant.bookingId = booking.id;
        if (choice === 'gift') {
          qrToken = randomBytes(18).toString('base64url');
          grant.ticketId = tickets[0].id;
          grant.qrTokenHash = hashTicketToken(qrToken);
          grant.recipientUserId = recipientId;
        }
      } else {
        grant.couponId = await this.createCoupon(
          rule,
          choice,
          ctx.userId,
          giftPhone,
          expiresAt,
        );
      }
      await this.grants.save(grant);
    } catch (e) {
      // Release the claim so the next confirm/webhook retries this payment.
      await this.grants.delete(grant.id);
      throw e;
    }

    if (choice === 'gift')
      await this.sendGift(rule, grant, ctx.userId, giftPhone!, qrToken);
    return grant;
  }

  /** One-use coupon: personal (audience=user) or tied to the gift number (phone_list). */
  private async createCoupon(
    rule: RewardRule,
    choice: RewardChoice,
    userId: string,
    giftPhone: string | null,
    expiresAt: Date,
  ): Promise<string> {
    const free = rule.rewardType === 'free';
    const branchIds = rule.branchIds?.length ? rule.branchIds : null;
    return this.dataSource.transaction(async (m) => {
      const coupon = await m.save(
        m.create(Coupon, {
          code: generateCampaignCode(),
          kind: 'reward',
          discountType: rule.rewardType === 'fixed' ? 'fixed' : 'percentage',
          discountValue: free ? 100 : Number(rule.rewardValue),
          maxDiscountAmount:
            free && rule.rewardValue != null ? Number(rule.rewardValue) : null,
          usageLimit: 1,
          perUserLimit: 1,
          endsAt: expiresAt,
          isActive: true,
          productTypes: [rule.rewardProductType],
          productIds: rule.rewardProductId ? [rule.rewardProductId] : null,
          branchIds,
          branchId: branchIds?.length === 1 ? branchIds[0] : null,
          audience: choice === 'keep' ? 'user' : 'phone_list',
          targetUserId: choice === 'keep' ? userId : null,
          autoApply: true,
        }),
      );
      if (giftPhone) {
        await m.insert(CouponPhone, {
          couponId: coupon.id,
          phoneHash: hashCouponPhone(giftPhone),
        });
      }
      return coupon.id;
    });
  }

  private async sendGift(
    rule: RewardRule,
    grant: RewardGrant,
    senderId: string,
    phone: string,
    qrToken: string | null,
  ) {
    if (!rule.imageUrl && !qrToken) {
      this.logger.warn(`Reward ${rule.id} has no image; gift WhatsApp skipped`);
      return;
    }
    try {
      const base =
        this.config.get<string>('APP_BASE_URL') || 'https://kinetic-app-sa.org';
      const sender = await this.dataSource
        .getRepository(User)
        .findOne({ where: { id: senderId }, select: ['id', 'name'] });
      const [id] = await this.notifications.queueWhatsAppTemplates({
        source: 'reward',
        template: 'reward',
        recipients: [
          {
            phone,
            referenceId: grant.id,
            // A gifted ticket shows its QR, so it can be scanned from the message.
            headerImageUrl: qrToken
              ? `${base}/t/${qrToken}/qr.png`
              : rule.imageUrl!.startsWith('/')
                ? `${base}${rule.imageUrl}`
                : rule.imageUrl!,
            bodyParams: [
              oneLine(sender?.name ?? '') || 'صديقك',
              rewardLabel(rule),
              grant.message || '—',
              grant.expiresAt.toLocaleDateString('en-CA', {
                timeZone: 'Asia/Riyadh',
              }),
            ],
          },
        ],
      });
      await this.grants.update(grant.id, { whatsappMessageId: id });
      grant.whatsappMessageId = id;
    } catch (e) {
      this.logger.error(`Reward gift WhatsApp failed: ${String(e)}`);
    }
  }

  /** Admin view of who earned what. */
  grantsOf(ruleId: string) {
    return this.grants.find({
      where: { ruleId },
      order: { createdAt: 'DESC' },
      take: 500,
    });
  }
}
