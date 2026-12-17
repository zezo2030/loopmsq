import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import {
  ArrayContains,
  DataSource,
  EntityManager,
  IsNull,
  Repository,
} from 'typeorm';
import {
  Coupon,
  CouponProductType,
} from '../../database/entities/coupon.entity';
import { CouponRedemption } from '../../database/entities/coupon-redemption.entity';
import { CouponPhone } from '../../database/entities/coupon-phone.entity';
import { OfferProduct } from '../../database/entities/offer-product.entity';
import { User } from '../../database/entities/user.entity';
import { normalizePhone } from '../../utils/phone.util';
import { AdminNotificationsService } from '../admin-notifications/admin-notifications.service';
import { EncryptionService } from '../../utils/encryption.util';

export interface CouponPreviewResult {
  valid: boolean;
  reason?: string;
  discountAmount?: number;
  finalAmount?: number;
}

/** Who is buying what, used to check a coupon's targeting rules. */
export interface CouponContext {
  branchId?: string | null;
  userId?: string;
  // Unknown product (public preview) skips product scope; purchases always set it.
  productType?: CouponProductType;
  productId?: string | null;
  // The purchase being redeemed for; its own completed payment does not make
  // the buyer a returning customer.
  reference?: string;
  // Set by applicable(): an open-code campaign is offered to its list only,
  // anyone else must type the code.
  autoApplyOnly?: boolean;
}

const REASON_MESSAGES: Record<string, string> = {
  WRONG_BRANCH: 'Coupon is not valid for this branch',
  INACTIVE: 'Coupon is inactive',
  OUT_OF_SCHEDULE: 'Coupon is outside its valid window',
  MIN_ORDER_NOT_MET: 'Order amount is below the coupon minimum',
  WRONG_PRODUCT: 'Coupon is not valid for this product',
  USAGE_LIMIT_REACHED: 'Coupon usage limit reached',
  USER_LIMIT_REACHED: 'Coupon usage limit reached for this user',
  NOT_NEW_CUSTOMER: 'Coupon is for new customers only',
  NOT_NEW_SIGNUP: 'Coupon is for users who joined after the campaign',
  NOT_ELIGIBLE: 'Coupon is not available for this account',
};

export function hashCouponPhone(phone: string): string {
  return createHash('sha256').update(normalizePhone(phone)).digest('hex');
}

type CouponInput = Partial<Coupon> & { phones?: string[] };

@Injectable()
export class CouponsService {
  private readonly logger = new Logger(CouponsService.name);

  constructor(
    @InjectRepository(Coupon) private readonly repo: Repository<Coupon>,
    private readonly dataSource: DataSource,
    private readonly adminNotifications: AdminNotificationsService,
    private readonly encryption: EncryptionService,
  ) {}

  /** users.phone is encrypted at rest; fall back to the raw value for legacy rows. */
  private plainPhone(stored: string): string {
    try {
      return this.encryption.decrypt(stored) || stored;
    } catch {
      return stored;
    }
  }

  /**
   * Coupons with a null `branchId` are global (valid at every branch), so a
   * branch-scoped listing returns them alongside that branch's own coupons.
   */
  list(filter?: { branchId?: string }) {
    const b = filter?.branchId;
    const where: any = b
      ? [
          { branchId: b },
          { branchId: IsNull(), branchIds: IsNull() },
          { branchId: IsNull(), branchIds: ArrayContains([b]) },
        ]
      : {};
    return this.repo.find({ where, order: { createdAt: 'DESC' } as any });
  }

  findOne(id: string) {
    return this.repo.findOne({ where: { id } });
  }

  listCouponsByBranch(branchId: string) {
    return this.list({ branchId });
  }

  /** Reject nonsensical discount configuration before persisting. */
  private validateDiscountConfig(dto: Partial<Coupon>) {
    if (
      dto.discountType === 'percentage' &&
      dto.discountValue != null &&
      Number(dto.discountValue) > 100
    ) {
      throw new BadRequestException('Percentage discount cannot exceed 100%');
    }
    if (dto.discountValue != null && Number(dto.discountValue) < 0) {
      throw new BadRequestException('Discount value cannot be negative');
    }
  }

