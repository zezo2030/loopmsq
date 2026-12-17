import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import {
  GiftOrder,
  GiftType,
  GiftPaymentStatus,
  GiftStatus,
  GiftRefundRequestStatus,
  FinalAssetType,
  WhatsAppStatus,
} from '../../database/entities/gift-order.entity';
import { GiftOrderEvent } from '../../database/entities/gift-order-event.entity';
import { OfferProduct } from '../../database/entities/offer-product.entity';
import { SubscriptionPlan } from '../../database/entities/subscription-plan.entity';
import { Branch } from '../../database/entities/branch.entity';
import { User, UserRole } from '../../database/entities/user.entity';
import { Payment, PaymentStatus } from '../../database/entities/payment.entity';
import { EncryptionService } from '../../utils/encryption.util';
import { normalizePhone, maskPhone, phonesMatch } from '../../utils/phone.util';
import { GiftQuoteDto } from './dto/gift-quote.dto';
import { CreateGiftOrderDto } from './dto/create-gift-order.dto';
import { ListGiftOrdersDto } from './dto/list-gift-orders.dto';
import { ClaimGiftDto } from './dto/claim-gift.dto';
import { CancelGiftDto } from './dto/cancel-gift.dto';
import { OfferBookingsService } from '../offer-bookings/offer-bookings.service';
import { SubscriptionPurchasesService } from '../subscription-purchases/subscription-purchases.service';
import { NotificationsService } from '../notifications/notifications.service';
import { WalletService } from '../wallet/wallet.service';
import {
  CouponsService,
  offerCouponProductType,
} from '../coupons/coupons.service';
import type { CouponProductType } from '../../database/entities/coupon.entity';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';

@Injectable()
export class GiftOrdersService {
  private readonly logger = new Logger(GiftOrdersService.name);

  constructor(
    @InjectRepository(GiftOrder)
    private readonly giftOrderRepo: Repository<GiftOrder>,
    @InjectRepository(GiftOrderEvent)
    private readonly giftOrderEventRepo: Repository<GiftOrderEvent>,
    @InjectRepository(OfferProduct)
    private readonly offerProductRepo: Repository<OfferProduct>,
    @InjectRepository(SubscriptionPlan)
    private readonly subscriptionPlanRepo: Repository<SubscriptionPlan>,
    @InjectRepository(Branch)
    private readonly branchRepo: Repository<Branch>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(Payment)
    private readonly paymentRepo: Repository<Payment>,
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
    private readonly encryption: EncryptionService,
    private readonly offerBookingsService: OfferBookingsService,
    private readonly subscriptionPurchasesService: SubscriptionPurchasesService,
    private readonly notificationsService: NotificationsService,
    private readonly walletService: WalletService,
    private readonly couponsService: CouponsService,
  ) {}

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

  private async validateGiftRecipients(
    userId: string,
    recipientPhones: string[],
  ): Promise<{ sender: User | null; normalizedPhones: string[] }> {
    const normalizedPhones = recipientPhones.map(normalizePhone);
    if (new Set(normalizedPhones).size !== normalizedPhones.length) {
      throw new BadRequestException('Gift recipients must be unique');
    }

    const sender = await this.userRepo.findOne({ where: { id: userId } });
    const senderPhone = sender?.phone
      ? this.encryption.decrypt(sender.phone)
      : null;
    if (
      senderPhone &&
      recipientPhones.some((phone) => phonesMatch(senderPhone, phone))
    ) {
      throw new BadRequestException({
        code: 'SELF_GIFT_NOT_ALLOWED',
        message: 'Cannot send a gift to yourself',
      });
    }

    return { sender, normalizedPhones };
  }

  private allocateCurrencyAmount(total: number, count: number): number[] {
    const totalHalalas = Math.round(total * 100);
    const baseHalalas = Math.floor(totalHalalas / count);
    const remainder = totalHalalas - baseHalalas * count;

    return Array.from(
      { length: count },
      (_, index) => (baseHalalas + (index < remainder ? 1 : 0)) / 100,
    );
  }

  private isRefundPending(gift: GiftOrder): boolean {
    return gift.refundRequestStatus === GiftRefundRequestStatus.PENDING;
  }

  private getGiftAppBaseUrl(): string {
    return (
      this.configService.get<string>('GIFT_APP_BASE_URL') ||
      this.configService.get<string>('APP_BASE_URL') ||
      'https://kinetic-app-sa.org'
    ).replace(/\/+$/, '');
  }

  private buildClaimUrl(token: string): string {
    return `${this.getGiftAppBaseUrl()}/gift/claim?token=${encodeURIComponent(token)}`;
  }

  private generateClaimToken(): {
    token: string;
    claimTokenHash: string;
    claimTokenExpiresAt: Date;
  } {
    const token = crypto.randomBytes(32).toString('hex');
    const claimTokenHash = crypto
      .createHash('sha256')
      .update(token)
      .digest('hex');
    const expiryDays = Number(
      this.configService.get<string>('GIFT_CLAIM_EXPIRY_DAYS') || 30,
    );
    const claimTokenExpiresAt = new Date();
    claimTokenExpiresAt.setDate(claimTokenExpiresAt.getDate() + expiryDays);
    return { token, claimTokenHash, claimTokenExpiresAt };
  }

  private ensureClaimLink(gift: GiftOrder): {
    token: string;
    claimUrl: string;
  } {
    const existingToken = gift.metadata?.claimToken?.toString().trim();
    const existingClaimUrl = gift.metadata?.claimUrl?.toString().trim();

    if (existingToken && existingClaimUrl) {
      return { token: existingToken, claimUrl: existingClaimUrl };
    }

    const generated = this.generateClaimToken();
    gift.claimTokenHash = generated.claimTokenHash;
    gift.claimTokenExpiresAt = generated.claimTokenExpiresAt;
    gift.metadata = {
      ...(gift.metadata || {}),
      claimToken: generated.token,
      claimUrl: this.buildClaimUrl(generated.token),
      claimStatus: gift.giftStatus,
    };

    return {
      token: generated.token,
      claimUrl: gift.metadata.claimUrl,
    };
  }

