import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, MoreThan } from 'typeorm';
import {
  SubscriptionPurchase,
  SubscriptionPurchasePaymentStatus,
  SubscriptionPurchaseStatus,
} from '../../database/entities/subscription-purchase.entity';
import { SubscriptionUsageLog } from '../../database/entities/subscription-usage-log.entity';
import {
  SubscriptionPlan,
  SubscriptionUsageMode,
} from '../../database/entities/subscription-plan.entity';
import { Payment, PaymentStatus } from '../../database/entities/payment.entity';
import { QRCodeService } from '../../utils/qr-code.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SubscriptionQuoteDto } from './dto/subscription-quote.dto';
import {
  CreateSubscriptionPurchaseOptions,
  CreateSubscriptionPurchasePayload,
} from './dto/create-subscription-purchase.dto';
import { AdminCreateFreeSubscriptionDto } from './dto/admin-create-free-subscription.dto';
import { DeductHoursDto } from './dto/deduct-hours.dto';
import { User } from '../../database/entities/user.entity';
import { CloudinaryService } from '../../utils/cloudinary.service';
import { CouponsService } from '../coupons/coupons.service';
import type { CouponProductType } from '../../database/entities/coupon.entity';
import { EncryptionService } from '../../utils/encryption.util';
import {
  qrAllowsBranch,
  qrBranchLabel,
} from '../../common/utils/qr-scope.util';

type PurchaseListFilters = {
  status?: SubscriptionPurchaseStatus;
  paymentStatus?: SubscriptionPurchasePaymentStatus;
  branchId?: string;
  from?: string;
  to?: string;
  search?: string;
};

@Injectable()
export class SubscriptionPurchasesService {
  private readonly logger = new Logger(SubscriptionPurchasesService.name);

  constructor(
    @InjectRepository(SubscriptionPurchase)
    private readonly purchaseRepo: Repository<SubscriptionPurchase>,
    @InjectRepository(SubscriptionUsageLog)
    private readonly usageLogRepo: Repository<SubscriptionUsageLog>,
    @InjectRepository(SubscriptionPlan)
    private readonly planRepo: Repository<SubscriptionPlan>,
    @InjectRepository(Payment)
    private readonly paymentRepo: Repository<Payment>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly qrCodeService: QRCodeService,
    private readonly notificationsService: NotificationsService,
    private readonly cloudinaryService: CloudinaryService,
    private readonly dataSource: DataSource,
    private readonly couponsService: CouponsService,
    private readonly encryptionService: EncryptionService,
  ) {}

  private decryptPhone(phone?: string | null): string {
    if (!phone) return '';
    try {
      return this.encryptionService.decrypt(phone);
    } catch {
      return phone;
    }
  }

  /**
   * Validates a coupon code against [amount] and returns the discount.
   * Throws if the coupon is provided but invalid/expired.
   */
  private async resolveCouponDiscount(
    couponCode: string | undefined | null,
    amount: number,
    branchId?: string | null,
    userId?: string,
    product?: { productType: CouponProductType; productId?: string | null },
  ): Promise<{ discount: number; finalAmount: number }> {
    if (!couponCode || !couponCode.trim() || amount <= 0) {
      return { discount: 0, finalAmount: amount };
    }
    const preview = await this.couponsService.preview(couponCode.trim(), amount, {
      branchId: branchId || undefined,
      userId,
      ...product,
    });
    if (!preview.valid) {
      throw new BadRequestException('Invalid or expired coupon code');
    }
    const discount = Number(preview.discountAmount ?? 0);
    return {
      discount,
      finalAmount: Number(preview.finalAmount ?? Math.max(0, amount - discount)),
    };
  }

  async uploadHolderPhoto(file: Express.Multer.File) {
    if (!file.mimetype?.startsWith('image/')) {
      throw new BadRequestException('Subscription holder photo must be an image');
    }

    const imageUrl = await this.cloudinaryService.uploadImage(
      file,
      'subscription-holders',
    );

    return { imageUrl };
  }

  /**
   * Same plan + branch with an unpaid checkout: reuse payment row instead of duplicating purchases.
   */
  private async findResumablePendingCheckout(
    userId: string,
    branchId: string,
    subscriptionPlanId: string,
    holderName: string,
    loyaltyStatus: { isEligibleForFreePurchase: boolean },
  ): Promise<{ purchase: SubscriptionPurchase; payment: Payment } | null> {
    if (loyaltyStatus.isEligibleForFreePurchase) {
      return null;
    }
    const legacy = await this.purchaseRepo.findOne({
      where: {
        userId,
        branchId,
        subscriptionPlanId,
        holderName,
        status: SubscriptionPurchaseStatus.ACTIVE,
        paymentStatus: SubscriptionPurchasePaymentStatus.PENDING,
      },
      order: { createdAt: 'DESC' },
    });
    const pending = await this.purchaseRepo.findOne({
      where: {
        userId,
        branchId,
        subscriptionPlanId,
        holderName,
        status: SubscriptionPurchaseStatus.PENDING_PAYMENT,
      },
      order: { createdAt: 'DESC' },
    });
    const purchase = pending ?? legacy;
    if (!purchase) {
      return null;
    }
    const payment = await this.paymentRepo.findOne({
      where: {
        subscriptionPurchaseId: purchase.id,
        status: PaymentStatus.PENDING,
      },
      order: { createdAt: 'DESC' },
    });
    if (!payment) {
      return null;
    }
    return { purchase, payment };
  }

  /**
   * Calculate pricing for a subscription purchase before payment.
   */
  async getQuote(userId: string, dto: SubscriptionQuoteDto) {
    const plan = await this.findActivePlan(dto.subscriptionPlanId);
    const loyaltyStatus = await this.getSixthPurchaseLoyaltyStatus(
      userId,
      plan.branchId,
      plan.id,
    );

    const grossPrice = loyaltyStatus.isEligibleForFreePurchase
      ? 0
      : Number(plan.price);
    const { discount: couponDiscount, finalAmount: totalPrice } =
      await this.resolveCouponDiscount(
        dto.couponCode,
        grossPrice,
        plan.branchId,
        userId,
        { productType: 'subscription', productId: plan.id },
      );

    return {
      subscriptionPlanId: plan.id,
      planTitle: plan.title,
      totalPrice,
      couponCode: dto.couponCode?.trim() || null,
      couponDiscount,
      currency: plan.currency || 'SAR',
      usageMode: plan.usageMode,
      totalHours: plan.totalHours != null ? Number(plan.totalHours) : null,
      dailyHoursLimit:
        plan.dailyHoursLimit != null ? Number(plan.dailyHoursLimit) : null,
      durationMonths: plan.durationMonths,
      mealItems: plan.mealItems || [],
      termsAndConditions: plan.termsAndConditions || null,
      loyalty: loyaltyStatus,
    };
  }

  private addCalendarMonths(baseDate: Date, months: number): Date {
    const result = new Date(baseDate);
    const originalDay = result.getDate();

    result.setMonth(result.getMonth() + months);

    if (result.getDate() !== originalDay) {
      result.setDate(0);
    }

    return result;
  }

  private isValidUsageMode(value: unknown): value is SubscriptionUsageMode {
    return (
      value === SubscriptionUsageMode.FLEXIBLE_TOTAL_HOURS ||
      value === SubscriptionUsageMode.DAILY_LIMITED ||
      value === SubscriptionUsageMode.DAILY_UNLIMITED
    );
  }