  /**
   * Keep branchId and branchIds in step (single branch -> branchId set, several
   * -> branchId null so only admins own it) and store empty lists as null.
   */
  private normalizeTargeting(dto: Partial<Coupon>) {
    if (dto.branchIds !== undefined) {
      const ids = [...new Set(dto.branchIds ?? [])];
      dto.branchIds = ids.length ? ids : null;
      dto.branchId = ids.length === 1 ? ids[0] : null;
    } else if (dto.branchId !== undefined) {
      dto.branchIds = dto.branchId ? [dto.branchId] : null;
    }
    if (dto.productTypes !== undefined && !dto.productTypes?.length) {
      dto.productTypes = null;
    }
    if (dto.productIds !== undefined && !dto.productIds?.length) {
      dto.productIds = null;
    }
  }

  private validateAudience(dto: Partial<Coupon>) {
    if (dto.audience === 'user' && !dto.targetUserId) {
      throw new BadRequestException('A user-only coupon needs targetUserId');
    }
  }

  /** Replace the coupon's phone list (hashed). Invalid entries are skipped. */
  private async replacePhones(couponId: string, phones: string[]) {
    const hashes = [
      ...new Set(
        phones.filter((p) => p?.trim()).map((p) => hashCouponPhone(p)),
      ),
    ];
    await this.dataSource.transaction(async (m) => {
      await m.delete(CouponPhone, { couponId });
      if (hashes.length) {
        await m.insert(
          CouponPhone,
          hashes.map((phoneHash) => ({ couponId, phoneHash })),
        );
      }
    });
  }

  async create(input: CouponInput) {
    const { phones, ...dto } = input;
    this.validateDiscountConfig(dto);
    this.validateAudience(dto);
    // No branch = the coupon is valid at every branch.
    dto.branchId = dto.branchId ?? null;
    this.normalizeTargeting(dto);
    const entity = this.repo.create(dto);
    const saved = await this.repo.save(entity);
    if (phones) await this.replacePhones(saved.id, phones);
    await this.adminNotifications.notify({
      type: 'COUPON_CREATED',
      severity: 'info',
      title: 'كوبون جديد',
      body: `${saved.code} — خصم ${saved.discountValue}${saved.discountType === 'percentage' ? '%' : ''}`,
      branchId: saved.branchId || null,
      resourceType: 'coupon',
      resourceId: saved.id,
      data: {
        code: saved.code,
        discountType: saved.discountType,
        discountValue: saved.discountValue,
      },
    });
    return saved;
  }

  async update(id: string, input: CouponInput) {
    const { phones, ...dto } = input;
    // Validate against the resulting state (merge stored values when only part
    // of a rule is being changed).
    if (
      dto.discountValue != null ||
      dto.discountType != null ||
      dto.audience != null
    ) {
      const current = await this.repo.findOne({ where: { id } });
      this.validateDiscountConfig({
        discountType: dto.discountType ?? current?.discountType,
        discountValue: dto.discountValue ?? current?.discountValue,
      });
      this.validateAudience({
        audience: dto.audience ?? current?.audience,
        targetUserId:
          dto.targetUserId !== undefined
            ? dto.targetUserId
            : current?.targetUserId,
      });
    }
    this.normalizeTargeting(dto);
    const res = await this.repo.update(id, dto as any);
    // Omitted/empty phones keep the stored list (the admin cannot read hashes back).
    if (phones?.length) await this.replacePhones(id, phones);
    return res;
  }

  async remove(id: string) {
    const found = await this.repo.findOne({ where: { id } });
    const res = await this.repo.delete(id);
    if (found) {
      await this.adminNotifications.notify({
        type: 'COUPON_DELETED',
        severity: 'warning',
        title: 'تم حذف كوبون',
        body: found.code,
        branchId: found.branchId || null,
        resourceType: 'coupon',
        resourceId: found.id,
      });
    }
    return res;
  }

  /** Compute the discount a coupon grants on `amount`, capped and floored. */
  private computeDiscount(coupon: Coupon, amount: number) {
    const raw =
      coupon.discountType === 'percentage'
        ? (amount * Number(coupon.discountValue)) / 100
        : Number(coupon.discountValue);
    let discountAmount = raw;
    if (coupon.maxDiscountAmount != null) {
      discountAmount = Math.min(
        discountAmount,
        Number(coupon.maxDiscountAmount),
      );
    }
    // Never discount more than the order, never negative.
    discountAmount = Math.max(0, Math.min(discountAmount, amount));
    const finalAmount = Math.max(0, amount - discountAmount);
    return { discountAmount, finalAmount };
  }