  private buildWhatsappText(gift: GiftOrder, claimUrl: string): string {
    const senderPrefix =
      gift.showSenderInfo && gift.senderDisplayNameSnapshot
        ? `${gift.senderDisplayNameSnapshot} `
        : '';
    const messageLine = gift.giftMessage?.trim()
      ? `\nرسالة الهدية: ${gift.giftMessage.trim()}`
      : '';

    return [
      `لديك هدية ${senderPrefix}من ${gift.sourceProductSnapshot?.title ?? 'أحد الفروع'}.`,
      'اضغط على الرابط لاستلامها داخل التطبيق:',
      claimUrl,
      messageLine,
    ].join('\n');
  }

  private getGiftInviteSenderName(gift: GiftOrder): string {
    const snapshotName = gift.senderDisplayNameSnapshot?.trim();
    if (gift.showSenderInfo && snapshotName) {
      return snapshotName;
    }

    return 'أحد أحبّائك';
  }

  async dispatchGiftInvite(
    giftId: string,
    trigger: 'payment_confirmed' | 'manual_resend',
    actorId?: string | null,
    skipBatchExpansion = false,
  ) {
    const gift = await this.giftOrderRepo
      .createQueryBuilder('go')
      .leftJoinAndSelect('go.branch', 'branch')
      .where('go.id = :id', { id: giftId })
      .getOne();

    if (!gift) {
      throw new NotFoundException({
        code: 'GIFT_NOT_FOUND',
        message: 'Gift not found',
      });
    }

    const batchId = gift.metadata?.batchId?.toString();
    if (batchId && trigger === 'payment_confirmed' && !skipBatchExpansion) {
      const siblings = await this.giftOrderRepo
        .createQueryBuilder('gift')
        .select('gift.id', 'id')
        .where(`gift.metadata->>'batchId' = :batchId`, { batchId })
        .andWhere('gift.senderUserId = :senderUserId', {
          senderUserId: gift.senderUserId,
        })
        .andWhere('gift.paymentStatus = :paymentStatus', {
          paymentStatus: GiftPaymentStatus.PAID,
        })
        .getRawMany<{ id: string }>();
      return Promise.all(
        siblings.map((item) =>
          this.dispatchGiftInvite(item.id, trigger, actorId, true),
        ),
      );
    }

    const claimLink = this.ensureClaimLink(gift);
    const branchName =
      (gift as any).branch?.name_ar ||
      gift.sourceProductSnapshot?.branchName?.toString() ||
      '';
    const productTitle = gift.sourceProductSnapshot?.title?.toString() || '';
    const senderName = this.getGiftInviteSenderName(gift);

    gift.whatsappMessageStatus = WhatsAppStatus.PENDING;
    gift.whatsappSentAt = null;
    gift.metadata = {
      ...(gift.metadata || {}),
      claimStatus: gift.metadata?.claimStatus?.toString() ?? gift.giftStatus,
      lastGiftInviteQueuedAt: new Date().toISOString(),
      lastGiftInviteTrigger: trigger,
    };
    await this.giftOrderRepo.save(gift);

    await this.logEvent(
      gift.id,
      trigger === 'manual_resend' ? 'gift_invite_resent' : 'gift_invite_queued',
      trigger === 'manual_resend' ? 'sender' : 'system',
      actorId ?? null,
      {
        recipientPhone: gift.normalizedRecipientPhone,
        branchName,
        productTitle,
      },
    );

    await this.notificationsService.enqueue({
      type: 'GIFT_INVITE',
      to: { phone: gift.recipientPhone },
      data: {
        giftOrderId: gift.id,
        senderName,
        productTitle,
        branchName,
        deepLinkUrl: claimLink.claimUrl,
        claimUrl: claimLink.claimUrl,
      },
      channels: ['whatsapp'],
      lang: 'ar',
      jobId:
        trigger === 'payment_confirmed'
          ? `gift:${gift.id}:invite:auto`
          : `gift:${gift.id}:invite:resend:${Date.now()}`,
    });

    return {
      id: gift.id,
      whatsappMessageStatus: gift.whatsappMessageStatus,
      whatsappSentAt: gift.whatsappSentAt,
      deliveryMethod: 'server_whatsapp_template',
    };
  }

  async markGiftInviteSent(
    giftId: string,
    payload?: { whatsappMessageId?: string | null },
  ) {
    const gift = await this.giftOrderRepo.findOne({ where: { id: giftId } });
    if (!gift) {
      this.logger.warn(
        `Skipping gift invite success update because gift ${giftId} was not found`,
      );
      return;
    }

    gift.whatsappMessageStatus = WhatsAppStatus.SENT;
    gift.whatsappSentAt = new Date();
    gift.metadata = {
      ...(gift.metadata || {}),
      lastGiftInviteSentAt: gift.whatsappSentAt.toISOString(),
      whatsappMessageId: payload?.whatsappMessageId ?? null,
    };
    await this.giftOrderRepo.save(gift);

    await this.logEvent(gift.id, 'gift_invite_sent', 'system', null, {
      whatsappMessageId: payload?.whatsappMessageId ?? null,
    });
  }

  async markGiftInviteFailed(giftId: string, reason?: string | null) {
    const gift = await this.giftOrderRepo.findOne({ where: { id: giftId } });
    if (!gift) {
      this.logger.warn(
        `Skipping gift invite failure update because gift ${giftId} was not found`,
      );
      return;
    }

    gift.whatsappMessageStatus = WhatsAppStatus.FAILED;
    gift.metadata = {
      ...(gift.metadata || {}),
      lastGiftInviteFailedAt: new Date().toISOString(),
      lastGiftInviteFailureReason: reason ?? null,
    };
    await this.giftOrderRepo.save(gift);

    await this.logEvent(gift.id, 'gift_invite_failed', 'system', null, {
      reason: reason ?? null,
    });
  }