  /**
   * Resolve purchase usage mode defensively so legacy snapshots do not regress
   * unlimited daily subscriptions into limited/hour-based behavior.
   */
  private resolvePurchaseUsageMode(
    purchase: SubscriptionPurchase,
  ): SubscriptionUsageMode {
    const hasUnlimitedShape =
      purchase.totalHours == null &&
      purchase.dailyHoursLimit == null &&
      purchase.remainingHours == null;

    if (hasUnlimitedShape) {
      return SubscriptionUsageMode.DAILY_UNLIMITED;
    }

    const snapshotMode = purchase.planSnapshot?.usageMode;
    if (this.isValidUsageMode(snapshotMode)) {
      return snapshotMode;
    }

    const planMode = purchase.subscriptionPlan?.usageMode;
    if (this.isValidUsageMode(planMode)) {
      return planMode;
    }

    const hasTotalHours = purchase.totalHours != null;
    const hasDailyLimit = purchase.dailyHoursLimit != null;

    if (hasDailyLimit) {
      return SubscriptionUsageMode.DAILY_LIMITED;
    }

    return SubscriptionUsageMode.FLEXIBLE_TOTAL_HOURS;
  }

  /**
   * Create a subscription purchase and initiate payment.
   */
  async createPurchase(
    userId: string,
    dto: CreateSubscriptionPurchasePayload,
    options?: CreateSubscriptionPurchaseOptions,
  ) {
    const allowMissingHolderImage = options?.allowMissingHolderImage === true;
    const plan = await this.findActivePlan(dto.subscriptionPlanId);
    if (!dto.acceptedTerms) {
      throw new BadRequestException(
        'Subscription terms and conditions must be accepted',
      );
    }
    if (!allowMissingHolderImage && !dto.holderImageUrl?.trim()) {
      throw new BadRequestException('Subscription holder photo is required');
    }

    const trimmedHolder = dto.holderImageUrl?.trim();
    const trimmedHolderName = dto.holderName?.trim();
    if (!trimmedHolderName && !allowMissingHolderImage) {
      throw new BadRequestException('Subscription holder name is required');
    }
    const holderName = trimmedHolderName || 'Gift recipient';

    const forceFree = options?.forceFree === true;
    if (
      !forceFree &&
      !plan.allowStacking &&
      (await this.findLiveActive(userId, plan.branchId, holderName)).length
    ) {
      throw new ConflictException({
        code: 'ACTIVE_SUBSCRIPTION_EXISTS',
        message:
          'This holder already has an active subscription in this branch',
      });
    }
    const loyaltyStatus = await this.getSixthPurchaseLoyaltyStatus(
      userId,
      plan.branchId,
      plan.id,
    );
    const grossPrice =
      forceFree || loyaltyStatus.isEligibleForFreePurchase ? 0 : Number(plan.price);
    // Admin free grants bypass coupons entirely and are always zero-priced.
    const { finalAmount: totalPrice } = forceFree
      ? { finalAmount: 0 }
      : await this.resolveCouponDiscount(
          dto.couponCode,
          grossPrice,
          plan.branchId,
          userId,
          { productType: 'subscription', productId: plan.id },
        );

    // Admin free grants always create a fresh activated purchase; never reuse a
    // user-initiated pending checkout.
    const resumable = forceFree
      ? null
      : await this.findResumablePendingCheckout(
          userId,
          plan.branchId,
          plan.id,
          holderName,
          loyaltyStatus,
        );
    if (resumable) {
      const { purchase: rp, payment: pay } = resumable;
      if (rp.holderName !== holderName) {
        rp.holderName = holderName;
        await this.purchaseRepo.save(rp);
      }
      // Keep the pending payment in sync with the (possibly coupon-discounted) total.
      if (Number(pay.amount) !== totalPrice) {
        pay.amount = totalPrice as any;
        await this.paymentRepo.save(pay);
      }
      if (!allowMissingHolderImage) {
        const nextHolderImageUrl = trimmedHolder!;
        if (rp.holderImageUrl !== nextHolderImageUrl) {
          rp.holderImageUrl = nextHolderImageUrl;
          await this.purchaseRepo.save(rp);
        }
      } else if (trimmedHolder) {
        if (rp.holderImageUrl !== trimmedHolder) {
          rp.holderImageUrl = trimmedHolder;
          await this.purchaseRepo.save(rp);
        }
      }
      this.logger.log(
        `Resuming pending subscription checkout ${rp.id} for user ${userId}`,
      );
      return {
        id: rp.id,
        paymentId: pay.id,
        paymentUrl: `/pay/${pay.id}`,
        totalPrice,
        currency: plan.currency || 'SAR',
        paymentRequired: totalPrice > 0,
        isFreePurchase: totalPrice === 0,
        loyalty: loyaltyStatus,
      };
    }

    const totalHours = plan.totalHours != null ? Number(plan.totalHours) : null;
    const dailyHoursLimit =
      plan.dailyHoursLimit != null ? Number(plan.dailyHoursLimit) : null;
    const provisionalStartedAt = options?.startedAt ?? new Date();
    const provisionalEndsAt =
      options?.endsAt ??
      this.addCalendarMonths(provisionalStartedAt, plan.durationMonths);
    const provisionalQrToken = this.qrCodeService.generateSubscriptionToken(
      `pending-${userId}-${Date.now()}`,
    );
    const provisionalQrTokenHash =
      this.qrCodeService.hashToken(provisionalQrToken);

    // Create plan snapshot
    const planSnapshot = {
      id: plan.id,
      title: plan.title,
      description: plan.description,
      imageUrl: plan.imageUrl,
      price: Number(plan.price),
      currency: plan.currency,
      totalHours,
      dailyHoursLimit,
      usageMode: plan.usageMode,
      durationType: plan.durationType,
      durationMonths: plan.durationMonths,
      mealItems: plan.mealItems || [],
      qrBranchIds: plan.qrBranchIds ?? null,
      termsAndConditions: plan.termsAndConditions || null,
    };

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Create purchase
      const purchase = queryRunner.manager.create(SubscriptionPurchase, {
        userId,
        branchId: plan.branchId,
        subscriptionPlanId: plan.id,
        planSnapshot,
        totalHours,
        remainingHours:
          plan.usageMode === SubscriptionUsageMode.DAILY_UNLIMITED
            ? null
            : totalHours,
        dailyHoursLimit,
        startedAt: provisionalStartedAt,
        endsAt: provisionalEndsAt,
        qrTokenHash: provisionalQrTokenHash,
        holderName,
        holderImageUrl: allowMissingHolderImage
          ? trimmedHolder || null
          : trimmedHolder!,
        paymentStatus: 'pending' as any,
        status:
          totalPrice > 0
            ? SubscriptionPurchaseStatus.PENDING_PAYMENT
            : SubscriptionPurchaseStatus.ACTIVE,
        metadata: {
          acceptedTerms: true,
          acceptedTermsAt: new Date().toISOString(),
          termsAndConditions: plan.termsAndConditions || null,
          // Admin free grants stay neutral to loyalty (not a counted "reward").
          loyaltyRewardApplied:
            !forceFree && loyaltyStatus.isEligibleForFreePurchase,
          ...(forceFree
            ? {
                adminFreeGrant: true,
                grantedByAdminId: options?.grantedByAdminId ?? null,
                grantNote: options?.grantNote?.trim() || null,
                grantedAt: new Date().toISOString(),
                grantedStartedAt: provisionalStartedAt.toISOString(),
                grantedEndsAt: provisionalEndsAt.toISOString(),
              }
            : {}),
        },
      });

      const savedPurchase = await queryRunner.manager.save(
        SubscriptionPurchase,
        purchase,
      );

      // Create payment record
      const payment = queryRunner.manager.create(Payment, {
        subscriptionPurchaseId: savedPurchase.id,
        amount: totalPrice,
        currency: plan.currency || 'SAR',
        status: PaymentStatus.PENDING,
        method: 'credit_card' as any,
      });

      const savedPayment = await queryRunner.manager.save(Payment, payment);

      await queryRunner.commitTransaction();

      // Record coupon redemption (best-effort, idempotent on purchase id).
      // Skipped for admin free grants which never carry a coupon.
      if (!forceFree) {
        await this.couponsService.tryRedeem({
          code: dto.couponCode,
          userId,
          amount: grossPrice,
          reference: savedPurchase.id,
          branchId: plan.branchId || undefined,
          productType: 'subscription',
          productId: plan.id,
        });
      }

      if (totalPrice === 0) {
        savedPayment.status = PaymentStatus.COMPLETED;
        savedPayment.paidAt = new Date();
        await this.paymentRepo.save(savedPayment);
        await this.confirmPayment(savedPurchase.id);
      }

      this.logger.log(
        `Subscription purchase created: ${savedPurchase.id} for user ${userId}, payment: ${savedPayment.id}`,
      );

      return {
        id: savedPurchase.id,
        paymentId: savedPayment.id,
        paymentUrl: `/pay/${savedPayment.id}`,
        totalPrice,
        currency: plan.currency || 'SAR',
        paymentRequired: totalPrice > 0,
        isFreePurchase: totalPrice === 0,
        loyalty: loyaltyStatus,
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      this.logger.error(
        `Failed to create subscription purchase: ${error.message}`,
        error.stack,
      );
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Called by PaymentsService after payment is confirmed.
   * Idempotent: safe to call multiple times - skips if subscription already activated.
   */
  async confirmPayment(purchaseId: string) {
    const purchase = await this.purchaseRepo.findOne({
      where: { id: purchaseId },
    });

    if (!purchase) {
      throw new NotFoundException('Subscription purchase not found');
    }

    const existingRawToken = purchase.metadata?.qrData;

    if (
      purchase.paymentStatus === 'completed' &&
      purchase.qrTokenHash &&
      existingRawToken
    ) {
      this.logger.warn(`Purchase ${purchaseId} already confirmed`);
      return;
    }

    const plan = await this.planRepo.findOne({
      where: { id: purchase.subscriptionPlanId },
    });

    if (!plan) {
      throw new NotFoundException('Subscription plan not found');
    }

    const isAdminFreeGrant = purchase.metadata?.adminFreeGrant === true;
    // Queue behind the holder's running subscription instead of overlapping it.
    const schedule =
      !isAdminFreeGrant &&
      plan.allowStacking &&
      (
        await this.findLiveActive(
          purchase.userId,
          purchase.branchId,
          purchase.holderName,
          purchase.id,
        )
      ).length > 0;

    if (purchase.qrTokenHash && existingRawToken) {
      this.logger.log(
        `Purchase ${purchaseId} already has QR token - ensuring consistency`,
      );
      purchase.paymentStatus = 'completed' as any;
      purchase.status = schedule
        ? SubscriptionPurchaseStatus.SCHEDULED
        : SubscriptionPurchaseStatus.ACTIVE;
      if (schedule) {
        purchase.startedAt = null;
        purchase.endsAt = null;
      }
      await this.purchaseRepo.save(purchase);
      return;
    }

    const now = new Date();
    // Admin grants may carry an explicit validity window; paid purchases start
    // when payment is confirmed and follow the plan duration.
    const grantedStart = purchase.metadata?.grantedStartedAt;
    const grantedEnd = purchase.metadata?.grantedEndsAt;
    const startedAt =
      isAdminFreeGrant && grantedStart ? new Date(grantedStart) : now;
    const endsAt =
      isAdminFreeGrant && grantedEnd
        ? new Date(grantedEnd)
        : this.addCalendarMonths(startedAt, plan.durationMonths);

    const rawToken = this.qrCodeService.generateSubscriptionToken(purchase.id);
    const qrTokenHash = this.qrCodeService.hashToken(rawToken);

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      purchase.paymentStatus = 'completed' as any;
      purchase.status = schedule
        ? SubscriptionPurchaseStatus.SCHEDULED
        : SubscriptionPurchaseStatus.ACTIVE;
      purchase.startedAt = schedule ? null : startedAt;
      purchase.endsAt = schedule ? null : endsAt;
      purchase.qrTokenHash = qrTokenHash;

      await queryRunner.manager.save(SubscriptionPurchase, purchase);

      purchase.metadata = {
        ...(purchase.metadata || {}),
        qrData: rawToken,
      };
      await queryRunner.manager.save(SubscriptionPurchase, purchase);

      await queryRunner.commitTransaction();

      this.logger.log(
        `Subscription purchase ${purchaseId} confirmed${schedule ? ' (scheduled)' : ''}`,
      );

      await this.notificationsService.enqueue({
        type: 'SUBSCRIPTION_PURCHASE_SUCCESS',
        to: { userId: purchase.userId },
        data: {
          purchaseId,
          planTitle: plan.title,
          totalHours:
            plan.totalHours != null ? Number(plan.totalHours) : 'Unlimited',
        },
        channels: ['push'],
        lang: 'ar',
      });
    } catch (error) {
      await queryRunner.rollbackTransaction();
      this.logger.error(
        `Failed to confirm subscription purchase: ${error.message}`,
        error.stack,
      );
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Manually override a subscription purchase payment status from the admin
   * dashboard. Marking as completed activates the subscription (QR + notify)
   * via confirmPayment; marking as failed/pending only flips the flag.
   * Related Payment rows are kept in sync, and the change is recorded in
   * metadata for audit.
   */
  async adminUpdatePaymentStatus(
    purchaseId: string,
    newStatus: SubscriptionPurchasePaymentStatus,
    adminUserId?: string,
  ) {
    const purchase = await this.purchaseRepo.findOne({
      where: { id: purchaseId },
    });

    if (!purchase) {
      throw new NotFoundException('Subscription purchase not found');
    }

    const previousStatus = purchase.paymentStatus;

    const recordAudit = async () => {
      const fresh = await this.purchaseRepo.findOne({
        where: { id: purchaseId },
      });
      if (!fresh) return;
      fresh.metadata = {
        ...(fresh.metadata || {}),
        manualPaymentStatusUpdate: {
          from: previousStatus,
          to: newStatus,
          adminUserId: adminUserId || null,
          at: new Date().toISOString(),
        },
      };
      await this.purchaseRepo.save(fresh);
    };

    if (newStatus === SubscriptionPurchasePaymentStatus.COMPLETED) {
      // Keep the related payment rows consistent, then run the normal
      // activation path (idempotent) so the user gets an active subscription.
      await this.paymentRepo.update(
        { subscriptionPurchaseId: purchaseId, status: PaymentStatus.PENDING },
        { status: PaymentStatus.COMPLETED },
      );
      await this.confirmPayment(purchaseId);
      await recordAudit();
    } else {
      // Marking failed/pending: flip the flag and sync payment rows. A failed
      // payment cancels the subscription so it stops counting as active.
      purchase.paymentStatus = newStatus;
      if (newStatus === SubscriptionPurchasePaymentStatus.FAILED) {
        purchase.status = SubscriptionPurchaseStatus.CANCELLED;
      }
      await this.purchaseRepo.save(purchase);

      const targetPaymentStatus =
        newStatus === SubscriptionPurchasePaymentStatus.FAILED
          ? PaymentStatus.FAILED
          : PaymentStatus.PENDING;
      await this.paymentRepo.update(
        { subscriptionPurchaseId: purchaseId, status: PaymentStatus.COMPLETED },
        { status: targetPaymentStatus },
      );
      await recordAudit();
    }

    this.logger.log(
      `Admin ${adminUserId || 'unknown'} set payment status of purchase ${purchaseId}: ${previousStatus} -> ${newStatus}`,
    );

    const updated = await this.purchaseRepo.findOne({
      where: { id: purchaseId },
    });
    return {
      id: purchaseId,
      paymentStatus: updated?.paymentStatus ?? newStatus,
      status: updated?.status,
    };
  }

  /**
   * Admin-issued free subscription grant for a specific customer. Reuses the
   * normal purchase flow with a forced zero price, so the subscription is
   * activated immediately (QR + notification) without any payment, and stays
   * neutral to the user's loyalty accounting.
   */
  async adminCreateFreePurchase(
    dto: AdminCreateFreeSubscriptionDto,
    adminUserId: string,
  ) {
    const user = await this.userRepo.findOne({ where: { id: dto.userId } });
    if (!user) {
      throw new NotFoundException('Target user not found');
    }

    const startedAt = dto.startedAt ? new Date(dto.startedAt) : new Date();
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : undefined;
    if (endsAt && endsAt <= startedAt) {
      throw new BadRequestException('Subscription end date must be after start date');
    }

    const result = await this.createPurchase(
      dto.userId,
      {
        subscriptionPlanId: dto.subscriptionPlanId,
        acceptedTerms: true,
        holderName: dto.holderName,
        holderImageUrl: dto.holderImageUrl,
      },
      {
        allowMissingHolderImage: true,
        forceFree: true,
        grantedByAdminId: adminUserId,
        grantNote: dto.note,
        startedAt,
        endsAt,
      },
    );

    this.logger.log(
      `Admin ${adminUserId} granted free subscription ${result.id} (plan ${dto.subscriptionPlanId}) to user ${dto.userId}`,
    );

    return result;
  }

  /**
   * Get paginated user subscriptions.
   */
  async findUserPurchases(
    userId: string,
    page: number = 1,
    limit: number = 10,
    status?: SubscriptionPurchaseStatus,
  ) {
    await this.activateDueScheduled(userId);

    const qb = this.purchaseRepo
      .createQueryBuilder('purchase')
      .where('purchase.userId = :userId', { userId });

    if (status) {
      qb.andWhere('purchase.status = :status', { status });
    } else {
      qb.andWhere('purchase.status != :excludePendingPayment', {
        excludePendingPayment: SubscriptionPurchaseStatus.PENDING_PAYMENT,
      });
    }

    qb.orderBy('purchase.createdAt', 'DESC');

    const [items, total] = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    for (const item of items) {
      await this.checkAndUpdateExpired(item);
    }

    return {
      subscriptions: items,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  async findAdminPurchases(
    page: number = 1,
    limit: number = 20,
    filters: PurchaseListFilters = {},
  ) {
    return this.findPurchasesList(page, limit, filters);
  }

  async findBranchPurchases(
    branchId: string,
    page: number = 1,
    limit: number = 20,
    filters: Omit<PurchaseListFilters, 'branchId'> = {},
  ) {
    return this.findPurchasesList(page, limit, { ...filters, branchId });
  }

  /**
   * Ensure an activated purchase has a scannable QR token persisted in
   * metadata.qrData. Healed/legacy rows may have qrTokenHash without the
   * raw token — regenerate and replace the hash in that case.
   */
  private async ensureSubscriptionQrData(
    purchase: SubscriptionPurchase,
  ): Promise<string | null> {
    const existing = purchase.metadata?.qrData;
    if (existing) return existing;

    if (
      purchase.paymentStatus !== SubscriptionPurchasePaymentStatus.COMPLETED
    ) {
      return null;
    }

    const rawToken = this.qrCodeService.generateSubscriptionToken(purchase.id);
    const qrTokenHash = this.qrCodeService.hashToken(rawToken);

    purchase.qrTokenHash = qrTokenHash;
    purchase.metadata = {
      ...(purchase.metadata || {}),
      qrData: rawToken,
      qrDataBackfilledAt: new Date().toISOString(),
    };
    await this.purchaseRepo.save(purchase);

    this.logger.log(
      `Backfilled missing subscription QR token for purchase ${purchase.id}`,
    );

    return rawToken;
  }

  /**
   * Get subscription purchase details (owner only).
   */
  async findPurchaseById(purchaseId: string, userId: string) {
    const purchase = await this.purchaseRepo.findOne({
      where: { id: purchaseId, userId },
    });

    if (!purchase) {
      throw new NotFoundException('Subscription purchase not found');
    }

    // Lazy expiration check
    await this.checkAndUpdateExpired(purchase);

    const qrData = await this.ensureSubscriptionQrData(purchase);

    return {
      ...purchase,
      qrData: qrData || '',
    };
  }

  async findPurchaseForAdmin(purchaseId: string) {
    return this.findPurchaseDetail(purchaseId);
  }

  async findPurchaseForBranch(purchaseId: string, branchId: string) {
    return this.findPurchaseDetail(purchaseId, branchId);
  }

  private async assertStaffSubscriptionBranch(
    staffId: string,
    purchase: SubscriptionPurchase,
  ): Promise<string> {
    const staff = await this.userRepo.findOne({ where: { id: staffId } });

    // A subscription works at the branch it was bought at, plus the plan's QR
    // scope as it stood at purchase, regardless of usage mode.
    const scope = purchase.planSnapshot?.qrBranchIds;
    if (
      !staff?.branchId ||
      !qrAllowsBranch(scope, purchase.branchId, staff.branchId)
    ) {
      const ticketBranchName = await qrBranchLabel(
        this.dataSource.manager,
        scope,
        purchase.branch,
      );
      this.logger.warn(
        `Subscription BRANCH_MISMATCH: staffId=${staffId}, staffBranch=${staff?.branchId || 'none'}, purchaseId=${purchase.id}, purchaseBranch=${purchase.branchId}, resolvedUsageMode=${this.resolvePurchaseUsageMode(purchase)}, snapshotUsageMode=${purchase.planSnapshot?.usageMode ?? 'none'}`,
      );
      throw new HttpException(
        {
          errorCode: 'BRANCH_MISMATCH',
          ticketBranchName,
        },
        HttpStatus.FORBIDDEN,
      );
    }
    return staff.branchId;
  }

  /**
   * Find subscription by QR token hash (for staff scan).
   */
  async findByToken(token: string, staffId: string) {
    const trimmed = token.trim();
    const normalized = trimmed.startsWith('SP:') ? trimmed : `SP:${trimmed}`;
    const qrTokenHash = this.qrCodeService.hashToken(normalized);

    const purchase = await this.purchaseRepo.findOne({
      where: { qrTokenHash },
      relations: ['subscriptionPlan', 'user', 'branch'],
    });

    if (!purchase) {
      throw new NotFoundException('Subscription not found');
    }

    await this.assertStaffSubscriptionBranch(staffId, purchase);

    if (
      purchase.paymentStatus !== SubscriptionPurchasePaymentStatus.COMPLETED
    ) {
      throw new BadRequestException('Subscription payment is not completed');
    }

    // Lazy expiration check
    await this.checkAndUpdateExpired(purchase);

    // Scanning a waiting subscription starts it now.
    const activatedFromSchedule =
      purchase.status === SubscriptionPurchaseStatus.SCHEDULED &&
      (await this.activateScheduled(purchase)) != null;

    // Calculate daily usage
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const dailyUsedResult = await this.usageLogRepo
      .createQueryBuilder('log')
      .select('SUM(log.deductedHours)', 'sum')
      .where('log.subscriptionPurchaseId = :purchaseId', {
        purchaseId: purchase.id,
      })
      .andWhere('log.createdAt >= :today', { today })
      .getRawOne();

    const dailyUsedToday = Number(dailyUsedResult?.sum || 0);
    const usageMode = this.resolvePurchaseUsageMode(purchase);
    const dailyRemainingToday =
      usageMode !== SubscriptionUsageMode.DAILY_UNLIMITED &&
        purchase.dailyHoursLimit != null
        ? Number(purchase.dailyHoursLimit) - dailyUsedToday
        : null;

    return {
      holderName: purchase.holderName,
      customerName: purchase.holderName || purchase.user?.name || 'User',
      holderImageUrl: purchase.holderImageUrl,
      activatedFromSchedule,
      subscription: {
        id: purchase.id,
        holderName: purchase.holderName,
        customerName: purchase.holderName || purchase.user?.name || 'User',
        status: purchase.status,
        totalHours: purchase.totalHours,
        remainingHours: purchase.remainingHours,
        dailyHoursLimit: purchase.dailyHoursLimit,
        dailyUsedToday,
        dailyRemainingToday,
        usageMode,
        canDeductHours: true,
        startedAt: purchase.startedAt,
        endsAt: purchase.endsAt,
      },
      plan: {
        title: purchase.subscriptionPlan?.title,
        imageUrl: purchase.subscriptionPlan?.imageUrl,
        mealItems:
          purchase.planSnapshot?.mealItems ||
          purchase.subscriptionPlan?.mealItems ||
          [],
      },
      user: {
        id: purchase.userId,
        name: purchase.holderName || purchase.user?.name || 'User',
        phone: this.decryptPhone(purchase.user?.phone),
        imageUrl: purchase.holderImageUrl,
      },
      branch: {
        id: purchase.branchId,
        name: purchase.branch?.name_ar || purchase.branch?.name_en || 'Branch',
      },
    };
  }

  /**
   * Deduct hours from a subscription (staff action).
   */
  async deductHours(dto: DeductHoursDto, staffId: string) {
    const purchase = await this.purchaseRepo.findOne({
      where: { id: dto.subscriptionPurchaseId },
      relations: ['branch', 'subscriptionPlan'],
    });

    if (!purchase) {
      throw new NotFoundException('Subscription not found');
    }

    const staffBranchId = await this.assertStaffSubscriptionBranch(
      staffId,
      purchase,
    );

    if (
      purchase.paymentStatus !== SubscriptionPurchasePaymentStatus.COMPLETED
    ) {
      throw new BadRequestException('Subscription payment is not completed');
    }

    // Check status
    if (purchase.status !== SubscriptionPurchaseStatus.ACTIVE) {
      throw new BadRequestException(
        `Subscription is ${purchase.status}, cannot deduct hours`,
      );
    }

    // Check expiration
    if (purchase.endsAt && new Date() > purchase.endsAt) {
      throw new BadRequestException('Subscription has expired');
    }

    // Validate hours
    const hours = Number(dto.hours);
    if (hours <= 0 || hours % 0.5 !== 0) {
      throw new BadRequestException('Hours must be a positive multiple of 0.5');
    }

    const usageMode = this.resolvePurchaseUsageMode(purchase);

    if (
      usageMode !== SubscriptionUsageMode.DAILY_UNLIMITED &&
      hours > Number(purchase.remainingHours || 0)
    ) {
      throw new BadRequestException('Hours exceed remaining hours');
    }

    // Calculate daily usage
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const dailyUsedResult = await this.usageLogRepo
      .createQueryBuilder('log')
      .select('SUM(log.deductedHours)', 'sum')
      .where('log.subscriptionPurchaseId = :purchaseId', {
        purchaseId: purchase.id,
      })
      .andWhere('log.createdAt >= :today', { today })
      .getRawOne();

    const dailyUsedToday = Number(dailyUsedResult?.sum || 0);
    const dailyRemainingToday =
      purchase.dailyHoursLimit != null
        ? Number(purchase.dailyHoursLimit) - dailyUsedToday
        : null;

    if (dailyRemainingToday != null && hours > dailyRemainingToday) {
      throw new BadRequestException(
        `Hours exceed daily limit. Remaining today: ${dailyRemainingToday}`,
      );
    }

    const remainingHoursBefore = Number(purchase.remainingHours || 0);
    const remainingHoursAfter =
      usageMode === SubscriptionUsageMode.DAILY_UNLIMITED
        ? remainingHoursBefore
        : remainingHoursBefore - hours;

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Update purchase only for finite-hour subscriptions.
      if (usageMode !== SubscriptionUsageMode.DAILY_UNLIMITED) {
        purchase.remainingHours = remainingHoursAfter;

        if (remainingHoursAfter <= 0) {
          purchase.status = SubscriptionPurchaseStatus.DEPLETED;
          purchase.remainingHours = 0;
        }

        await queryRunner.manager.save(SubscriptionPurchase, purchase);
      }

      // Create usage log
      const usageLog = queryRunner.manager.create(SubscriptionUsageLog, {
        subscriptionPurchaseId: purchase.id,
        staffId,
        branchId: staffBranchId,
        deductedHours: hours,
        remainingHoursBefore,
        remainingHoursAfter,
        dailyUsedBefore: dailyUsedToday,
        dailyUsedAfter: dailyUsedToday + hours,
        notes: dto.notes || undefined,
      });

      const savedLog = await queryRunner.manager.save(
        SubscriptionUsageLog,
        usageLog,
      );

      await queryRunner.commitTransaction();

      if (purchase.status === SubscriptionPurchaseStatus.DEPLETED) {
        await this.activateNextScheduled(
          purchase.userId,
          purchase.branchId,
          purchase.holderName,
        ).catch((e: Error) =>
          this.logger.error(`Next scheduled activation failed: ${e.message}`),
        );
      }

      return {
        success: true,
        message: 'Hours set successfully',
        subscription: {
          remainingHours:
            usageMode === SubscriptionUsageMode.DAILY_UNLIMITED
              ? purchase.remainingHours
              : remainingHoursAfter,
          dailyUsedToday: dailyUsedToday + hours,
          dailyRemainingToday:
            dailyRemainingToday != null ? dailyRemainingToday - hours : null,
          status: purchase.status,
        },
        usageLog: {
          id: savedLog.id,
          deductedHours: hours,
          remainingHoursBefore,
          remainingHoursAfter,
          createdAt: savedLog.createdAt,
        },
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      this.logger.error(
        `Failed to deduct hours: ${error.message}`,
        error.stack,
      );
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Usage logs for staff: purchase must belong to the staff member's branch.
   */
  async findUsageLogsForStaff(
    purchaseId: string,
    staffId: string,
    page: number = 1,
    limit: number = 20,
  ) {
    const purchase = await this.purchaseRepo.findOne({
      where: { id: purchaseId },
      relations: ['branch', 'subscriptionPlan'],
    });
    if (!purchase) {
      throw new NotFoundException('Subscription not found');
    }
    await this.assertStaffSubscriptionBranch(staffId, purchase);
    return this.findUsageLogs(purchaseId, page, limit);
  }

  async findUsageLogsByStaff(
    staffId: string,
    page: number = 1,
    limit: number = 50,
    dateFrom?: string,
    dateTo?: string,
  ) {
    const from = dateFrom ? new Date(dateFrom) : undefined;
    const to = dateTo ? new Date(dateTo) : undefined;

    const qb = this.usageLogRepo
      .createQueryBuilder('log')
      .leftJoinAndSelect('log.subscriptionPurchase', 'purchase')
      .leftJoinAndSelect('purchase.user', 'user')
      .leftJoinAndSelect('purchase.branch', 'purchaseBranch')
      .leftJoinAndSelect('log.branch', 'logBranch')
      .where('log.staffId = :staffId', { staffId })
      .orderBy('log.createdAt', 'DESC')
      .skip((Math.max(page, 1) - 1) * Math.max(limit, 1))
      .take(Math.max(limit, 1));

    if (from && !Number.isNaN(from.getTime())) {
      qb.andWhere('log.createdAt >= :from', { from });
    }
    if (to && !Number.isNaN(to.getTime())) {
      qb.andWhere('log.createdAt <= :to', { to });
    }

    const [logs, total] = await qb.getManyAndCount();

    return {
      logs: logs.map((log) => ({
        id: log.id,
        subscriptionPurchaseId: log.subscriptionPurchaseId,
        deductedHours: Number(log.deductedHours),
        notes: log.notes,
        createdAt: log.createdAt,
        customerName:
          log.subscriptionPurchase?.holderName ||
          log.subscriptionPurchase?.user?.name ||
          'Unknown',
        branchName:
          log.branch?.name_ar ||
          log.branch?.name_en ||
          log.subscriptionPurchase?.branch?.name_ar ||
          log.subscriptionPurchase?.branch?.name_en ||
          'Unknown Branch',
      })),
      total,
      page,
      limit,
    };
  }

  /**
   * Get usage logs for a subscription.
   */
  async findUsageLogs(
    purchaseId: string,
    page: number = 1,
    limit: number = 20,
  ) {
    const [logs, total] = await this.usageLogRepo.findAndCount({
      where: { subscriptionPurchaseId: purchaseId },
      relations: ['staff'],
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    return {
      logs: logs.map((log) => ({
        id: log.id,
        staffId: log.staffId,
        staffName: log.staff?.name || 'Staff',
        deductedHours: log.deductedHours,
        remainingHoursBefore: log.remainingHoursBefore,
        remainingHoursAfter: log.remainingHoursAfter,
        dailyUsedBefore: log.dailyUsedBefore,
        dailyUsedAfter: log.dailyUsedAfter,
        notes: log.notes,
        createdAt: log.createdAt,
      })),
      total,
      page,
      limit,
    };
  }

  async findUsageLogsForOwner(
    purchaseId: string,
    userId: string,
    page: number = 1,
    limit: number = 20,
  ) {
    const purchase = await this.purchaseRepo.findOne({
      where: { id: purchaseId, userId },
    });

    if (!purchase) {
      throw new NotFoundException('Subscription purchase not found');
    }

    return this.findUsageLogs(purchaseId, page, limit);
  }

  /**
   * Find active plan with validation.
   */
  private async findActivePlan(planId: string): Promise<SubscriptionPlan> {
    const plan = await this.planRepo.findOne({
      where: { id: planId },
    });

    if (!plan) {
      throw new NotFoundException('Subscription plan not found');
    }

    if (!plan.isActive) {
      throw new BadRequestException('Subscription plan is not active');
    }

    const now = new Date();
    if (plan.startsAt && now < plan.startsAt) {
      throw new BadRequestException('Plan has not started yet');
    }
    if (plan.endsAt && now > plan.endsAt) {
      throw new BadRequestException('Plan has expired');
    }

    if (!plan.usageMode) {
      plan.usageMode = SubscriptionUsageMode.DAILY_LIMITED;
    }

    return plan;
  }

  private async findPurchasesList(
    page: number,
    limit: number,
    filters: PurchaseListFilters,
  ) {
    const qb = this.purchaseRepo
      .createQueryBuilder('purchase')
      .leftJoinAndSelect('purchase.user', 'user')
      .leftJoinAndSelect('purchase.branch', 'branch')
      .leftJoinAndSelect('purchase.subscriptionPlan', 'subscriptionPlan');

    if (filters.branchId) {
      qb.andWhere('purchase.branchId = :branchId', {
        branchId: filters.branchId,
      });
    }

    if (filters.status) {
      qb.andWhere('purchase.status = :status', { status: filters.status });
    }

    if (filters.paymentStatus) {
      qb.andWhere('purchase.paymentStatus = :paymentStatus', {
        paymentStatus: filters.paymentStatus,
      });
    }

    if (filters.from) {
      const from = new Date(filters.from);
      if (!Number.isNaN(from.getTime())) {
        from.setHours(0, 0, 0, 0);
        qb.andWhere('purchase.createdAt >= :from', { from });
      }
    }

    if (filters.to) {
      const to = new Date(filters.to);
      if (!Number.isNaN(to.getTime())) {
        to.setHours(23, 59, 59, 999);
        qb.andWhere('purchase.createdAt <= :to', { to });
      }
    }

    if (filters.search?.trim()) {
      const search = `%${filters.search.trim().toLowerCase()}%`;
      qb.andWhere(
        `(
          LOWER(COALESCE(user.name, '')) LIKE :search OR
          LOWER(COALESCE(purchase."holderName", '')) LIKE :search OR
          LOWER(COALESCE(user.phone, '')) LIKE :search OR
          LOWER(COALESCE(branch.name_ar, branch.name_en, '')) LIKE :search OR
          LOWER(COALESCE(subscriptionPlan.title, purchase."planSnapshot"->>'title', '')) LIKE :search OR
          LOWER(COALESCE(purchase.id::text, '')) LIKE :search
        )`,
        { search },
      );
    }

    qb.orderBy('purchase.createdAt', 'DESC');

    const [items, total] = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    const statsQb = this.purchaseRepo
      .createQueryBuilder('purchase')
      .select('COUNT(*)', 'total')
      .addSelect(
        `SUM(CASE WHEN purchase.status = :activeStatus AND purchase.paymentStatus = :completedPaymentStatusForActive THEN 1 ELSE 0 END)`,
        'active',
      )
      .addSelect(
        `SUM(CASE WHEN purchase.status = :expiredStatus THEN 1 ELSE 0 END)`,
        'expired',
      )
      .addSelect(
        `SUM(CASE WHEN purchase.status = :depletedStatus THEN 1 ELSE 0 END)`,
        'depleted',
      )
      .addSelect(
        `SUM(CASE WHEN purchase.paymentStatus = :completedPaymentStatus THEN 1 ELSE 0 END)`,
        'paid',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN purchase."paymentStatus" = :completedPaymentStatus THEN (purchase."planSnapshot"->>'price')::numeric ELSE 0 END), 0)`,
        'revenue',
      )
      .setParameters({
        activeStatus: SubscriptionPurchaseStatus.ACTIVE,
        completedPaymentStatusForActive:
          SubscriptionPurchasePaymentStatus.COMPLETED,
        expiredStatus: SubscriptionPurchaseStatus.EXPIRED,
        depletedStatus: SubscriptionPurchaseStatus.DEPLETED,
        completedPaymentStatus: SubscriptionPurchasePaymentStatus.COMPLETED,
      });

    if (filters.branchId) {
      statsQb.andWhere('purchase.branchId = :branchId', {
        branchId: filters.branchId,
      });
    }
    if (filters.status) {
      statsQb.andWhere('purchase.status = :status', { status: filters.status });
    }
    if (filters.paymentStatus) {
      statsQb.andWhere('purchase.paymentStatus = :paymentStatus', {
        paymentStatus: filters.paymentStatus,
      });
    }
    if (filters.from) {
      const from = new Date(filters.from);
      if (!Number.isNaN(from.getTime())) {
        from.setHours(0, 0, 0, 0);
        statsQb.andWhere('purchase.createdAt >= :from', { from });
      }
    }
    if (filters.to) {
      const to = new Date(filters.to);
      if (!Number.isNaN(to.getTime())) {
        to.setHours(23, 59, 59, 999);
        statsQb.andWhere('purchase.createdAt <= :to', { to });
      }
    }

    let rawStats: {
      total: string;
      active: string;
      expired: string;
      depleted: string;
      paid: string;
      revenue: string;
    } | null = null;
    try {
      rawStats = (await statsQb.getRawOne()) ?? null;
    } catch (e) {
      this.logger.error(
        `findPurchasesList stats query failed: ${(e as Error)?.message}`,
        (e as Error)?.stack,
      );
    }

    const rawStatsResolved = rawStats ?? {
      total: '0',
      active: '0',
      expired: '0',
      depleted: '0',
      paid: '0',
      revenue: '0',
    };

    return {
      subscriptions: items.map((purchase) => ({
        id: purchase.id,
        status: purchase.status,
        paymentStatus: purchase.paymentStatus,
        holderName: purchase.holderName,
        holderImageUrl: purchase.holderImageUrl,
        totalHours:
          purchase.totalHours != null ? Number(purchase.totalHours) : null,
        remainingHours:
          purchase.remainingHours != null
            ? Number(purchase.remainingHours)
            : null,
        dailyHoursLimit:
          purchase.dailyHoursLimit != null
            ? Number(purchase.dailyHoursLimit)
            : null,
        startedAt: purchase.startedAt,
        endsAt: purchase.endsAt,
        createdAt: purchase.createdAt,
        updatedAt: purchase.updatedAt,
        user: {
          id: purchase.userId,
          name: purchase.holderName || purchase.user?.name || 'User',
          phone: this.decryptPhone(purchase.user?.phone),
          email: purchase.user?.email || '',
          imageUrl: purchase.holderImageUrl,
        },
        // The account owner (app user who paid) kept separate from the
        // subscription holder (usually the child) shown in `user`.
        account: {
          id: purchase.userId,
          name: purchase.user?.name || '',
          phone: this.decryptPhone(purchase.user?.phone),
          email: purchase.user?.email || '',
        },
        branch: {
          id: purchase.branchId,
          name:
            purchase.branch?.name_ar || purchase.branch?.name_en || 'Branch',
        },
        plan: {
          id: purchase.subscriptionPlanId,
          title:
            purchase.subscriptionPlan?.title ||
            purchase.planSnapshot?.title ||
            'Subscription',
          usageMode: this.resolvePurchaseUsageMode(purchase),
          durationMonths:
            purchase.subscriptionPlan?.durationMonths ||
            purchase.planSnapshot?.durationMonths ||
            null,
          price:
            purchase.subscriptionPlan?.price != null
              ? Number(purchase.subscriptionPlan.price)
              : Number(purchase.planSnapshot?.price || 0),
          currency:
            purchase.subscriptionPlan?.currency ||
            purchase.planSnapshot?.currency ||
            'SAR',
          imageUrl:
            purchase.subscriptionPlan?.imageUrl ||
            purchase.planSnapshot?.imageUrl ||
            null,
        },
      })),
      stats: {
        total: Number(rawStatsResolved?.total || 0),
        active: Number(rawStatsResolved?.active || 0),
        expired: Number(rawStatsResolved?.expired || 0),
        depleted: Number(rawStatsResolved?.depleted || 0),
        paid: Number(rawStatsResolved?.paid || 0),
        revenue: Number(rawStatsResolved?.revenue || 0),
      },
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  private async findPurchaseDetail(purchaseId: string, branchId?: string) {
    const whereClause: Record<string, any> = { id: purchaseId };
    if (branchId) whereClause.branchId = branchId;

    const purchase = await this.purchaseRepo.findOne({
      where: whereClause,
      relations: ['user', 'branch', 'subscriptionPlan'],
    });

    if (!purchase) {
      throw new NotFoundException('Subscription purchase not found');
    }

    await this.checkAndUpdateExpired(purchase);

    const usageLogs = await this.findUsageLogs(purchase.id, 1, 20);
    const qrData = await this.ensureSubscriptionQrData(purchase);

    return {
      id: purchase.id,
      status: purchase.status,
      paymentStatus: purchase.paymentStatus,
      holderName: purchase.holderName,
      holderImageUrl: purchase.holderImageUrl,
      qrData,
      totalHours:
        purchase.totalHours != null ? Number(purchase.totalHours) : null,
      remainingHours:
        purchase.remainingHours != null
          ? Number(purchase.remainingHours)
          : null,
      dailyHoursLimit:
        purchase.dailyHoursLimit != null
          ? Number(purchase.dailyHoursLimit)
          : null,
      startedAt: purchase.startedAt,
      endsAt: purchase.endsAt,
      createdAt: purchase.createdAt,
      updatedAt: purchase.updatedAt,
      user: {
        id: purchase.userId,
        name: purchase.holderName || purchase.user?.name || 'User',
        phone: this.decryptPhone(purchase.user?.phone),
        email: purchase.user?.email || '',
        imageUrl: purchase.holderImageUrl,
      },
      // The account owner (app user who paid) kept separate from the
      // subscription holder (usually the child) shown in `user`.
      account: {
        id: purchase.userId,
        name: purchase.user?.name || '',
        phone: this.decryptPhone(purchase.user?.phone),
        email: purchase.user?.email || '',
      },
      branch: {
        id: purchase.branchId,
        name: purchase.branch?.name_ar || purchase.branch?.name_en || 'Branch',
      },
      plan: {
        id: purchase.subscriptionPlanId,
        title:
          purchase.subscriptionPlan?.title ||
          purchase.planSnapshot?.title ||
          'Subscription',
        usageMode: this.resolvePurchaseUsageMode(purchase),
        durationMonths:
          purchase.subscriptionPlan?.durationMonths ||
          purchase.planSnapshot?.durationMonths ||
          null,
        price:
          purchase.subscriptionPlan?.price != null
            ? Number(purchase.subscriptionPlan.price)
            : Number(purchase.planSnapshot?.price || 0),
        currency:
          purchase.subscriptionPlan?.currency ||
          purchase.planSnapshot?.currency ||
          'SAR',
        imageUrl:
          purchase.subscriptionPlan?.imageUrl ||
          purchase.planSnapshot?.imageUrl ||
          null,
        description:
          purchase.subscriptionPlan?.description ||
          purchase.planSnapshot?.description ||
          null,
      },
      usageLogs: usageLogs.logs,
    };
  }

  private async getSixthPurchaseLoyaltyStatus(
    userId: string,
    branchId: string,
    subscriptionPlanId: string,
  ) {
    const completedPaidCount = await this.purchaseRepo
      .createQueryBuilder('purchase')
      .where('purchase.userId = :userId', { userId })
      .andWhere('purchase.branchId = :branchId', { branchId })
      .andWhere('purchase.subscriptionPlanId = :subscriptionPlanId', {
        subscriptionPlanId,
      })
      .andWhere('purchase.paymentStatus = :paymentStatus', {
        paymentStatus: 'completed',
      })
      .andWhere(
        "COALESCE(purchase.metadata->>'loyaltyRewardApplied', 'false') <> 'true'",
      )
      // Admin free grants are not paid purchases; exclude them from loyalty count.
      .andWhere(
        "COALESCE(purchase.metadata->>'adminFreeGrant', 'false') <> 'true'",
      )
      .getCount();

    const completedCycles = Math.floor(completedPaidCount / 5);
    const rewardsAlreadyUsed = await this.purchaseRepo
      .createQueryBuilder('purchase')
      .where('purchase.userId = :userId', { userId })
      .andWhere('purchase.branchId = :branchId', { branchId })
      .andWhere('purchase.subscriptionPlanId = :subscriptionPlanId', {
        subscriptionPlanId,
      })
      .andWhere(
        "COALESCE(purchase.metadata->>'loyaltyRewardApplied', 'false') = 'true'",
      )
      .getCount();

    const isEligibleForFreePurchase = completedCycles > rewardsAlreadyUsed;

    return {
      completedPaidPurchases: completedPaidCount,
      purchasesUntilNextFree: isEligibleForFreePurchase
        ? 0
        : completedPaidCount % 5 === 0
          ? 5
          : 5 - (completedPaidCount % 5),
      isEligibleForFreePurchase,
      rewardPurchaseNumber: completedPaidCount + 1,
    };
  }

  /**
   * Check and update expired status (lazy evaluation).
   */
  private async checkAndUpdateExpired(purchase: SubscriptionPurchase) {
    if (await this.expireIfDue(purchase)) {
      await this.activateNextScheduled(
        purchase.userId,
        purchase.branchId,
        purchase.holderName,
      );
    }
  }

  private async expireIfDue(purchase: SubscriptionPurchase): Promise<boolean> {
    if (
      purchase.status === SubscriptionPurchaseStatus.ACTIVE &&
      purchase.paymentStatus === SubscriptionPurchasePaymentStatus.COMPLETED &&
      purchase.endsAt &&
      new Date() > purchase.endsAt
    ) {
      purchase.status = SubscriptionPurchaseStatus.EXPIRED;
      await this.purchaseRepo.save(purchase);
      return true;
    }
    return false;
  }

  /** One queue per customer, branch and holder (a child), so siblings never block each other. */
  private sameHolder(a?: string | null, b?: string | null): boolean {
    return (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
  }

  /** Paid, active and still in date subscriptions of this holder in the branch. */
  private async findLiveActive(
    userId: string,
    branchId: string,
    holderName: string | null,
    excludeId?: string,
  ): Promise<SubscriptionPurchase[]> {
    const rows = await this.purchaseRepo.find({
      where: {
        userId,
        branchId,
        status: SubscriptionPurchaseStatus.ACTIVE,
        paymentStatus: SubscriptionPurchasePaymentStatus.COMPLETED,
      },
    });
    const now = new Date();
    return rows.filter(
      (r) =>
        r.id !== excludeId &&
        this.sameHolder(r.holderName, holderName) &&
        !(r.endsAt && now > r.endsAt),
    );
  }

  /** Starts a scheduled subscription now; null if another request already did. */
  private async activateScheduled(
    purchase: SubscriptionPurchase,
  ): Promise<SubscriptionPurchase | null> {
    const startedAt = new Date();
    const months =
      Number(
        purchase.planSnapshot?.durationMonths ??
          purchase.subscriptionPlan?.durationMonths,
      ) || 1;
    const endsAt = this.addCalendarMonths(startedAt, months);
    const result = await this.purchaseRepo.update(
      { id: purchase.id, status: SubscriptionPurchaseStatus.SCHEDULED },
      { status: SubscriptionPurchaseStatus.ACTIVE, startedAt, endsAt },
    );
    if (!result.affected) return null;
    Object.assign(purchase, {
      status: SubscriptionPurchaseStatus.ACTIVE,
      startedAt,
      endsAt,
    });
    this.logger.log(`Scheduled subscription ${purchase.id} activated`);
    return purchase;
  }

  /**
   * When the holder has no running subscription left (expired or out of
   * hours), the oldest scheduled one starts.
   */
  async activateNextScheduled(
    userId: string,
    branchId: string,
    holderName: string | null,
  ): Promise<SubscriptionPurchase | null> {
    const group = (
      await this.purchaseRepo.find({
        where: [
          { userId, branchId, status: SubscriptionPurchaseStatus.ACTIVE },
          { userId, branchId, status: SubscriptionPurchaseStatus.SCHEDULED },
        ],
        order: { createdAt: 'ASC' },
      })
    ).filter(
      (p) =>
        this.sameHolder(p.holderName, holderName) &&
        p.paymentStatus === SubscriptionPurchasePaymentStatus.COMPLETED,
    );
    const next = group.find(
      (p) => p.status === SubscriptionPurchaseStatus.SCHEDULED,
    );
    if (!next) return null;
    for (const p of group) await this.expireIfDue(p);
    if (group.some((p) => p.status === SubscriptionPurchaseStatus.ACTIVE)) {
      return null;
    }
    return this.activateScheduled(next);
  }

  /** Sweep (cron, or one user's list): start every queue whose head is due. */
  async activateDueScheduled(userId?: string): Promise<number> {
    const rows = await this.purchaseRepo.find({
      where: {
        status: SubscriptionPurchaseStatus.SCHEDULED,
        ...(userId ? { userId } : {}),
      },
      select: { id: true, userId: true, branchId: true, holderName: true },
      take: 500,
    });
    const seen = new Set<string>();
    let activated = 0;
    for (const r of rows) {
      const key = `${r.userId}|${r.branchId}|${(r.holderName ?? '').trim().toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        if (
          await this.activateNextScheduled(r.userId, r.branchId, r.holderName)
        ) {
          activated += 1;
        }
      } catch (e) {
        this.logger.error(
          `Scheduled activation failed for ${r.id}: ${(e as Error).message}`,
        );
      }
    }
    return activated;
  }
}