  /**
   * Why `coupon` cannot be used in `ctx`, or null when it can. Shared by
   * preview(), redeem() and applicable() so every path enforces the same
   * rules. `amount` undefined skips the minimum-order rule.
   */
  private async ineligibleReason(
    m: EntityManager,
    coupon: Coupon,
    amount: number | undefined,
    ctx: CouponContext,
  ): Promise<string | null> {
    const now = new Date();
    const branches = coupon.branchIds?.length
      ? coupon.branchIds
      : coupon.branchId
        ? [coupon.branchId]
        : null;
    if (branches && ctx.branchId && !branches.includes(ctx.branchId)) {
      return 'WRONG_BRANCH';
    }
    if (!coupon.isActive) return 'INACTIVE';
    if (
      (coupon.startsAt && coupon.startsAt > now) ||
      (coupon.endsAt && coupon.endsAt < now)
    ) {
      return 'OUT_OF_SCHEDULE';
    }
    if (
      coupon.minOrderAmount != null &&
      amount != null &&
      amount < Number(coupon.minOrderAmount)
    ) {
      return 'MIN_ORDER_NOT_MET';
    }
    if (ctx.productType) {
      if (
        coupon.productTypes?.length &&
        !coupon.productTypes.includes(ctx.productType)
      ) {
        return 'WRONG_PRODUCT';
      }
      if (
        coupon.productIds?.length &&
        !(ctx.productId && coupon.productIds.includes(ctx.productId))
      ) {
        return 'WRONG_PRODUCT';
      }
    }

    // Global usage limit.
    if (
      coupon.usageLimit != null &&
      Number(coupon.usageCount) >= coupon.usageLimit
    ) {
      return 'USAGE_LIMIT_REACHED';
    }
    // Per-user usage limit.
    if (coupon.perUserLimit != null && ctx.userId) {
      const userCount = await m.getRepository(CouponRedemption).count({
        where: { couponId: coupon.id, userId: ctx.userId },
      });
      if (userCount >= coupon.perUserLimit) return 'USER_LIMIT_REACHED';
    }

    switch (coupon.audience) {
      case 'new_customer':
        // A visitor (no user) counts as new.
        if (
          ctx.userId &&
          (await this.hasCompletedPayment(m, ctx.userId, ctx.reference))
        ) {
          return 'NOT_NEW_CUSTOMER';
        }
        break;
      case 'user':
        if (!ctx.userId || coupon.targetUserId !== ctx.userId) {
          return 'NOT_ELIGIBLE';
        }
        break;
      case 'phone_list': {
        const typedOpenCode = coupon.openCode && !ctx.autoApplyOnly;
        if (!ctx.userId) {
          if (!typedOpenCode) return 'NOT_ELIGIBLE';
          break;
        }
        const user = await m
          .getRepository(User)
          .findOne({ where: { id: ctx.userId }, select: ['id', 'phone'] });
        const listed = user?.phone
          ? await m.getRepository(CouponPhone).count({
              where: {
                couponId: coupon.id,
                phoneHash: hashCouponPhone(this.plainPhone(user.phone)),
              },
            })
          : 0;
        if (!listed && !typedOpenCode) return 'NOT_ELIGIBLE';
        break;
      }
    }

    // Campaign rules; a visitor passes and is checked again at purchase.
    if (coupon.campaignRule && ctx.userId) {
      if (
        coupon.campaignRule === 'first_booking' &&
        (await this.hasCompletedPayment(m, ctx.userId, ctx.reference))
      ) {
        return 'NOT_NEW_CUSTOMER';
      }
      if (
        coupon.campaignRule === 'new_signup' &&
        !(await this.joinedAfterCampaign(m, coupon, ctx.userId))
      ) {
        return 'NOT_NEW_SIGNUP';
      }
    }
    return null;
  }

  /**
   * Registered after the campaign went out, or (a listed customer who had no
   * app) signed in for the first time after it.
   */
  private async joinedAfterCampaign(
    m: EntityManager,
    coupon: Coupon,
    userId: string,
  ): Promise<boolean> {
    const since = coupon.sentAt ?? coupon.createdAt;
    const rows: unknown[] = await m.query(
      `SELECT 1 FROM users u WHERE u.id = $1 AND u."createdAt" >= $3
       UNION ALL
       SELECT 1 FROM coupon_phones cp
        WHERE cp."couponId" = $2 AND cp."userId" = $1 AND cp."linkedAt" >= $3
       LIMIT 1`,
      [userId, coupon.id, since],
    );
    return rows.length > 0;
  }