  async getQuote(userId: string, dto: GiftQuoteDto) {
    const recipientPhones = [
      dto.recipientPhone,
      ...(dto.additionalRecipientPhones ?? []),
    ];
    await this.validateGiftRecipients(userId, recipientPhones);

    const branch = await this.branchRepo.findOne({
      where: { id: dto.branchId },
    });
    if (!branch) {
      throw new NotFoundException({
        code: 'BRANCH_NOT_FOUND',
        message: 'Branch not found',
      });
    }

    let productTitle = '';
    let subtotal = 0;
    let tax = 0;
    let couponProductType: CouponProductType = 'subscription';

    if (dto.giftType === GiftType.OFFER) {
      const product = await this.offerProductRepo.findOne({
        where: { id: dto.sourceProductId },
      });
      if (!product) {
        throw new NotFoundException({
          code: 'PRODUCT_NOT_FOUND',
          message: 'Offer product not found',
        });
      }
      if (!product.isGiftable) {
        throw new BadRequestException({
          code: 'PRODUCT_NOT_GIFTABLE',
          message: 'This product cannot be gifted',
        });
      }
      if (product.branchId !== dto.branchId) {
        throw new BadRequestException({
          code: 'PRODUCT_BRANCH_MISMATCH',
          message: 'Product does not belong to this branch',
        });
      }
      productTitle = product.title;
      subtotal = Number(product.price);
      couponProductType = offerCouponProductType(product.offerCategory);
    } else {
      const plan = await this.subscriptionPlanRepo.findOne({
        where: { id: dto.sourceProductId },
      });
      if (!plan) {
        throw new NotFoundException({
          code: 'PRODUCT_NOT_FOUND',
          message: 'Subscription plan not found',
        });
      }
      if (!plan.isGiftable) {
        throw new BadRequestException({
          code: 'PRODUCT_NOT_GIFTABLE',
          message: 'This plan cannot be gifted',
        });
      }
      if (plan.branchId !== dto.branchId) {
        throw new BadRequestException({
          code: 'PRODUCT_BRANCH_MISMATCH',
          message: 'Plan does not belong to this branch',
        });
      }
      productTitle = plan.title;
      subtotal = Number(plan.price);
    }

    subtotal *= recipientPhones.length;
    tax = 0;
    const { discount: couponDiscount, finalAmount: total } =
      await this.resolveCouponDiscount(
        dto.couponCode,
        subtotal + tax,
        dto.branchId,
        userId,
        { productType: couponProductType, productId: dto.sourceProductId },
      );

    return {
      giftType: dto.giftType,
      subtotal,
      discount: couponDiscount,
      couponCode: dto.couponCode?.trim() || null,
      tax,
      total,
      currency: 'SAR',
      claimExpiryDays: Number(
        this.configService.get<string>('GIFT_CLAIM_EXPIRY_DAYS') || 30,
      ),
      productTitle,
      branchName: branch.name_ar,
      recipientPhoneValid: true,
      selfGift: false,
      recipientsCount: recipientPhones.length,
    };
  }

  async createGiftOrder(userId: string, dto: CreateGiftOrderDto) {
    const recipientPhones = [
      dto.recipientPhone,
      ...(dto.additionalRecipientPhones ?? []),
    ];
    const { sender, normalizedPhones } =
      await this.validateGiftRecipients(userId, recipientPhones);

    const branch = await this.branchRepo.findOne({
      where: { id: dto.branchId },
    });
    if (!branch) {
      throw new NotFoundException({
        code: 'BRANCH_NOT_FOUND',
        message: 'Branch not found',
      });
    }

    let productTitle = '';
    let productSnapshot: Record<string, any> = {};
    let subtotal = 0;
    let tax = 0;
    let couponProductType: CouponProductType = 'subscription';

    if (dto.giftType === GiftType.OFFER) {
      const product = await this.offerProductRepo.findOne({
        where: { id: dto.sourceProductId },
      });
      if (!product) {
        throw new NotFoundException({
          code: 'PRODUCT_NOT_FOUND',
          message: 'Offer product not found',
        });
      }
      if (!product.isGiftable) {
        throw new BadRequestException({
          code: 'PRODUCT_NOT_GIFTABLE',
          message: 'This product cannot be gifted',
        });
      }
      productTitle = product.title;
      subtotal = Number(product.price);
      couponProductType = offerCouponProductType(product.offerCategory);
      productSnapshot = {
        id: product.id,
        title: product.title,
        branchName: branch.name_ar,
        description: product.description,
        price: Number(product.price),
        currency: product.currency,
        offerCategory: product.offerCategory,
        ticketConfig: product.ticketConfig,
        hoursConfig: product.hoursConfig,
        includedAddOns: product.includedAddOns,
      };
    } else {
      const plan = await this.subscriptionPlanRepo.findOne({
        where: { id: dto.sourceProductId },
      });
      if (!plan) {
        throw new NotFoundException({
          code: 'PRODUCT_NOT_FOUND',
          message: 'Subscription plan not found',
        });
      }
      if (!plan.isGiftable) {
        throw new BadRequestException({
          code: 'PRODUCT_NOT_GIFTABLE',
          message: 'This plan cannot be gifted',
        });
      }
      productTitle = plan.title;
      subtotal = Number(plan.price);
      productSnapshot = {
        id: plan.id,
        title: plan.title,
        branchName: branch.name_ar,
        description: plan.description,
        price: Number(plan.price),
        currency: plan.currency,
        usageMode: plan.usageMode,
        totalHours: plan.totalHours,
        dailyHoursLimit: plan.dailyHoursLimit,
        durationType: plan.durationType,
        durationMonths: plan.durationMonths,
      };
    }

    subtotal *= recipientPhones.length;
    tax = 0;
    const { discount: couponDiscount, finalAmount: total } =
      await this.resolveCouponDiscount(
        dto.couponCode,
        subtotal + tax,
        dto.branchId,
        userId,
        { productType: couponProductType, productId: dto.sourceProductId },
      );

    let senderDisplayName: string | null = null;
    if (sender) {
      senderDisplayName = sender.name || null;
    }

    const batchId = recipientPhones.length > 1 ? crypto.randomUUID() : null;
    const allocatedSubtotals = this.allocateCurrencyAmount(
      subtotal,
      recipientPhones.length,
    );
    const allocatedDiscounts = this.allocateCurrencyAmount(
      couponDiscount,
      recipientPhones.length,
    );
    const savedOrders = await this.dataSource.transaction(async (manager) => {
      const giftOrderRepo = manager.getRepository(GiftOrder);
      const orders: Array<{
        order: GiftOrder;
        token: string;
        claimUrl: string;
      }> = [];

      for (let index = 0; index < recipientPhones.length; index += 1) {
        const giftOrder = new GiftOrder();
        giftOrder.giftType = dto.giftType;
        giftOrder.branchId = dto.branchId;
        giftOrder.senderUserId = userId;
        giftOrder.recipientPhone = recipientPhones[index];
        giftOrder.normalizedRecipientPhone = normalizedPhones[index];
        giftOrder.showSenderInfo = dto.showSenderInfo ?? false;
        giftOrder.senderDisplayNameSnapshot = senderDisplayName ?? '';
        giftOrder.giftMessage = dto.giftMessage ?? '';
        giftOrder.sourceProductId = dto.sourceProductId;
        giftOrder.sourceProductSnapshot = productSnapshot;
        giftOrder.currency = 'SAR';
        giftOrder.subtotal = allocatedSubtotals[index];
        giftOrder.discount = allocatedDiscounts[index];
        giftOrder.tax = 0;
        giftOrder.total =
          allocatedSubtotals[index] - allocatedDiscounts[index];
        giftOrder.paymentStatus = GiftPaymentStatus.PENDING;
        giftOrder.giftStatus = GiftStatus.PENDING_CLAIM;
        giftOrder.whatsappMessageStatus = WhatsAppStatus.PENDING;
        giftOrder.metadata = {
          ...(dto.addOns ? { addOns: dto.addOns } : {}),
          ...(dto.holderName?.trim()
            ? { holderName: dto.holderName.trim() }
            : {}),
          ...(dto.holderImageUrl?.trim()
            ? { holderImageUrl: dto.holderImageUrl.trim() }
            : {}),
          ...(batchId
            ? {
                batchId,
                batchSize: recipientPhones.length,
                batchIndex: index,
              }
            : {}),
        };
        const claimLink = this.ensureClaimLink(giftOrder);
        const saved = await giftOrderRepo.save(giftOrder);
        orders.push({ order: saved, ...claimLink });
      }

      return orders;
    });

    const primary = savedOrders[0];

    // Record coupon redemption (best-effort, idempotent on gift order id).
    await this.couponsService.tryRedeem({
      code: dto.couponCode,
      userId,
      amount: subtotal,
      reference: primary.order.id,
      branchId: dto.branchId || undefined,
      productType: couponProductType,
      productId: dto.sourceProductId,
    });

    await Promise.all(
      savedOrders.map(({ order }) =>
        this.logEvent(order.id, 'gift_created', 'sender', userId, {
          giftType: dto.giftType,
          recipientPhone: order.normalizedRecipientPhone,
          branchId: dto.branchId,
          batchId,
        }),
      ),
    );

    return {
      id: primary.order.id,
      giftType: primary.order.giftType,
      giftStatus: primary.order.giftStatus,
      paymentStatus: primary.order.paymentStatus,
      total,
      currency: primary.order.currency,
      claimExpiresAt: primary.order.claimTokenExpiresAt,
      claimToken: primary.token,
      claimUrl: primary.claimUrl,
      orders: savedOrders.map(({ order, token, claimUrl }) => ({
        id: order.id,
        recipientPhone: order.normalizedRecipientPhone,
        claimToken: token,
        claimUrl,
      })),
    };
  }