  /**
   * True when the user has any completed (or later refunded) payment, on any
   * product. Payments carry no userId, so ownership comes from the linked row.
   */
  private async hasCompletedPayment(
    m: EntityManager,
    userId: string,
    excludeReference?: string,
  ): Promise<boolean> {
    const rows: unknown[] = await m.query(
      `SELECT 1 FROM payments p
         LEFT JOIN bookings b ON b.id = p."bookingId"
         LEFT JOIN event_requests e ON e.id = p."eventRequestId"
         LEFT JOIN school_trip_requests t ON t.id = p."tripRequestId"
         LEFT JOIN offer_bookings o ON o.id = p."offerBookingId"
         LEFT JOIN subscription_purchases s ON s.id = p."subscriptionPurchaseId"
         LEFT JOIN gift_orders g ON g.id = p."giftOrderId"
        WHERE p.status IN ('completed', 'refunded', 'partially_refunded')
          AND $1::uuid IN (b."userId", e."requesterId", t."requesterId",
                           o."userId", s."userId", g."senderUserId")
          AND array_position(
                ARRAY[p."bookingId", p."eventRequestId", p."tripRequestId",
                      p."offerBookingId", p."subscriptionPurchaseId",
                      p."giftOrderId"]::text[],
                $2::text) IS NULL
        LIMIT 1`,
      [userId, excludeReference ?? ''],
    );
    return rows.length > 0;
  }

  /**
   * Validate a coupon (existence, targeting, schedule, active, and usage
   * limits) without recording anything. When `userId` is supplied, per-user
   * limits and the audience are enforced too. Returns `{ valid: false, reason }`
   * rather than throwing so existing quote/preview callers keep working.
   */
  async preview(
    code: string,
    amount: number,
    options?: CouponContext & { hallId?: string | null },
  ): Promise<CouponPreviewResult> {
    const found = await this.repo.findOne({ where: { code } });
    if (!found) {
      return { valid: false, reason: 'NOT_FOUND' };
    }
    const reason = await this.ineligibleReason(
      this.dataSource.manager,
      found,
      amount,
      await this.withRealProductType(options ?? {}),
    );
    if (reason) return { valid: false, reason };

    const { discountAmount, finalAmount } = this.computeDiscount(found, amount);
    return { valid: true, discountAmount, finalAmount };
  }

  /** The app asks about every offer as "offer"; checkout scopes ticket-based ones as "ticket". */
  private async withRealProductType<T extends CouponContext>(
    ctx: T,
  ): Promise<T> {
    if (ctx.productType !== 'offer' || !ctx.productId) return ctx;
    const offer = await this.dataSource.getRepository(OfferProduct).findOne({
      where: { id: ctx.productId },
      select: ['id', 'offerCategory'],
    });
    return offer
      ? { ...ctx, productType: offerCouponProductType(offer.offerCategory) }
      : ctx;
  }

  /**
   * The best auto-apply coupon for this purchase, or null. A visitor (no
   * userId) is treated as a new customer.
   */
  async applicable(input: CouponContext & { amount?: number }) {
    const ctx = await this.withRealProductType(input);
    const candidates = await this.repo.find({
      where: { autoApply: true, isActive: true },
    });
    let best: {
      coupon: Coupon;
      discountAmount: number;
      finalAmount: number;
    } | null = null;
    for (const coupon of candidates) {
      const reason = await this.ineligibleReason(
        this.dataSource.manager,
        coupon,
        ctx.amount,
        { ...ctx, autoApplyOnly: true },
      );
      if (reason) continue;
      // shortcut: without an amount, coupons are ranked on 100 SAR; pass amount for an exact pick.
      const priced = this.computeDiscount(coupon, ctx.amount ?? 100);
      if (!best || priced.discountAmount > best.discountAmount) {
        best = { coupon, ...priced };
      }
    }
    if (!best) return { coupon: null };
    const c = best.coupon;
    return {
      coupon: {
        code: c.code,
        kind: c.kind,
        discountType: c.discountType,
        discountValue: Number(c.discountValue),
        maxDiscountAmount:
          c.maxDiscountAmount != null ? Number(c.maxDiscountAmount) : null,
        minOrderAmount:
          c.minOrderAmount != null ? Number(c.minOrderAmount) : null,
        endsAt: c.endsAt,
      },
      discountAmount: ctx.amount != null ? best.discountAmount : null,
      finalAmount: ctx.amount != null ? best.finalAmount : null,
    };
  }