  async logEvent(
    giftOrderId: string,
    eventType: string,
    actorType: string,
    actorId: string | null,
    payload: Record<string, any> | null,
  ): Promise<GiftOrderEvent> {
    const event = new GiftOrderEvent();
    event.giftOrderId = giftOrderId;
    event.eventType = eventType;
    event.actorType = actorType;
    event.actorId =
      actorId && String(actorId).trim().length > 0 ? String(actorId).trim() : null;
    event.payload = payload ?? {};
    return this.giftOrderEventRepo.save(event);
  }

  async getSentGifts(userId: string, query: ListGiftOrdersDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const qb = this.giftOrderRepo
      .createQueryBuilder('go')
      .leftJoinAndSelect('go.branch', 'branch')
      .leftJoinAndSelect('go.claimedByUser', 'claimedByUser')
      .where('go.senderUserId = :userId', { userId })
      .orderBy('go.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (query.status) {
      qb.andWhere('go.giftStatus = :status', { status: query.status });
    }

    const [items, total] = await qb.getManyAndCount();
    return {
      items: items.map((go) => ({
        id: go.id,
        giftType: go.giftType,
        sourceProductTitle: go.sourceProductSnapshot?.title ?? '',
        branchName: (go as any).branch?.name_ar ?? '',
        recipientPhoneMasked: maskPhone(go.recipientPhone),
        total: go.total,
        currency: go.currency,
        paymentStatus: go.paymentStatus,
        giftStatus: go.giftStatus,
        refundRequestStatus: go.refundRequestStatus,
        refundRequestedAt: go.refundRequestedAt,
        refundReviewedAt: go.refundReviewedAt,
        claimStatus: go.metadata?.claimStatus?.toString() ?? go.giftStatus,
        whatsappMessageStatus: go.whatsappMessageStatus,
        whatsappSentAt: go.whatsappSentAt,
        claimUrl: go.metadata?.claimUrl?.toString() ?? null,
        claimedByDisplayName: (go as any).claimedByUser?.name ?? null,
        claimExpiresAt: go.claimTokenExpiresAt,
        claimedAt: go.claimedAt,
        createdAt: go.createdAt,
      })),
      total,
      page,
      limit,
    };
  }

  async getReceivedGifts(userId: string, query: ListGiftOrdersDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const qb = this.giftOrderRepo
      .createQueryBuilder('go')
      .leftJoinAndSelect('go.branch', 'branch')
      .where('go.claimedByUserId = :userId', { userId })
      .orderBy('go.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (query.status) {
      qb.andWhere('go.giftStatus = :status', { status: query.status });
    }

    const [items, total] = await qb.getManyAndCount();
    return {
      items: items.map((go) => ({
        id: go.id,
        giftType: go.giftType,
        sourceProductTitle: go.sourceProductSnapshot?.title ?? '',
        branchName: (go as any).branch?.name_ar ?? '',
        senderDisplayName: go.showSenderInfo
          ? go.senderDisplayNameSnapshot
          : null,
        giftMessage: go.giftMessage || null,
        total: go.total,
        currency: go.currency,
        giftStatus: go.giftStatus,
        claimExpiresAt: go.claimTokenExpiresAt,
        claimable: false,
        claimedAt: go.claimedAt,
        finalAssetType: go.finalAssetType,
        finalAssetId: go.finalAssetId,
        createdAt: go.createdAt,
      })),
      total,
      page,
      limit,
    };
  }

  async getGiftDetails(userId: string, giftId: string) {
    const gift = await this.giftOrderRepo
      .createQueryBuilder('go')
      .leftJoinAndSelect('go.branch', 'branch')
      .where('go.id = :id', { id: giftId })
      .getOne();
    if (!gift) {
      throw new NotFoundException({
        code: 'GIFT_NOT_FOUND',
        message: 'Gift not found',
      });
    }

    const user = await this.userRepo.findOne({ where: { id: userId } });
    const isSender = gift.senderUserId === userId;
    const isRecipient = gift.claimedByUserId === user?.id;

    if (!isSender && !isRecipient) {
      throw new ForbiddenException({
        code: 'NOT_AUTHORIZED',
        message: 'Not authorized to view this gift',
      });
    }

    const viewerRole = isSender ? 'sender' : 'recipient';
    const branchName = (gift as any).branch?.name_ar ?? '';

    return {
      id: gift.id,
      giftType: gift.giftType,
      branchName,
      sourceProductTitle: gift.sourceProductSnapshot?.title ?? '',
      sourceProductSnapshot: gift.sourceProductSnapshot,
      giftMessage: gift.giftMessage || null,
      total: gift.total,
      currency: gift.currency,
      paymentStatus: gift.paymentStatus,
      giftStatus: gift.giftStatus,
      refundRequestStatus: gift.refundRequestStatus,
      refundRequestedAt: gift.refundRequestedAt,
      refundReviewedAt: gift.refundReviewedAt,
      refundRequestReason: isSender ? gift.refundRequestReason : null,
      refundReviewNote: isSender ? gift.refundReviewNote : null,
      claimStatus: gift.metadata?.claimStatus?.toString() ?? gift.giftStatus,
      claimExpiresAt: gift.claimTokenExpiresAt,
      whatsappMessageStatus: gift.whatsappMessageStatus,
      whatsappSentAt: gift.whatsappSentAt,
      claimUrl: isSender ? gift.metadata?.claimUrl?.toString() ?? null : null,
      claimedByDisplayName: gift.claimedByUserId === userId ? user?.name : null,
      claimedAt: gift.claimedAt,
      finalAssetType: gift.finalAssetType,
      finalAssetId: gift.finalAssetId,
      createdAt: gift.createdAt,
      viewerRole,
      senderDisplayName:
        viewerRole === 'recipient' && gift.showSenderInfo
          ? gift.senderDisplayNameSnapshot
          : null,
      recipientPhoneMasked:
        viewerRole === 'sender' ? maskPhone(gift.recipientPhone) : null,
    };
  }