  /**
   * Atomically consume a coupon for a user. Locks the coupon row, re-validates
   * everything (schedule/active/branch/limits), records a redemption, and
   * increments usageCount. Idempotent per (coupon, reference): replaying the
   * same consumption returns the prior result without double-counting.
   *
   * Throws BadRequestException when the coupon is invalid or exhausted — call
   * it at the moment of consumption (after the user is committed to paying),
   * and the up-front `preview()` gate keeps the throw path rare.
   *
   * Pass an existing `manager` to enlist in the caller's transaction.
   */
  async redeem(
    params: {
      code: string;
      userId: string;
      amount: number;
      reference: string;
      branchId?: string;
      productType: CouponProductType;
      productId?: string | null;
    },
    manager?: EntityManager,
  ): Promise<{ discountAmount: number; finalAmount: number }> {
    const run = (m: EntityManager) => this.redeemInTx(m, params);
    return manager ? run(manager) : this.dataSource.transaction(run);
  }

  private async redeemInTx(
    manager: EntityManager,
    params: {
      code: string;
      userId: string;
      amount: number;
      reference: string;
      branchId?: string;
      productType: CouponProductType;
      productId?: string | null;
    },
  ): Promise<{ discountAmount: number; finalAmount: number }> {
    const couponRepo = manager.getRepository(Coupon);
    const redemptionRepo = manager.getRepository(CouponRedemption);
    const coupon = await couponRepo.findOne({
      where: { code: params.code },
      lock: { mode: 'pessimistic_write' },
    });
    if (!coupon) throw new BadRequestException('Invalid coupon code');

    // Idempotency: this consumption was already recorded.
    const existing = await redemptionRepo.findOne({
      where: { couponId: coupon.id, reference: params.reference },
    });
    if (existing) {
      return {
        discountAmount: Number(existing.discountAmount),
        finalAmount: Math.max(
          0,
          Number(params.amount) - Number(existing.discountAmount),
        ),
      };
    }

    const reason = await this.ineligibleReason(
      manager,
      coupon,
      Number(params.amount),
      {
        branchId: params.branchId,
        userId: params.userId,
        productType: params.productType,
        productId: params.productId,
        reference: params.reference,
      },
    );
    if (reason) {
      throw new BadRequestException(
        REASON_MESSAGES[reason] ?? 'Invalid coupon',
      );
    }

    const { discountAmount, finalAmount } = this.computeDiscount(
      coupon,
      Number(params.amount),
    );

    const redemption = redemptionRepo.create({
      couponId: coupon.id,
      userId: params.userId,
      reference: params.reference,
      code: coupon.code,
      orderAmount: Number(params.amount),
      discountAmount,
    });
    await redemptionRepo.save(redemption);

    coupon.usageCount = Number(coupon.usageCount) + 1;
    await couponRepo.save(coupon);

    return { discountAmount, finalAmount };
  }

  /**
   * Best-effort redemption recording for flows where the coupon was already
   * validated and the user has paid. Never throws — a recording failure must
   * not break a completed purchase; the up-front preview() gate is the real
   * enforcement point. Returns true if a redemption was recorded/confirmed.
   */
  async tryRedeem(params: {
    code?: string | null;
    userId: string;
    amount: number;
    reference: string;
    branchId?: string;
    productType: CouponProductType;
    productId?: string | null;
  }): Promise<boolean> {
    if (!params.code || !params.code.trim()) return false;
    try {
      await this.redeem({
        code: params.code.trim(),
        userId: params.userId,
        amount: Number(params.amount),
        reference: params.reference,
        branchId: params.branchId,
        productType: params.productType,
        productId: params.productId,
      });
      return true;
    } catch (e: any) {
      this.logger.warn(
        `Coupon redemption recording failed (code=${params.code}, ref=${params.reference}): ${e?.message || e}`,
      );
      return false;
    }
  }
}

/** Ticket-based offers are "ticket" for coupon scope; the rest are "offer". */
export function offerCouponProductType(
  offerCategory: string | null | undefined,
): CouponProductType {
  return offerCategory === 'ticket_based' ? 'ticket' : 'offer';
}