  async claimGift(userId: string, giftId: string, dto: ClaimGiftDto) {
    const gift = await this.giftOrderRepo.findOne({ where: { id: giftId } });
    if (!gift) {
      throw new NotFoundException({
        code: 'GIFT_NOT_FOUND',
        message: 'Gift not found',
      });
    }

    if (gift.giftStatus === GiftStatus.CLAIMED) {
      throw new BadRequestException({
        code: 'ALREADY_CLAIMED',
        message: 'Gift has already been claimed',
      });
    }
    if (gift.giftStatus !== GiftStatus.PENDING_CLAIM) {
      throw new BadRequestException({
        code: 'GIFT_NOT_CLAIMABLE',
        message: 'Gift is not in a claimable state',
      });
    }
    if (this.isRefundPending(gift)) {
      throw new BadRequestException({
        code: 'GIFT_REFUND_PENDING',
        message: 'Gift cannot be claimed while a refund request is under review',
      });
    }
    if (gift.paymentStatus !== GiftPaymentStatus.PAID) {
      throw new BadRequestException({
        code: 'PAYMENT_NOT_COMPLETED',
        message: 'Gift payment has not been completed',
      });
    }
    if (gift.claimTokenExpiresAt && new Date() > gift.claimTokenExpiresAt) {
      throw new BadRequestException({
        code: 'GIFT_EXPIRED',
        message: 'Gift claim window has expired',
      });
    }

    if (gift.claimTokenHash) {
      if (!dto.claimToken?.trim()) {
        throw new BadRequestException({
          code: 'CLAIM_TOKEN_REQUIRED',
          message: 'Claim token is required',
        });
      }

      const tokenHash = crypto
        .createHash('sha256')
        .update(dto.claimToken.trim())
        .digest('hex');
      if (tokenHash !== gift.claimTokenHash) {
        throw new BadRequestException({
          code: 'INVALID_CLAIM_TOKEN',
          message: 'Invalid claim token',
        });
      }
    }

    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'User not found',
      });
    }

    // Bind the claim to the intended recipient. The claim token is a bearer
    // secret delivered over WhatsApp, but it does not prove WHO is claiming —
    // on its own, anyone holding the token (the sender who kept it, or anyone
    // the link was forwarded to) could redeem the gift onto their own account.
    // Require the caller's phone to match the recipient phone the gift was
    // addressed to.
    let claimerPhone: string | undefined;
    try {
      claimerPhone = user.phone
        ? this.encryption.decrypt(user.phone)
        : undefined;
    } catch {}
    if (!claimerPhone || !phonesMatch(claimerPhone, gift.recipientPhone)) {
      throw new ForbiddenException({
        code: 'RECIPIENT_MISMATCH',
        message: 'This gift can only be claimed by the intended recipient',
      });
    }

    // Atomically acquire the claim: only the request that transitions the gift
    // out of PENDING_CLAIM proceeds. Concurrent claims see affected=0 and are
    // rejected — this prevents a single paid gift being provisioned twice.
    const claimAcquired = await this.giftOrderRepo.update(
      { id: gift.id, giftStatus: GiftStatus.PENDING_CLAIM },
      {
        giftStatus: GiftStatus.CLAIMED,
        claimedByUserId: userId,
        claimedAt: new Date(),
      },
    );
    if (!claimAcquired.affected) {
      throw new BadRequestException({
        code: 'ALREADY_CLAIMED',
        message: 'Gift has already been claimed',
      });
    }

    let finalAssetType: FinalAssetType;
    let finalAssetId: string;

    try {
      if (gift.giftType === GiftType.OFFER) {
        const bookingResult = await this.offerBookingsService.createBooking(
          userId,
          {
            offerProductId: gift.sourceProductId,
            addOns: gift.metadata?.addOns,
            contactPhone: gift.recipientPhone,
            acceptedTerms: true,
          },
        );
        await this.offerBookingsService.confirmPayment(bookingResult.id);
        finalAssetType = FinalAssetType.OFFER_BOOKING;
        finalAssetId = bookingResult.id;
      } else {
        const purchaseResult =
          await this.subscriptionPurchasesService.createPurchase(
            userId,
            {
              subscriptionPlanId: gift.sourceProductId,
              acceptedTerms: true,
            },
            { allowMissingHolderImage: true },
          );
        if (purchaseResult.paymentRequired) {
          await this.subscriptionPurchasesService.confirmPayment(
            purchaseResult.id,
          );
        }
        finalAssetType = FinalAssetType.SUBSCRIPTION_PURCHASE;
        finalAssetId = purchaseResult.id;
      }
    } catch (error) {
      // Provisioning failed — release the claim so the recipient can retry.
      await this.giftOrderRepo.update(
        { id: gift.id },
        {
          giftStatus: GiftStatus.PENDING_CLAIM,
          claimedByUserId: null as any,
          claimedAt: null as any,
        },
      );
      if (error instanceof ConflictException) {
        throw new BadRequestException({
          code: 'ACTIVE_SUBSCRIPTION_CONFLICT',
          message:
            'Recipient already has an active subscription in this branch',
        });
      }
      throw error;
    }

    gift.giftStatus = GiftStatus.CLAIMED;
    gift.claimedByUserId = userId;
    gift.claimedAt = new Date();
    gift.finalAssetType = finalAssetType;
    gift.finalAssetId = finalAssetId;
    gift.metadata = {
      ...(gift.metadata || {}),
      claimStatus: GiftStatus.CLAIMED,
      openedAt: gift.metadata?.openedAt ?? new Date().toISOString(),
    };
    await this.giftOrderRepo.save(gift);

    await this.logEvent(gift.id, 'gift_claimed', 'recipient', userId, {
      claimedByUserId: userId,
      finalAssetType,
      finalAssetId,
    });

    await this.notificationsService
      .enqueue({
        type: 'GIFT_CLAIMED',
        to: { userId: gift.senderUserId },
        data: { productTitle: gift.sourceProductSnapshot?.title ?? '' },
        channels: ['push'],
        lang: 'ar',
      })
      .catch((err) =>
        this.logger.warn(`Failed to notify sender: ${err.message}`),
      );

    return {
      id: gift.id,
      giftStatus: gift.giftStatus,
      claimedAt: gift.claimedAt,
      finalAsset: {
        type: finalAssetType,
        id: finalAssetId,
        redirectPath:
          finalAssetType === FinalAssetType.OFFER_BOOKING
            ? `/offers/bookings/${finalAssetId}`
            : `/subscriptions/purchases/${finalAssetId}`,
      },
    };
  }

  async resolveClaimToken(token: string) {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    const gift = await this.giftOrderRepo
      .createQueryBuilder('go')
      .leftJoinAndSelect('go.branch', 'branch')
      .where('go.claimTokenHash = :hash', { hash: tokenHash })
      .getOne();

    if (!gift) {
      throw new NotFoundException({
        code: 'TOKEN_NOT_FOUND',
        message: 'No gift found with this token',
      });
    }

    const isExpired =
      gift.claimTokenExpiresAt != null && new Date() > gift.claimTokenExpiresAt;

    gift.metadata = {
      ...(gift.metadata || {}),
      openedAt: gift.metadata?.openedAt ?? new Date().toISOString(),
      claimStatus: gift.metadata?.claimStatus?.toString() ?? gift.giftStatus,
    };
    await this.giftOrderRepo.save(gift);

    const branchName = (gift as any).branch?.name_ar ?? '';
    return {
      giftOrderId: gift.id,
      giftType: gift.giftType,
      branchId: gift.branchId,
      sourceProductTitle: gift.sourceProductSnapshot?.title ?? '',
      branchName,
      senderDisplayName: gift.showSenderInfo
        ? gift.senderDisplayNameSnapshot
        : null,
      giftMessage: gift.giftMessage || null,
      status: isExpired ? GiftStatus.EXPIRED : gift.giftStatus,
      paymentStatus: gift.paymentStatus,
      claimExpiresAt: gift.claimTokenExpiresAt,
      claimable:
        !isExpired &&
        gift.giftStatus === GiftStatus.PENDING_CLAIM &&
        gift.refundRequestStatus !== GiftRefundRequestStatus.PENDING &&
        gift.paymentStatus === GiftPaymentStatus.PAID,
      finalAssetType: gift.finalAssetType,
      finalAssetId: gift.finalAssetId,
    };
  }

  async resendInvite(userId: string, giftId: string) {
    const gift = await this.giftOrderRepo.findOne({ where: { id: giftId } });
    if (!gift) {
      throw new NotFoundException({
        code: 'GIFT_NOT_FOUND',
        message: 'Gift not found',
      });
    }

    if (gift.senderUserId !== userId) {
      throw new ForbiddenException({
        code: 'NOT_AUTHORIZED',
        message: 'You can only resend invites for your own gifts',
      });
    }

    if (gift.giftStatus === GiftStatus.CLAIMED) {
      throw new BadRequestException({
        code: 'GIFT_ALREADY_CLAIMED',
        message: 'This gift has already been claimed',
      });
    }

    if (gift.giftStatus === GiftStatus.CANCELLED) {
      throw new BadRequestException({
        code: 'GIFT_CANCELLED',
        message: 'This gift has been cancelled',
      });
    }
    if (this.isRefundPending(gift)) {
      throw new BadRequestException({
        code: 'GIFT_REFUND_PENDING',
        message: 'This gift has a pending refund request under review',
      });
    }

    if (gift.paymentStatus !== GiftPaymentStatus.PAID) {
      throw new BadRequestException({
        code: 'PAYMENT_NOT_COMPLETED',
        message: 'Payment has not been completed for this gift',
      });
    }
    if (
      gift.giftStatus === GiftStatus.EXPIRED ||
      (gift.claimTokenExpiresAt && new Date() > gift.claimTokenExpiresAt)
    ) {
      throw new BadRequestException({
        code: 'GIFT_EXPIRED',
        message: 'Gift claim window has expired',
      });
    }

    return this.dispatchGiftInvite(gift.id, 'manual_resend', userId);
  }

  async cancelGift(userId: string, giftId: string, dto?: CancelGiftDto) {
    const gift = await this.giftOrderRepo.findOne({ where: { id: giftId } });
    if (!gift) {
      throw new NotFoundException({
        code: 'GIFT_NOT_FOUND',
        message: 'Gift not found',
      });
    }

    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'User not found',
      });
    }

    const isSender = gift.senderUserId === userId;
    const isAdmin = user.roles?.includes(UserRole.ADMIN) ?? false;

    if (!isSender && !isAdmin) {
      throw new ForbiddenException({
        code: 'NOT_AUTHORIZED',
        message: 'You can only cancel your own gifts or need admin privileges',
      });
    }

    if (gift.giftStatus !== GiftStatus.PENDING_CLAIM) {
      throw new BadRequestException({
        code: 'GIFT_NOT_CANCELLABLE',
        message: 'Only pending gifts can be cancelled',
      });
    }

    if (gift.refundRequestStatus === GiftRefundRequestStatus.PENDING) {
      throw new BadRequestException({
        code: 'REFUND_REQUEST_ALREADY_PENDING',
        message: 'A refund request is already pending admin review',
      });
    }

    if (gift.paymentStatus !== GiftPaymentStatus.PAID) {
      throw new BadRequestException({
        code: 'PAYMENT_NOT_COMPLETED',
        message: 'Only paid gifts can be cancelled',
      });
    }

    const payment = await this.paymentRepo.findOne({
      where: { giftOrderId: giftId, status: PaymentStatus.COMPLETED },
    });

    if (!payment) {
      throw new NotFoundException({
        code: 'PAYMENT_NOT_FOUND',
        message: 'No completed payment found for this gift',
      });
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const requestedAt = new Date();
      gift.refundRequestStatus = GiftRefundRequestStatus.PENDING;
      gift.refundRequestedAt = requestedAt;
      gift.refundRequestedByUserId = userId;
      gift.refundRequestReason = dto?.reason ?? null;
      gift.refundReviewedAt = null;
      gift.refundReviewedByUserId = null;
      gift.refundReviewNote = null;
      gift.refundWalletReference = null;
      gift.metadata = {
        ...(gift.metadata || {}),
        claimStatus: gift.metadata?.claimStatus?.toString() ?? gift.giftStatus,
        refundRequestedAt: requestedAt.toISOString(),
      };
      await queryRunner.manager.save(gift);

      await this.logEvent(
        gift.id,
        'gift_refund_requested',
        isSender ? 'sender' : 'admin',
        userId,
        {
          reason: dto?.reason,
          paymentId: payment.id,
          refundInitiated: false,
        },
      );

      await queryRunner.commitTransaction();

      await this.notificationsService
        .enqueue({
          type: 'GIFT_EXPIRED',
          to: { userId: gift.senderUserId },
          data: {
            productTitle: gift.sourceProductSnapshot?.title ?? '',
            reason: 'تم إلغاء الهدية وإعادة المبلغ',
          },
          channels: ['push'],
          lang: 'ar',
        })
        .catch((err) =>
          this.logger.warn(
            `Failed to notify sender about cancellation: ${err.message}`,
          ),
        );

      return {
        id: gift.id,
        giftStatus: gift.giftStatus,
        paymentStatus: gift.paymentStatus,
        refundRequestStatus: GiftRefundRequestStatus.PENDING,
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  async listRefundRequests(query: {
    status?: GiftRefundRequestStatus;
    query?: string;
    page?: number;
    limit?: number;
  }) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const qb = this.giftOrderRepo
      .createQueryBuilder('go')
      .leftJoinAndSelect('go.branch', 'branch')
      .leftJoinAndSelect('go.senderUser', 'senderUser')
      .where('go.refundRequestStatus != :none', {
        none: GiftRefundRequestStatus.NONE,
      })
      .orderBy('go.refundRequestedAt', 'DESC', 'NULLS LAST')
      .addOrderBy('go.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (query.status) {
      qb.andWhere('go.refundRequestStatus = :status', { status: query.status });
    }

    if (query.query?.trim()) {
      const search = `%${query.query.trim().toLowerCase()}%`;
      qb.andWhere(
        `(
          LOWER(COALESCE(senderUser.name, '')) LIKE :search OR
          LOWER(COALESCE(go.normalizedRecipientPhone, '')) LIKE :search OR
          LOWER(COALESCE(go.sourceProductSnapshot->>'title', '')) LIKE :search
        )`,
        { search },
      );
    }

    const [items, total] = await qb.getManyAndCount();

    return {
      items: items.map((gift) => ({
        id: gift.id,
        giftType: gift.giftType,
        giftStatus: gift.giftStatus,
        paymentStatus: gift.paymentStatus,
        refundRequestStatus: gift.refundRequestStatus,
        refundRequestedAt: gift.refundRequestedAt,
        refundRequestedByUserId: gift.refundRequestedByUserId,
        refundRequestReason: gift.refundRequestReason,
        refundReviewedAt: gift.refundReviewedAt,
        refundReviewedByUserId: gift.refundReviewedByUserId,
        refundReviewNote: gift.refundReviewNote,
        branchName: (gift as any).branch?.name_ar ?? '',
        senderName: (gift as any).senderUser?.name ?? null,
        senderUserId: gift.senderUserId,
        recipientPhoneMasked: maskPhone(gift.recipientPhone),
        sourceProductTitle: gift.sourceProductSnapshot?.title ?? '',
        total: Number(gift.total),
        currency: gift.currency,
        createdAt: gift.createdAt,
      })),
      total,
      page,
      limit,
    };
  }

  async approveRefundRequest(
    adminUserId: string,
    giftId: string,
    note?: string,
  ) {
    const admin = await this.userRepo.findOne({ where: { id: adminUserId } });
    if (!admin || !(admin.roles?.includes(UserRole.ADMIN) ?? false)) {
      throw new ForbiddenException({
        code: 'NOT_AUTHORIZED',
        message: 'Admin privileges required',
      });
    }

    const gift = await this.giftOrderRepo.findOne({ where: { id: giftId } });
    if (!gift) {
      throw new NotFoundException({
        code: 'GIFT_NOT_FOUND',
        message: 'Gift not found',
      });
    }

    if (gift.refundRequestStatus !== GiftRefundRequestStatus.PENDING) {
      throw new BadRequestException({
        code: 'REFUND_REQUEST_NOT_PENDING',
        message: 'Refund request is not pending review',
      });
    }

    const payment = await this.paymentRepo.findOne({
      where: { giftOrderId: giftId, status: PaymentStatus.COMPLETED },
    });

    if (!payment) {
      throw new NotFoundException({
        code: 'PAYMENT_NOT_FOUND',
        message: 'No completed payment found for this gift',
      });
    }

    const refundedAt = new Date();
    const refundAmount = Number(payment.amount);
    const walletReference = `gift_refund_${gift.id}`;
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      await this.walletService.creditWallet(
        gift.senderUserId,
        refundAmount,
        {
          reference: walletReference,
          metadata: {
            flowType: 'gift_refund',
            giftOrderId: gift.id,
            paymentId: payment.id,
            approvedByUserId: adminUserId,
          },
        },
        queryRunner.manager,
      );

      payment.refundedAmount = refundAmount;
      payment.refundedAt = refundedAt;
      payment.status = PaymentStatus.REFUNDED;
      await queryRunner.manager.save(payment);

      gift.paymentStatus = GiftPaymentStatus.REFUNDED;
      gift.giftStatus = GiftStatus.CANCELLED;
      gift.refundRequestStatus = GiftRefundRequestStatus.APPROVED;
      gift.refundReviewedAt = refundedAt;
      gift.refundReviewedByUserId = adminUserId;
      gift.refundReviewNote = note ?? null;
      gift.refundWalletReference = walletReference;
      gift.metadata = {
        ...(gift.metadata || {}),
        claimStatus: GiftStatus.CANCELLED,
        refundApprovedAt: refundedAt.toISOString(),
        refundWalletReference: walletReference,
      };
      await queryRunner.manager.save(gift);

      await queryRunner.commitTransaction();
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }

    await this.logEvent(gift.id, 'gift_refund_approved', 'admin', adminUserId, {
      note: note ?? null,
      walletReference,
      amount: refundAmount,
    });

    await this.notificationsService
      .enqueue({
        type: 'GIFT_EXPIRED',
        to: { userId: gift.senderUserId },
        data: {
          productTitle: gift.sourceProductSnapshot?.title ?? '',
          reason: 'Refund approved and credited to your wallet',
        },
        channels: ['push'],
        lang: 'ar',
      })
      .catch((err) =>
        this.logger.warn(
          `Failed to notify sender about refund approval: ${err.message}`,
        ),
      );

    return {
      id: gift.id,
      giftStatus: GiftStatus.CANCELLED,
      paymentStatus: GiftPaymentStatus.REFUNDED,
      refundRequestStatus: GiftRefundRequestStatus.APPROVED,
      refundWalletReference: walletReference,
    };
  }

  async rejectRefundRequest(
    adminUserId: string,
    giftId: string,
    note?: string,
  ) {
    const admin = await this.userRepo.findOne({ where: { id: adminUserId } });
    if (!admin || !(admin.roles?.includes(UserRole.ADMIN) ?? false)) {
      throw new ForbiddenException({
        code: 'NOT_AUTHORIZED',
        message: 'Admin privileges required',
      });
    }

    const gift = await this.giftOrderRepo.findOne({ where: { id: giftId } });
    if (!gift) {
      throw new NotFoundException({
        code: 'GIFT_NOT_FOUND',
        message: 'Gift not found',
      });
    }

    if (gift.refundRequestStatus !== GiftRefundRequestStatus.PENDING) {
      throw new BadRequestException({
        code: 'REFUND_REQUEST_NOT_PENDING',
        message: 'Refund request is not pending review',
      });
    }

    gift.refundRequestStatus = GiftRefundRequestStatus.REJECTED;
    gift.refundReviewedAt = new Date();
    gift.refundReviewedByUserId = adminUserId;
    gift.refundReviewNote = note ?? null;
    gift.metadata = {
      ...(gift.metadata || {}),
      refundRejectedAt: new Date().toISOString(),
    };
    await this.giftOrderRepo.save(gift);

    await this.logEvent(gift.id, 'gift_refund_rejected', 'admin', adminUserId, {
      note: note ?? null,
    });

    await this.notificationsService
      .enqueue({
        type: 'GIFT_EXPIRED',
        to: { userId: gift.senderUserId },
        data: {
          productTitle: gift.sourceProductSnapshot?.title ?? '',
          reason: 'Refund request was reviewed and not approved',
        },
        channels: ['push'],
        lang: 'ar',
      })
      .catch((err) =>
        this.logger.warn(
          `Failed to notify sender about refund rejection: ${err.message}`,
        ),
      );

    return {
      id: gift.id,
      giftStatus: gift.giftStatus,
      paymentStatus: gift.paymentStatus,
      refundRequestStatus: GiftRefundRequestStatus.REJECTED,
    };
  }
}
