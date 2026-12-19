import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
  forwardRef,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Repository,
  DataSource,
  EntityManager,
  QueryRunner,
  In,
  Not,
} from 'typeorm';
import {
  Payment,
  PaymentMethod,
  PaymentStatus,
} from '../../database/entities/payment.entity';
import {
  EventRequest,
  EventRequestStatus,
} from '../../database/entities/event-request.entity';
import {
  SchoolTripRequest,
  TripRequestStatus,
} from '../../database/entities/school-trip-request.entity';
import { Booking, BookingStatus } from '../../database/entities/booking.entity';
import { Ticket, TicketStatus } from '../../database/entities/ticket.entity';
import { CreatePaymentIntentDto } from './dto/create-intent.dto';
import { ConfirmPaymentDto } from './dto/confirm-payment.dto';
import { WebhookEventDto } from './dto/webhook-event.dto';
import { RefundDto } from './dto/refund.dto';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { RedisService } from '../../utils/redis.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AdminNotificationsService } from '../admin-notifications/admin-notifications.service';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { RealtimeGateway } from '../../realtime/realtime.gateway';
import { BookingsService } from '../bookings/bookings.service';
import { MoyasarService } from '../../integrations/moyasar/moyasar.service';
import { MoyasarPaymentSource } from '../../integrations/moyasar/moyasar.client';
import { WalletService } from '../wallet/wallet.service';
import { QRCodeService } from '../../utils/qr-code.service';
import { resolveEventTicketWindow } from '../../utils/event-ticket-window.util';
import { OfferBookingsService } from '../offer-bookings/offer-bookings.service';
import { SubscriptionPurchasesService } from '../subscription-purchases/subscription-purchases.service';
import {
  CouponsService,
  offerCouponProductType,
} from '../coupons/coupons.service';
import type { CouponProductType } from '../../database/entities/coupon.entity';
import { InvoiceQueueService } from '../invoicing/invoice-queue.service';
import {
  OfferBooking,
  OfferBookingPaymentStatus,
  OfferBookingStatus,
} from '../../database/entities/offer-booking.entity';
import {
  SubscriptionPurchase,
  SubscriptionPurchasePaymentStatus,
  SubscriptionPurchaseStatus,
} from '../../database/entities/subscription-purchase.entity';
import {
  SubscriptionPlan,
  SubscriptionUsageMode,
} from '../../database/entities/subscription-plan.entity';
import {
  OfferCategory,
  OfferProduct,
} from '../../database/entities/offer-product.entity';
import {
  OfferTicket,
  OfferTicketKind,
  OfferTicketStatus,
} from '../../database/entities/offer-ticket.entity';
import {
  GiftOrder,
  GiftPaymentStatus,
  GiftStatus,
  WhatsAppStatus,
} from '../../database/entities/gift-order.entity';
import { TripsService } from '../trips/trips.service';
import { EventsService } from '../events/events.service';
import { GiftOrdersService } from '../gift-orders/gift-orders.service';
import { ReferralsService } from '../referrals/referrals.service';
import { RewardsService } from '../rewards/rewards.service';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    @InjectRepository(Payment)
    private readonly paymentRepository: Repository<Payment>,
    @InjectRepository(Booking)
    private readonly bookingRepository: Repository<Booking>,
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
    private readonly redisService: RedisService,
    private readonly notifications: NotificationsService,
    private readonly adminNotifications: AdminNotificationsService,
    private readonly loyalty: LoyaltyService,
    @Inject(forwardRef(() => TripsService))
    private readonly tripsService: TripsService,
    private readonly eventsService: EventsService,
    @Inject(forwardRef(() => GiftOrdersService))
    private readonly giftOrdersService?: GiftOrdersService,
    private readonly realtime?: RealtimeGateway,
    private readonly bookings?: BookingsService,
    private readonly moyasarService?: MoyasarService,
    private readonly walletService?: WalletService,
    private readonly qrCodeService?: QRCodeService,
    private readonly offerBookingsService?: OfferBookingsService,
    private readonly subscriptionPurchasesService?: SubscriptionPurchasesService,
    private readonly couponsService?: CouponsService,
    @Optional()
    private readonly invoiceQueue?: InvoiceQueueService,
    @Optional()
    private readonly referralsService?: ReferralsService,
    @Optional()
    private readonly rewards?: RewardsService,
  ) {}

  /**
   * Fire-and-forget: queue ZATCA e-invoice issuance for a completed payment.
   * Never throws — invoicing must not affect the payment flow. The invoicing
   * service itself decides whether the payment is an invoiceable supply.
   */
  private queueEInvoice(paymentId?: string | null): void {
    if (!paymentId || !this.invoiceQueue) return;
    this.invoiceQueue.enqueue(paymentId).catch((e) => {
      this.logger.warn(
        `Failed to enqueue e-invoice for payment ${paymentId}: ${
          e?.message || e
        }`,
      );
    });
  }

  /**
   * Whether to skip real payment-gateway verification.
   *
   * Bypass is a DEV-ONLY convenience (no Moyasar keys locally). It is
   * force-disabled in production regardless of env flags, so a misconfigured
   * deployment (e.g. PAYMENTS_BYPASS=true or a missing secret key) can never
   * accept an unverified payment and hand out free bookings/subscriptions.
   */
  private isPaymentBypassEnabled(): boolean {
    const nodeEnv = (
      this.configService.get<string>('NODE_ENV') || ''
    ).toLowerCase();
    if (nodeEnv === 'production') {
      return false;
    }
    return (
      !this.configService.get<string>('MOYASAR_SECRET_KEY') ||
      (this.configService.get<string>('PAYMENTS_BYPASS') || '').toString() ===
        'true'
    );
  }

  private normalizePaymentJson(value: unknown): Record<string, any> | null {
    if (!value) return null;
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        return null;
      }
    }
    return typeof value === 'object' ? (value as Record<string, any>) : null;
  }

  private serializePaymentJson(value: Record<string, any> | null | undefined) {
    if (!value) return null;
    return JSON.stringify(value);
  }

  private stablePayloadHash(payload: unknown): string {
    return crypto
      .createHash('sha256')
      .update(JSON.stringify(payload ?? {}))
      .digest('hex')
      .slice(0, 32);
  }

  /** Validate a pay-first coupon (incl. per-user limit) before the charge. */
  private async previewPayFirstCoupon(
    code: string | undefined | null,
    amount: number,
    branchId: string | null | undefined,
    userId: string,
    product: { productType: CouponProductType; productId?: string | null },
  ): Promise<{ code: string | null; discount: number; finalAmount: number }> {
    const trimmed = code?.trim();
    if (!trimmed || amount <= 0) {
      return { code: null, discount: 0, finalAmount: amount };
    }
    if (!this.couponsService) {
      throw new BadRequestException('Coupons service not available');
    }
    const preview = await this.couponsService.preview(trimmed, amount, {
      branchId: branchId || undefined,
      userId,
      ...product,
    });
    if (!preview.valid) {
      throw new BadRequestException('Invalid or expired coupon code');
    }
    const discount = Number(preview.discountAmount ?? 0);
    return {
      code: trimmed,
      discount,
      finalAmount: Number(
        preview.finalAmount ?? Math.max(0, amount - discount),
      ),
    };
  }

  /**
   * Record a coupon redemption inside the post-payment transaction (idempotent
   * on reference). Never throws: a recording issue must not roll back a paid
   * purchase; previewPayFirstCoupon at intent time is the enforcement gate.
   */
  private async redeemPayFirstCoupon(
    manager: any,
    params: {
      code?: string | null;
      userId: string;
      amount: number;
      reference: string;
      branchId?: string | null;
      productType: CouponProductType;
      productId?: string | null;
    },
  ): Promise<void> {
    if (!params.code || !this.couponsService) return;
    try {
      await this.couponsService.redeem(
        {
          code: params.code,
          userId: params.userId,
          amount: Number(params.amount),
          reference: params.reference,
          branchId: params.branchId || undefined,
          productType: params.productType,
          productId: params.productId,
        },
        manager,
      );
    } catch (e) {
      this.logger.warn(
        `Coupon redemption recording failed (ref=${params.reference}): ${
          e?.message || e
        }`,
      );
    }
  }

  private getPendingFlowContext(payment: Payment): Record<string, any> | null {
    const context = this.normalizePaymentJson(payment.webhookData);
    if (!context) return null;
    if (context.flowType == null) return null;
    return context;
  }

  /**
   * Resolve the paying user for loyalty / referral side-effects.
   * Payment rows do not store userId; ownership lives on the linked entity
   * or in deferred-flow webhookData.
   */
  private async resolvePaymentUserId(payment: Payment): Promise<string | null> {
    const ctx = this.getPendingFlowContext(payment);
    if (ctx?.userId && typeof ctx.userId === 'string') {
      return ctx.userId;
    }
    if (payment.bookingId) {
      const booking =
        payment.booking ||
        (await this.bookingRepository.findOne({
          where: { id: payment.bookingId },
        }));
      if (booking?.userId) return booking.userId;
    }
    if (payment.subscriptionPurchaseId) {
      const purchase = await this.dataSource
        .getRepository(SubscriptionPurchase)
        .findOne({ where: { id: payment.subscriptionPurchaseId } });
      if (purchase?.userId) return purchase.userId;
    }
    if (payment.offerBookingId) {
      const offer = await this.dataSource
        .getRepository(OfferBooking)
        .findOne({ where: { id: payment.offerBookingId } });
      if (offer?.userId) return offer.userId;
    }
    if (payment.giftOrderId) {
      const gift = await this.dataSource
        .getRepository(GiftOrder)
        .findOne({ where: { id: payment.giftOrderId } });
      if (gift?.senderUserId) return gift.senderUserId;
    }
    if (payment.eventRequestId) {
      const event = await this.dataSource
        .getRepository(EventRequest)
        .findOne({ where: { id: payment.eventRequestId } });
      if (event?.requesterId) return event.requesterId;
    }
    if (payment.tripRequestId) {
      const trip = await this.dataSource
        .getRepository(SchoolTripRequest)
        .findOne({ where: { id: payment.tripRequestId } });
      if (trip?.requesterId) return trip.requesterId;
    }
    return null;
  }

  /**
   * Award loyalty for a completed payment. Idempotent per paymentId so
   * webhook + client confirm (or re-confirm) cannot double-credit.
   * Skips wallet recharges and zero/negative amounts.
   */
  private async awardLoyaltyForPayment(
    payment: Payment,
    userId?: string | null,
    relatedBookingId?: string | null,
  ): Promise<void> {
    const ctx = this.getPendingFlowContext(payment);
    if (ctx?.flowType === 'wallet_recharge') {
      return;
    }
    const resolvedUserId = userId || (await this.resolvePaymentUserId(payment));
    if (!resolvedUserId) {
      this.logger.warn(
        `Skipping loyalty award: no user for payment ${payment.id}`,
      );
      return;
    }
    const amount = Number(payment.amount);
    if (!(amount > 0)) {
      return;
    }
    try {
      await this.loyalty.awardPoints(
        resolvedUserId,
        amount,
        relatedBookingId || payment.bookingId || undefined,
        payment.id,
      );
    } catch (e) {
      this.logger.error(
        `Failed to award loyalty for payment ${payment.id}: ${e?.message || e}`,
      );
    }
  }

  private async syncSchoolTripBookingAfterPayment(
    queryRunner: QueryRunner,
    payment: Payment,
    tripRequest: SchoolTripRequest,
    newPaidAmount: number,
    remainingAmount: number,
  ): Promise<Booking | null> {
    const manager = queryRunner.manager;
    const existingTripBooking = await manager
      .createQueryBuilder(Booking, 'booking')
      .where("booking.metadata->>'tripRequestId' = :id", {
        id: tripRequest.id,
      })
      .andWhere('booking.status != :cancelled', {
        cancelled: BookingStatus.CANCELLED,
      })
      .getOne();

    if (existingTripBooking) {
      const booking = existingTripBooking;
      booking.metadata = {
        ...(booking.metadata || {}),
        amountPaid: newPaidAmount,
        remainingAmount,
      };
      await manager.save(booking);
      payment.bookingId = booking.id;
      await manager.save(payment);

      if (remainingAmount === 0) {
        tripRequest.status = TripRequestStatus.COMPLETED;
        await manager.save(tripRequest);
      }
      return booking;
    }

    const studentsList = tripRequest.studentsList || [];
    const studentsCount =
      studentsList.length > 0
        ? studentsList.length
        : tripRequest.studentsCount || 0;
    const adultsCount = tripRequest.accompanyingAdults || 0;
    const totalPersons = studentsCount + adultsCount;

    const slotStartLabel =
      tripRequest.selectedTimeSlot || tripRequest.preferredTime;
    let tripStartTime = tripRequest.preferredDate;
    if (slotStartLabel) {
      const [start] = slotStartLabel.split('-');
      const [hour, minute] = start.split(':').map(Number);
      const preferredDate = new Date(tripRequest.preferredDate);
      tripStartTime = new Date(
        preferredDate.getFullYear(),
        preferredDate.getMonth(),
        preferredDate.getDate(),
        hour,
        minute,
        0,
        0,
      );
    }

    const newBooking = manager.create(Booking, {
      userId: tripRequest.requesterId,
      branchId: (tripRequest as any).branchId,
      startTime: tripStartTime,
      durationHours: tripRequest.durationHours || 2,
      persons: totalPersons,
      totalPrice: tripRequest.totalAmount || tripRequest.quotedPrice || 0,
      status: BookingStatus.CONFIRMED,
      addOns: (tripRequest.addOns || []).map((item: any) => ({
        id: item.id,
        name: item.name ?? '',
        price: Number(item.price ?? 0),
        quantity: Number(item.quantity ?? 1),
      })),
      metadata: {
        tripType: 'school',
        tripRequestId: tripRequest.id,
        paymentOption: tripRequest.paymentOption,
        amountPaid: newPaidAmount,
        remainingAmount,
      },
    });
    const savedBooking = await manager.save(newBooking);

    payment.bookingId = savedBooking.id;
    await manager.save(payment);

    const tripQrPayload = `trip_${savedBooking.id}`;
    const tripQrTokenHash = this.qrCodeService
      ? this.qrCodeService.generateQRTokenHash(tripQrPayload)
      : crypto.createHash('sha256').update(tripQrPayload).digest('hex');
    const holderName =
      studentsList.length > 0
        ? `${studentsList[0]?.name || tripRequest.schoolName} +${Math.max(
            0,
            totalPersons - 1,
          )}`
        : tripRequest.schoolName;

    const groupTicket = manager.create(Ticket, {
      bookingId: savedBooking.id,
      qrTokenHash: tripQrTokenHash,
      status: TicketStatus.VALID,
      personCount: totalPersons,
      holderName,
      validFrom: null,
      validUntil: null,
      metadata: {
        tripType: 'school',
        studentsCount,
        adultsCount,
        totalPersons,
        schoolName: tripRequest.schoolName,
        preferredDate:
          tripRequest.preferredDate?.toISOString?.() ??
          tripRequest.preferredDate,
        preferredTime: tripRequest.preferredTime,
        selectedTimeSlot: tripRequest.selectedTimeSlot,
      },
    });
    await manager.save(groupTicket);

    if (remainingAmount === 0) {
      tripRequest.status = TripRequestStatus.COMPLETED;
      await manager.save(tripRequest);
    }

    await this.notifications.enqueue({
      type: 'TICKETS_ISSUED',
      to: { userId: tripRequest.requesterId },
      data: {
        bookingId: savedBooking.id,
        tripRequestId: tripRequest.id,
        ticketsCount: 1,
      },
      channels: ['sms', 'push'],
    });

    return savedBooking;
  }

  private async ensureEventSlotStillAvailable(
    manager: EntityManager,
    eventRequest: EventRequest,
  ): Promise<void> {
    const eventStart = new Date(eventRequest.startTime);
    const eventEnd = new Date(
      eventStart.getTime() +
        Number(eventRequest.durationHours || 0) * 60 * 60 * 1000,
    );

    const blockingEventStatuses = [
      EventRequestStatus.PAID,
      EventRequestStatus.DEPOSIT_PAID,
      EventRequestStatus.CONFIRMED,
    ];
    const blockingBookingStatuses = [
      BookingStatus.PENDING,
      BookingStatus.CONFIRMED,
      BookingStatus.COMPLETED,
    ];

    const conflictingEvent = await manager
      .getRepository(EventRequest)
      .createQueryBuilder('event')
      .where('event.branchId = :branchId', { branchId: eventRequest.branchId })
      .andWhere('event.id != :eventRequestId', {
        eventRequestId: eventRequest.id,
      })
      .andWhere('event.status IN (:...statuses)', {
        statuses: blockingEventStatuses,
      })
      .andWhere('event.startTime < :endTime', { endTime: eventEnd })
      .andWhere(
        "(event.startTime + (event.durationHours || ' hours')::interval) > :startTime",
        { startTime: eventStart },
      )
      .getOne();

    if (conflictingEvent) {
      throw new BadRequestException(
        'هذا الموعد للفعالية الخاصة تم حجزه للتو من مستخدم آخر',
      );
    }

    const conflictingBooking = await manager
      .getRepository(Booking)
      .createQueryBuilder('booking')
      .where('booking.branchId = :branchId', {
        branchId: eventRequest.branchId,
      })
      .andWhere('booking.status IN (:...statuses)', {
        statuses: blockingBookingStatuses,
      })
      .andWhere('booking.startTime < :endTime', { endTime: eventEnd })
      .andWhere(
        "(booking.startTime + (booking.durationHours || ' hours')::interval) > :startTime",
        { startTime: eventStart },
      )
      .getOne();

    if (conflictingBooking) {
      throw new BadRequestException(
        'هذا الموعد للفعالية الخاصة تم حجزه للتو من مستخدم آخر',
      );
    }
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

  private resolveOfferAddOns(
    offer: OfferProduct,
    selected?: { id: string; quantity: number }[],
  ) {
    const catalog = new Map(
      (offer.includedAddOns || []).map((item: any) => [
        item.addonId,
        {
          id: item.addonId,
          name: item.name,
          price: Number(item.price || 0),
        },
      ]),
    );

    if (!selected?.length) {
      return [];
    }

    return selected.map((addOn) => {
      const matched = catalog.get(addOn.id);
      if (!matched) {
        throw new BadRequestException(
          `Selected add-on is not available: ${addOn.id}`,
        );
      }

      return {
        id: matched.id,
        name: matched.name,
        price: matched.price,
        quantity: addOn.quantity,
      };
    });
  }

  private async createOfferBookingAfterPayment(
    queryRunner: any,
    userId: string,
    context: Record<string, any>,
  ): Promise<OfferBooking> {
    const offerRepo = queryRunner.manager.getRepository(OfferProduct);
    const bookingRepo = queryRunner.manager.getRepository(OfferBooking);
    const ticketRepo = queryRunner.manager.getRepository(OfferTicket);

    const offer = await offerRepo.findOne({
      where: { id: context.offerProductId },
    });
    if (!offer) throw new NotFoundException('Offer product not found');
    if (!offer.isActive) throw new BadRequestException('Offer is not active');

    const now = new Date();
    if (offer.startsAt && offer.startsAt > now) {
      throw new BadRequestException('Offer is not available yet');
    }
    if (offer.endsAt && offer.endsAt < now) {
      throw new BadRequestException('Offer has expired');
    }
    if (!context.acceptedTerms) {
      throw new BadRequestException(
        'Offer terms and conditions must be accepted',
      );
    }

    if (!offer.canRepeatInSameOrder) {
      const existingBooking = await bookingRepo.findOne({
        where: {
          userId,
          offerProductId: offer.id,
          status: OfferBookingStatus.ACTIVE,
        },
      });
      if (existingBooking) {
        throw new BadRequestException(
          'Cannot repeat this offer — an active booking already exists',
        );
      }
    }

    const selectedAddOns = this.resolveOfferAddOns(offer, context.addOns);

    const subtotal = Number(offer.price);
    const addonsTotal = selectedAddOns.reduce(
      (sum, item) => sum + item.price * item.quantity,
      0,
    );
    const grossTotal = subtotal + addonsTotal;
    // Discount was validated at intent time and is already reflected in the charge.
    const totalPrice = Math.max(
      0,
      grossTotal - Number(context.couponDiscount ?? 0),
    );

    const buildOfferTypeSummary = () => {
      if (offer.offerCategory === OfferCategory.HOUR_BASED) {
        const duration = Number(offer.hoursConfig?.durationHours || 0);
        const bonus = Number(offer.hoursConfig?.bonusHours || 0);
        const isOpenTime = offer.hoursConfig?.isOpenTime === true;
        if (isOpenTime) return 'open_time';
        if (duration > 0 && bonus > 0) return `${duration}_plus_${bonus}_hours`;
        if (duration > 0) return `${duration}_hours`;
      }

      const paid = Number(offer.ticketConfig?.paidTicketCount || 1);
      const free = Number(offer.ticketConfig?.freeTicketCount || 0);
      if (free > 0) return `${paid}_plus_${free}_tickets`;
      return 'single_entry';
    };

    const booking = bookingRepo.create({
      userId,
      branchId: offer.branchId,
      offerProductId: offer.id,
      offerSnapshot: {
        id: offer.id,
        title: offer.title,
        description: offer.description,
        imageUrl: offer.imageUrl,
        termsAndConditions: offer.termsAndConditions,
        offerCategory: offer.offerCategory,
        offerType: buildOfferTypeSummary(),
        ticketMode: 'single_ticket',
        price: Number(offer.price),
        currency: offer.currency,
        ticketConfig: offer.ticketConfig,
        hoursConfig: offer.hoursConfig,
        includedAddOns: offer.includedAddOns,
        qrBranchIds: offer.qrBranchIds ?? null,
        ticketCount: 1,
        paidTicketsCount: 1,
        freeTicketsCount: 0,
        durationHours: offer.hoursConfig?.durationHours ?? null,
        bonusHours: offer.hoursConfig?.bonusHours ?? 0,
        isOpenTime: offer.hoursConfig?.isOpenTime ?? false,
        includedItems: (offer.includedAddOns || []).map(
          (item: any) => item.name,
        ),
      },
      selectedAddOns: selectedAddOns.length === 0 ? null : selectedAddOns,
      subtotal,
      addonsTotal,
      totalPrice,
      paymentStatus: OfferBookingPaymentStatus.COMPLETED,
      status: OfferBookingStatus.ACTIVE,
      contactPhone: context.contactPhone || undefined,
    });

    const savedBooking = await bookingRepo.save(booking);

    await this.redeemPayFirstCoupon(queryRunner.manager, {
      code: context.couponCode,
      userId,
      amount: grossTotal,
      reference: savedBooking.id,
      branchId: offer.branchId,
      productType: offerCouponProductType(offer.offerCategory),
      productId: offer.id,
    });

    const createTicket = async (ticketKind: OfferTicketKind) => {
      const provisionalQrToken = this.qrCodeService!.generateOfferTicketToken(
        `pending-${savedBooking.id}-${Date.now()}`,
      );
      const ticket = ticketRepo.create({
        offerBookingId: savedBooking.id,
        userId,
        branchId: offer.branchId,
        offerProductId: offer.id,
        ticketKind,
        qrTokenHash: this.qrCodeService!.hashToken(provisionalQrToken),
        status: OfferTicketStatus.VALID,
        metadata: {
          offerTitle: offer.title,
          offerCategory: offer.offerCategory,
          offerType: buildOfferTypeSummary(),
          termsAndConditions: offer.termsAndConditions || null,
          includedAddOns: offer.includedAddOns || [],
          hoursConfig: offer.hoursConfig || null,
        },
      });
      const savedTicket = await ticketRepo.save(ticket);
      const rawToken = this.qrCodeService!.generateOfferTicketToken(
        savedTicket.id,
      );
      savedTicket.qrTokenHash = this.qrCodeService!.hashToken(rawToken);
      savedTicket.metadata = {
        ...(savedTicket.metadata || {}),
        qrData: rawToken,
      };
      await ticketRepo.save(savedTicket);
    };

    await createTicket(
      offer.offerCategory === OfferCategory.HOUR_BASED
        ? OfferTicketKind.TIMED
        : OfferTicketKind.STANDARD,
    );

    return savedBooking;
  }

  private async createSubscriptionPurchaseAfterPayment(
    queryRunner: any,
    userId: string,
    context: Record<string, any>,
  ): Promise<SubscriptionPurchase> {
    const planRepo = queryRunner.manager.getRepository(SubscriptionPlan);
    const purchaseRepo =
      queryRunner.manager.getRepository(SubscriptionPurchase);

    const plan = await planRepo.findOne({
      where: { id: context.subscriptionPlanId },
    });
    if (!plan) throw new NotFoundException('Subscription plan not found');
    if (!plan.isActive)
      throw new BadRequestException('Subscription plan is not active');

    const now = new Date();
    if (plan.startsAt && plan.startsAt > now) {
      throw new BadRequestException('Subscription plan is not available yet');
    }
    if (plan.endsAt && plan.endsAt < now) {
      throw new BadRequestException('Subscription plan has expired');
    }
    if (!context.acceptedTerms) {
      throw new BadRequestException(
        'Subscription terms and conditions must be accepted',
      );
    }
    // The "already has an active subscription" rule is enforced in createIntent,
    // before the user is charged.

    const totalHours = plan.totalHours != null ? Number(plan.totalHours) : null;
    const dailyHoursLimit =
      plan.dailyHoursLimit != null ? Number(plan.dailyHoursLimit) : null;
    const startedAt = new Date();
    const endsAt = this.addCalendarMonths(startedAt, plan.durationMonths);
    const rawToken = this.qrCodeService!.generateSubscriptionToken(
      `subscription-${userId}-${Date.now()}`,
    );
    const qrTokenHash = this.qrCodeService!.hashToken(rawToken);

    const purchase = purchaseRepo.create({
      userId,
      branchId: plan.branchId,
      subscriptionPlanId: plan.id,
      planSnapshot: {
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
      },
      totalHours,
      remainingHours:
        plan.usageMode === SubscriptionUsageMode.DAILY_UNLIMITED
          ? null
          : totalHours,
      dailyHoursLimit,
      startedAt,
      endsAt,
      status: SubscriptionPurchaseStatus.ACTIVE,
      paymentStatus: SubscriptionPurchasePaymentStatus.COMPLETED,
      qrTokenHash,
      metadata: {
        acceptedTerms: true,
        acceptedTermsAt: startedAt.toISOString(),
        termsAndConditions: plan.termsAndConditions || null,
        qrData: rawToken,
        loyaltyRewardApplied: !!context.loyaltyRewardApplied,
      },
    });

    const savedPurchase = await purchaseRepo.save(purchase);
    await this.redeemPayFirstCoupon(queryRunner.manager, {
      code: context.couponCode,
      userId,
      amount: Number(context.couponGrossAmount ?? plan.price),
      reference: savedPurchase.id,
      branchId: plan.branchId,
      productType: 'subscription',
      productId: plan.id,
    });
    return savedPurchase;
  }

  /**
   * Legacy subscription intents stored full plan.price while Moyasar charged the
   * coupon quote. If a sibling payment on the same purchase matches the gateway
   * amount, align this row so confirm/webhook can activate the subscription.
   */
  private async alignSubscriptionPaymentAmountWithGateway(
    payment: Payment,
    gatewayAmountHalalas: number,
  ): Promise<void> {
    const expectedHalalas = Math.round(Number(payment.amount) * 100);
    if (Number(gatewayAmountHalalas) === expectedHalalas) {
      return;
    }
    if (!payment.subscriptionPurchaseId) {
      throw new BadRequestException('Payment amount mismatch');
    }

    const siblings = await this.paymentRepository.find({
      where: { subscriptionPurchaseId: payment.subscriptionPurchaseId },
    });
    const matchesSibling = siblings.some(
      (sibling) =>
        Math.round(Number(sibling.amount) * 100) ===
        Number(gatewayAmountHalalas),
    );
    if (!matchesSibling) {
      throw new BadRequestException('Payment amount mismatch');
    }

    const aligned = Math.round(Number(gatewayAmountHalalas)) / 100;
    this.logger.warn(
      `Aligning subscription payment ${payment.id} amount ${payment.amount} -> ${aligned} to match gateway`,
    );
    payment.amount = aligned as any;
  }

  /**
   * Maps an issuer/gateway decline message to a message the user can act on.
   * Without this the app only ever showed a generic failure, so customers whose
   * card was declined by their bank reported it as an app bug.
   */
  private describeGatewayFailure(gatewayMessage?: string | null): string {
    const raw = (gatewayMessage || '').trim();
    const normalized = raw.toUpperCase();

    if (normalized.includes('INSUFFICIENT')) {
      return 'الرصيد غير كافٍ لإتمام العملية. تأكد من رصيد البطاقة ثم أعد المحاولة.';
    }
    if (normalized.includes('ISSUER NOT AVAILABLE')) {
      return 'خدمة البنك المُصدر للبطاقة غير متاحة حالياً. أعد المحاولة بعد قليل.';
    }
    if (normalized.includes('EXPIRED') && normalized.includes('3DS')) {
      return 'انتهت مدة رمز التحقق قبل إدخاله. أعد المحاولة وأدخل الرمز فوراً عند وصوله.';
    }
    if (normalized.includes('3DS')) {
      return 'فشل التحقق من البطاقة مع البنك. تأكد من رمز التحقق المرسل من بنكك ثم أعد المحاولة.';
    }
    if (
      normalized.includes('WITHDRAWAL LIMIT') ||
      normalized.includes('LIMIT')
    ) {
      return 'تم تجاوز حد الشراء المسموح على البطاقة. راجع بنكك أو استخدم بطاقة أخرى.';
    }
    if (normalized.includes('COUNTRY NOT ALLOWED')) {
      return 'البطاقة صادرة من دولة غير مدعومة للدفع. استخدم بطاقة سعودية.';
    }
    if (normalized.includes('DECLINED') || normalized.includes('BLOCKED')) {
      return 'رفض البنك المُصدر للبطاقة العملية. راجع بنكك للسماح بالشراء عبر الإنترنت أو استخدم بطاقة أخرى.';
    }
    return 'لم تكتمل عملية الدفع. أعد المحاولة أو استخدم بطاقة أخرى.';
  }

  /**
   * A second gateway charge was confirmed against a payment that is already
   * COMPLETED (customer paid twice for one order). The order stays as it is;
   * the extra charge is recorded on the payment and logged as an error so it
   * can be refunded from the Moyasar dashboard instead of going unnoticed.
   */
  private async flagDuplicateGatewayCharge(
    payment: Payment,
    chargeId: string,
  ): Promise<void> {
    try {
      const existing: any[] = payment.gatewayResponse?.duplicateCharges ?? [];
      if (existing.some((c) => c?.id === chargeId)) return;

      let status: string | null = null;
      let amount: number | null = null;
      if (this.moyasarService) {
        const charge = await this.moyasarService.retrievePayment(chargeId);
        status = (charge.status || '').toLowerCase();
        amount = Number(charge.amount) / 100;
      }
      // Only money that actually left the card needs a refund.
      if (status && !['paid', 'authorized', 'captured'].includes(status)) {
        return;
      }

      payment.gatewayResponse = {
        ...(payment.gatewayResponse || {}),
        duplicateCharges: [
          ...existing,
          {
            id: chargeId,
            status,
            amount,
            detectedAt: new Date().toISOString(),
          },
        ],
      };
      await this.paymentRepository.save(payment);
      // No dedicated type exists; PAYMENT_FAILED/critical keeps it in the
      // admin bell without a migration of the notification type column.
      await this.adminNotifications.notify({
        type: 'PAYMENT_FAILED',
        severity: 'critical',
        title: 'خصم مكرر — يحتاج استرداد',
        body: `تم خصم ${amount ?? payment.amount} ر.س مرة ثانية على دفعة مكتملة. استرد العملية ${chargeId} من لوحة ميسر.`,
        branchId: (payment as any).booking?.branchId || null,
        resourceType: 'payment',
        resourceId: payment.id,
        data: {
          duplicateChargeId: chargeId,
          originalChargeId: payment.gatewayRef,
          amount,
        },
      });
      this.logger.error(
        `DUPLICATE CHARGE: payment ${payment.id} is already completed with ${payment.gatewayRef}, ` +
          `but Moyasar charge ${chargeId} (${amount ?? '?'} SAR, ${status ?? 'unverified'}) was also confirmed. Refund it manually.`,
      );
    } catch (e: any) {
      this.logger.error(
        `DUPLICATE CHARGE check failed for payment ${payment.id} / charge ${chargeId}: ${e?.message || e}`,
      );
    }
  }

  /**
   * Persists why the gateway rejected a payment. The client app reports every
   * card as `credit_card`, so the real network is taken from Moyasar to make
   * per-network failure rates (mada in particular) measurable.
   */
  private async recordGatewayFailure(
    payment: Payment,
    source?: MoyasarPaymentSource | null,
  ): Promise<string> {
    const gatewayMessage = source?.message || null;
    const userMessage = this.describeGatewayFailure(gatewayMessage);

    payment.failureReason = gatewayMessage || userMessage;
    payment.gatewayResponse = {
      sourceType: source?.type ?? null,
      company: source?.company ?? null,
      message: gatewayMessage,
    };

    const network = (source?.company || '').toLowerCase();
    if (network === 'mada' && payment.method !== PaymentMethod.MADA) {
      payment.method = PaymentMethod.MADA;
    }

    if (
      payment.status !== PaymentStatus.COMPLETED &&
      payment.status !== PaymentStatus.REFUNDED
    ) {
      payment.status = PaymentStatus.FAILED;
    }

    await this.paymentRepository.save(payment);
    this.logger.warn(
      `Payment ${payment.id} failed at gateway [${network || 'unknown'}]: ${gatewayMessage || 'no reason reported'}`,
    );

    return userMessage;
  }

  /** Reports split Apple Pay out by Moyasar's source type: the method enum has no such value. */
  private recordGatewaySource(
    payment: Payment,
    source?: MoyasarPaymentSource | null,
  ): void {
    if (!source?.type) return;
    payment.gatewayResponse = {
      ...(payment.gatewayResponse || {}),
      sourceType: source.type,
      company: source.company ?? null,
    };
  }

  private async withPaymentLock<T>(
    lockKey: string,
    busyMessage: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    let acquired = false;
    for (let attempt = 0; attempt < 40 && !acquired; attempt += 1) {
      acquired = await this.redisService.acquireLock(lockKey, 60);
      if (!acquired) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    if (!acquired) {
      throw new BadRequestException(busyMessage);
    }

    try {
      return await operation();
    } finally {
      await this.redisService.releaseLock(lockKey);
    }
  }

  async createIntent(userId: string, dto: CreatePaymentIntentDto) {
    const target =
      dto.bookingId ||
      dto.eventRequestId ||
      dto.tripRequestId ||
      dto.offerBookingId ||
      dto.subscriptionPurchaseId ||
      dto.giftOrderId ||
      dto.offerProductId ||
      dto.subscriptionPlanId ||
      this.stablePayloadHash(dto);
    const lockKey = `payment-intent:${userId}:${target}:${dto.method}`;
    return this.withPaymentLock(
      lockKey,
      'Payment is already being prepared. Please retry.',
      () => this.createIntentUnlocked(userId, dto),
    );
  }

  private async createIntentUnlocked(
    userId: string,
    dto: CreatePaymentIntentDto,
  ) {
    let booking: Booking | null = null;
    let eventRequest: EventRequest | null = null;
    let tripRequest: SchoolTripRequest | null = null;
    let customerUser: any = null;
    let amountToPay: number = 0;
    let deferredFlowContext: Record<string, any> | null = null;

    // Check for Booking
    if (dto.bookingId) {
      booking = await this.bookingRepository.findOne({
        where: { id: dto.bookingId, userId },
        relations: ['payments', 'user'],
      });
      if (!booking) throw new NotFoundException('Booking not found');
      if (booking.status !== BookingStatus.PENDING)
        throw new BadRequestException('Booking not payable');

      customerUser = booking.user;
      amountToPay = Number(booking.totalPrice);
    }
    // Check for EventRequest
    else if (dto.eventRequestId) {
      // Must import EventRequest repository.
      // Since it wasn't injected in constructor, we can use dataSource or add it.
      // For simplicity/safetly here, assuming dynamic access or injected repo if added.
      // Let's use dataSource.getRepository(EventRequest)
      const eventRepo = this.dataSource.getRepository(EventRequest);
      eventRequest = await eventRepo.findOne({
        where: { id: dto.eventRequestId, requesterId: userId },
        relations: ['requester'], // assuming 'requester' is the relation name in entity
      });

      if (!eventRequest) throw new NotFoundException('Event request not found');

      if (
        eventRequest.status !== EventRequestStatus.QUOTED &&
        eventRequest.status !== EventRequestStatus.DEPOSIT_PAID
      ) {
        throw new BadRequestException('Event request not payable');
      }
      const totalAmount = Number(
        eventRequest.totalAmount ?? eventRequest.quotedPrice ?? 0,
      );
      if (totalAmount <= 0) {
        throw new BadRequestException('Event request has no quoted price');
      }

      customerUser = eventRequest.requester;
      amountToPay =
        eventRequest.status === EventRequestStatus.DEPOSIT_PAID
          ? Number(eventRequest.remainingAmount ?? 0)
          : eventRequest.paymentOption === 'deposit'
            ? Number(eventRequest.depositAmount ?? 0)
            : totalAmount;
      if (amountToPay <= 0) {
        throw new BadRequestException('Event request does not require payment');
      }

      // Check for existing payments for this event request
      // We need to fetch payments linked to this eventRequestId manually
      // because EventRequest entity might not have 'payments' relation loaded or defined inverse side properly yet.
      // Or we check Payment repository directly.
      const existingPayment = await this.paymentRepository.findOne({
        where: {
          eventRequestId: eventRequest.id,
          status: PaymentStatus.PENDING,
        },
      });

      if (existingPayment && existingPayment.method === dto.method) {
        return {
          paymentId: existingPayment.id,
          clientSecret: existingPayment.gatewayRef,
          chargeId: existingPayment.gatewayRef,
          provider:
            dto.method === PaymentMethod.SAMSUNG_PAY ? 'moyasar' : undefined,
          flowType:
            dto.method === PaymentMethod.SAMSUNG_PAY
              ? 'embedded_wallet'
              : undefined,
          walletSessionData:
            dto.method === PaymentMethod.SAMSUNG_PAY
              ? {
                  paymentId: existingPayment.id,
                  amount: Number(existingPayment.amount),
                  currency: existingPayment.currency,
                }
              : undefined,
          amount: existingPayment.amount,
          currency: existingPayment.currency,
          status: existingPayment.status,
        };
      }
    }
    // Check for School Trip Request
    else if (dto.tripRequestId) {
      const tripRepo = this.dataSource.getRepository(SchoolTripRequest);
      tripRequest = await tripRepo.findOne({
        where: { id: dto.tripRequestId, requesterId: userId } as any,
        relations: ['requester'],
      });

      if (!tripRequest) throw new NotFoundException('Trip request not found');

      // Remaining balance after deposit is settled at the branch, not via app payments.
      if (
        tripRequest.status !== TripRequestStatus.APPROVED &&
        tripRequest.status !== TripRequestStatus.INVOICED
      ) {
        throw new BadRequestException('Trip request not payable');
      }
      const totalAmount = Number(
        tripRequest.totalAmount ?? tripRequest.quotedPrice ?? 0,
      );
      if (totalAmount <= 0) {
        throw new BadRequestException('Trip request has no payable amount');
      }

      customerUser = tripRequest.requester;
      amountToPay =
        tripRequest.paymentOption === 'deposit'
          ? Number(tripRequest.depositAmount ?? 0)
          : totalAmount;

      if (amountToPay <= 0) {
        throw new BadRequestException('Trip request does not require payment');
      }

      // Check for existing payments
      const existingPayment = await this.paymentRepository.findOne({
        where: {
          tripRequestId: tripRequest.id,
        } as any,
      });

      if (
        existingPayment &&
        existingPayment.method === dto.method &&
        existingPayment.status === PaymentStatus.PENDING
      ) {
        return {
          paymentId: existingPayment.id,
          clientSecret: existingPayment.gatewayRef,
          chargeId: existingPayment.gatewayRef,
          provider:
            dto.method === PaymentMethod.SAMSUNG_PAY ? 'moyasar' : undefined,
          flowType:
            dto.method === PaymentMethod.SAMSUNG_PAY
              ? 'embedded_wallet'
              : undefined,
          walletSessionData:
            dto.method === PaymentMethod.SAMSUNG_PAY
              ? {
                  paymentId: existingPayment.id,
                  amount: Number(existingPayment.amount),
                  currency: existingPayment.currency,
                }
              : undefined,
          amount: existingPayment.amount,
          currency: existingPayment.currency,
          status: existingPayment.status,
        };
      }
    }
    // Check for Offer Booking
    else if (dto.offerBookingId) {
      const offerBookingRepo = this.dataSource.getRepository(OfferBooking);
      const offerBooking = await offerBookingRepo.findOne({
        where: { id: dto.offerBookingId, userId },
      });
      if (!offerBooking) throw new NotFoundException('Offer booking not found');
      if (offerBooking.paymentStatus !== 'pending')
        throw new BadRequestException('Offer booking not payable');
      customerUser = { id: userId } as any;
      amountToPay = Number(offerBooking.totalPrice);
    }
    // Check for Subscription Purchase
    else if (dto.subscriptionPurchaseId) {
      const subPurchaseRepo =
        this.dataSource.getRepository(SubscriptionPurchase);
      const subPurchase = await subPurchaseRepo.findOne({
        where: { id: dto.subscriptionPurchaseId, userId },
      });
      if (!subPurchase)
        throw new NotFoundException('Subscription purchase not found');
      if (subPurchase.paymentStatus !== 'pending')
        throw new BadRequestException('Subscription purchase not payable');
      customerUser = { id: userId } as any;

      // createPurchase already inserts a pending payment with the quoted
      // (coupon/loyalty) amount. Reuse that row — never create a second intent
      // at full plan.price, which caused double Moyasar sessions and amount
      // mismatches that blocked activation after a successful charge.
      const existingSubPayment = await this.paymentRepository.findOne({
        where: {
          subscriptionPurchaseId: subPurchase.id,
          method: dto.method,
          status: In([PaymentStatus.PENDING, PaymentStatus.PROCESSING]),
        },
        order: { createdAt: 'ASC' },
      });

      if (existingSubPayment) {
        if (existingSubPayment.status === PaymentStatus.PENDING) {
          existingSubPayment.status = PaymentStatus.PROCESSING;
          await this.paymentRepository.save(existingSubPayment);
        }

        // Kill duplicate open intents so the client cannot charge twice.
        await this.paymentRepository.update(
          {
            subscriptionPurchaseId: subPurchase.id,
            status: In([PaymentStatus.PENDING, PaymentStatus.PROCESSING]),
            id: Not(existingSubPayment.id),
          },
          {
            status: PaymentStatus.FAILED,
            failureReason: 'superseded_by_canonical_subscription_payment',
          },
        );

        return {
          paymentId: existingSubPayment.id,
          clientSecret: existingSubPayment.gatewayRef,
          chargeId: existingSubPayment.gatewayRef,
          provider:
            dto.method === PaymentMethod.SAMSUNG_PAY ? 'moyasar' : undefined,
          flowType:
            dto.method === PaymentMethod.SAMSUNG_PAY
              ? 'embedded_wallet'
              : undefined,
          walletSessionData:
            dto.method === PaymentMethod.SAMSUNG_PAY
              ? {
                  paymentId: existingSubPayment.id,
                  amount: Number(existingSubPayment.amount),
                  currency: existingSubPayment.currency,
                }
              : undefined,
          amount: existingSubPayment.amount,
          currency: existingSubPayment.currency,
          status: existingSubPayment.status,
        };
      }

      // Fallback only when no payment row exists yet (legacy / partial writes).
      amountToPay = Number(
        (
          await this.dataSource
            .getRepository(SubscriptionPlan)
            .findOne({ where: { id: subPurchase.subscriptionPlanId } })
        )?.price ?? 0,
      );
    } else if (dto.offerProductId) {
      const offer = await this.dataSource.getRepository(OfferProduct).findOne({
        where: { id: dto.offerProductId },
      });
      if (!offer) throw new NotFoundException('Offer product not found');
      if (!offer.isActive) throw new BadRequestException('Offer is not active');
      if (!dto.acceptedTerms) {
        throw new BadRequestException(
          'Offer terms and conditions must be accepted',
        );
      }
      const now = new Date();
      if (offer.startsAt && offer.startsAt > now) {
        throw new BadRequestException('Offer is not available yet');
      }
      if (offer.endsAt && offer.endsAt < now) {
        throw new BadRequestException('Offer has expired');
      }

      const selectedAddOns = this.resolveOfferAddOns(offer, dto.addOns);
      const addonsTotal = selectedAddOns.reduce(
        (sum, item) => sum + item.price * item.quantity,
        0,
      );

      const coupon = await this.previewPayFirstCoupon(
        dto.couponCode,
        Number(offer.price) + addonsTotal,
        offer.branchId,
        userId,
        {
          productType: offerCouponProductType(offer.offerCategory),
          productId: offer.id,
        },
      );

      customerUser = { id: userId } as any;
      amountToPay = coupon.finalAmount;
      deferredFlowContext = {
        flowType: 'offer_product',
        userId,
        offerProductId: offer.id,
        addOns: dto.addOns || [],
        contactPhone: dto.contactPhone || null,
        acceptedTerms: true,
        couponCode: coupon.code,
        couponDiscount: coupon.discount,
      };
    } else if (dto.subscriptionPlanId) {
      if (!dto.acceptedTerms) {
        throw new BadRequestException(
          'Subscription terms and conditions must be accepted',
        );
      }
      if (!this.subscriptionPurchasesService) {
        throw new BadRequestException(
          'Subscription purchases service not available',
        );
      }
      const plan = await this.dataSource
        .getRepository(SubscriptionPlan)
        .findOne({ where: { id: dto.subscriptionPlanId } });
      if (!plan) throw new NotFoundException('Subscription plan not found');
      // Reject before charging: after payment it would leave a paid, unfulfilled order.
      const existingActive = await this.dataSource
        .getRepository(SubscriptionPurchase)
        .findOne({
          where: {
            userId,
            branchId: plan.branchId,
            status: SubscriptionPurchaseStatus.ACTIVE,
            paymentStatus: SubscriptionPurchasePaymentStatus.COMPLETED,
          },
        });
      if (existingActive) {
        throw new BadRequestException(
          'User already has an active subscription in this branch',
        );
      }
      // Must match app quote (loyalty free sixth purchase, coupon); previously used full plan.price only.
      const quote = await this.subscriptionPurchasesService.getQuote(userId, {
        subscriptionPlanId: dto.subscriptionPlanId,
        couponCode: dto.couponCode,
      });
      const couponDiscount = Number(quote.couponDiscount ?? 0);
      customerUser = { id: userId } as any;
      amountToPay = Number(quote.totalPrice);
      deferredFlowContext = {
        flowType: 'subscription_plan',
        userId,
        subscriptionPlanId: dto.subscriptionPlanId,
        acceptedTerms: true,
        loyaltyRewardApplied:
          !!quote.loyalty && quote.loyalty.isEligibleForFreePurchase === true,
        // Only consume the coupon when it actually discounted the charge.
        couponCode: couponDiscount > 0 ? quote.couponCode : null,
        couponGrossAmount: Number(quote.totalPrice) + couponDiscount,
      };
    } else if (dto.giftOrderId) {
      const giftOrderRepo = this.dataSource.getRepository(GiftOrder);
      const giftOrder = await giftOrderRepo.findOne({
        where: { id: dto.giftOrderId, senderUserId: userId },
      });
      if (!giftOrder) {
        throw new NotFoundException('Gift order not found');
      }
      if (giftOrder.paymentStatus !== GiftPaymentStatus.PENDING) {
        throw new BadRequestException('Gift order is not payable');
      }
      customerUser = { id: userId } as any;
      const giftBatchId = giftOrder.metadata?.batchId?.toString();
      if (giftBatchId) {
        const batchTotal = await giftOrderRepo
          .createQueryBuilder('gift')
          .select('COALESCE(SUM(gift.total), 0)', 'total')
          .where(`gift.metadata->>'batchId' = :batchId`, {
            batchId: giftBatchId,
          })
          .andWhere('gift.senderUserId = :userId', { userId })
          .andWhere('gift.paymentStatus = :status', {
            status: GiftPaymentStatus.PENDING,
          })
          .getRawOne<{ total: string }>();
        amountToPay = Number(batchTotal?.total ?? 0);
      } else {
        amountToPay = Number(giftOrder.total);
      }
      deferredFlowContext = {
        flowType: 'gift_order',
        userId,
        giftOrderId: giftOrder.id,
        giftBatchId: giftBatchId || null,
      };
    } else if (dto.tripRequestPayload) {
      const quote = await this.tripsService.quotePayFirstSchoolTripIntent(
        userId,
        dto.tripRequestPayload,
      );
      customerUser = { id: userId } as any;
      amountToPay = quote.amountToPay;
      deferredFlowContext = quote.deferredFlowContext;
    } else if (dto.eventRequestPayload) {
      // ── Pay-First Event Request Flow ─────────────────────────────────────
      const payload = dto.eventRequestPayload;
      if (!payload.acceptedTerms) {
        throw new BadRequestException('Terms and conditions must be accepted');
      }

      // Slot availability check is done at confirm time. Pricing (persons
      // limit, extra persons, catalog add-on prices) comes from EventsService.
      const {
        packageSnapshot,
        resolvedAddOns,
        hallRentalPrice,
        extraPersonsAmount,
        addOnsSubtotal,
        totalAmount,
        depositAmount,
      } = await this.eventsService.priceEventRequest(payload, userId);

      amountToPay =
        payload.paymentOption === 'deposit' ? depositAmount : totalAmount;

      customerUser = { id: userId } as any;
      deferredFlowContext = {
        flowType: 'event_request_pay_first',
        userId,
        eventRequestPayload: { ...payload, addOns: resolvedAddOns },
        packageSnapshot,
        totalAmount,
        depositAmount,
        hallRentalPrice,
        extraPersonsAmount,
        addOnsSubtotal,
      };
    } else {
      throw new BadRequestException(
        'A payable target or pay-first product id is required',
      );
    }

    if (!customerUser)
      throw new BadRequestException('User information not found');

    // Idempotency: return existing pending/processing intent for same method (Booking logic)
    if (booking && booking.payments) {
      const existing = booking.payments.find(
        (p) =>
          (p.status === PaymentStatus.PENDING ||
            p.status === PaymentStatus.PROCESSING) &&
          p.method === dto.method,
      );
      if (existing) {
        return {
          paymentId: existing.id,
          clientSecret: existing.gatewayRef,
          chargeId: existing.gatewayRef,
          provider:
            dto.method === PaymentMethod.SAMSUNG_PAY ? 'moyasar' : undefined,
          flowType:
            dto.method === PaymentMethod.SAMSUNG_PAY
              ? 'embedded_wallet'
              : undefined,
          walletSessionData:
            dto.method === PaymentMethod.SAMSUNG_PAY
              ? {
                  paymentId: existing.id,
                  amount: Number(existing.amount),
                  currency: existing.currency,
                }
              : undefined,
          amount: existing.amount,
          currency: existing.currency,
          status: existing.status,
        };
      }
    }

    // If payment method is wallet, check balance
    if (dto.method === PaymentMethod.WALLET) {
      if (!this.walletService) {
        throw new BadRequestException('Wallet service not available');
      }
      const walletBalance = await this.walletService.getWalletBalance(userId);
      if (Number(walletBalance.balance) < Number(amountToPay)) {
        throw new BadRequestException('Insufficient wallet balance');
      }
    }

    // Idempotency by key
    let uniqueId: string | undefined;
    if (booking) uniqueId = booking.id;
    else if (eventRequest) uniqueId = eventRequest.id;
    else if (dto.tripRequestId) uniqueId = dto.tripRequestId;
    else if (dto.offerBookingId) uniqueId = dto.offerBookingId;
    else if (dto.subscriptionPurchaseId) uniqueId = dto.subscriptionPurchaseId;
    // Pay-first products are not user-owned rows: scope the cache to the user
    // and the priced inputs so a coupon (or another user) never gets a stale intent.
    else if (dto.offerProductId)
      uniqueId = `op_pf:${userId}:${this.stablePayloadHash({
        offerProductId: dto.offerProductId,
        addOns: dto.addOns,
        couponCode: dto.couponCode,
      })}`;
    else if (dto.subscriptionPlanId)
      uniqueId = `sp_pf:${userId}:${this.stablePayloadHash({
        subscriptionPlanId: dto.subscriptionPlanId,
        couponCode: dto.couponCode,
      })}`;
    else if (dto.giftOrderId) uniqueId = dto.giftOrderId;
    else if (dto.eventRequestPayload)
      uniqueId = `ev_pf:${userId}:${this.stablePayloadHash(dto.eventRequestPayload)}`;
    else if (dto.tripRequestPayload)
      uniqueId = `tr_pf:${userId}:${this.stablePayloadHash(dto.tripRequestPayload)}`;

    // A changed keep/gift choice needs its own intent, or the old choice is applied.
    const choiceKey = dto.reward ? `:${this.stablePayloadHash(dto.reward)}` : '';
    const idempotencyKey = `pay:intent:${uniqueId ?? 'unknown'}:${dto.method}${choiceKey}`;
    const exists = await this.redisService.get(idempotencyKey);
    if (exists) {
      return exists;
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Prepare Payment object
      // Note: Payment entity needs 'eventRequestId' column if not present?
      // Based on typical TypeORM, we might need to be careful if column is missing.
      // Assuming Payment entity handles connection to EventRequest or we just store generic ref.
      // Let's look at Payment entity definition?
      // Use 'bookingId' for booking, and 'eventRequestId' column for events if it exists.
      // If Payment entity doesn't have eventRequestId, we might need to add it or hack it.
      // Looking at typical setups, we should add eventRequestId to Payment entity or use a polymorphic approach.
      // Assuming for this fix that we can just save it.
      // NOTE: User asked to fix backend NOW. I will assume DB column exists or I'll need to create it.
      // Let's check Payment entity... (I can't read it again mid-tool, risking it)
      // I'll assume 'eventRequestId' is added to payment entity or I should use bookingId as a hack?
      // No, clean way:

      const paymentData: Partial<Payment> = {
        amount: amountToPay,
        currency: 'SAR',
        status: PaymentStatus.PENDING,
        method: dto.method,
      };

      if (booking) {
        paymentData.bookingId = booking.id;
      } else if (eventRequest) {
        paymentData.eventRequestId = eventRequest.id;
      } else if (dto.tripRequestId) {
        paymentData.tripRequestId = dto.tripRequestId;
      } else if (dto.offerBookingId) {
        paymentData.offerBookingId = dto.offerBookingId;
      } else if (dto.subscriptionPurchaseId) {
        paymentData.subscriptionPurchaseId = dto.subscriptionPurchaseId;
      } else if (dto.giftOrderId) {
        paymentData.giftOrderId = dto.giftOrderId;
      }
      if (deferredFlowContext) {
        paymentData.webhookData =
          this.serializePaymentJson(deferredFlowContext);
      }
      if (dto.reward) {
        paymentData.metadata = { reward: dto.reward };
      }

      const payment = queryRunner.manager.create(Payment, paymentData);

      const savedPayment = await queryRunner.manager.save(payment);

      // Handle wallet payments differently
      if (dto.method === PaymentMethod.WALLET) {
        // For wallet payments, mark as processing immediately
        savedPayment.gatewayRef = `wallet_${savedPayment.id}`;
        savedPayment.status = PaymentStatus.PROCESSING;
        await queryRunner.manager.save(savedPayment);
      } else {
        // Bypass payments only in non-production when keys are missing or
        // PAYMENTS_BYPASS=true. Always false in production (fail-closed).
        const bypass = this.isPaymentBypassEnabled();
        if (bypass) {
          savedPayment.gatewayRef = `bypass_${savedPayment.id}`;
          savedPayment.status = PaymentStatus.PROCESSING;
          await queryRunner.manager.save(savedPayment);
        } else {
          // With Moyasar SDK, payment is created client-side and verified on confirm.
          savedPayment.status = PaymentStatus.PROCESSING;
          await queryRunner.manager.save(savedPayment);
        }
      }

      await queryRunner.commitTransaction();

      const response = {
        paymentId: savedPayment.id,
        chargeId: savedPayment.gatewayRef || '',
        redirectUrl: null,
        provider: dto.method === PaymentMethod.SAMSUNG_PAY ? 'moyasar' : null,
        flowType:
          dto.method === PaymentMethod.SAMSUNG_PAY ? 'embedded_wallet' : null,
        walletSessionData:
          dto.method === PaymentMethod.SAMSUNG_PAY
            ? {
                paymentId: savedPayment.id,
                amount: Number(savedPayment.amount),
                currency: savedPayment.currency,
              }
            : null,
        amount: savedPayment.amount,
        currency: savedPayment.currency,
        status: savedPayment.status,
      };

      await this.redisService.set(idempotencyKey, response, 120);
      return response;
    } catch (e) {
      await queryRunner.rollbackTransaction();
      throw e;
    } finally {
      await queryRunner.release();
    }
  }

  async confirmPayment(userId: string, dto: ConfirmPaymentDto) {
    const lockKey = `payment-confirm:${userId}:${dto.paymentId}`;
    return this.withPaymentLock(
      lockKey,
      'Payment confirmation is already in progress.',
      () => this.confirmPaymentUnlocked(userId, dto),
    );
  }

  private async confirmPaymentUnlocked(userId: string, dto: ConfirmPaymentDto) {
    let booking: Booking | null = null;
    let eventRequest: EventRequest | null = null;
    let tripRequest: SchoolTripRequest | null = null;
    let offerBooking: OfferBooking | null = null;
    let subscriptionPurchase: SubscriptionPurchase | null = null;
    let giftOrder: GiftOrder | null = null;
    let payment: Payment | null = null;
    let walletRechargeResult:
      | {
          success: boolean;
          transactionId: string;
          amount: number;
          newBalance: number;
        }
      | undefined;

    // First try to find by booking
    if (dto.bookingId) {
      booking = await this.bookingRepository.findOne({
        where: { id: dto.bookingId, userId },
        relations: ['payments'],
      });
      if (booking) {
        payment = booking.payments?.find((p) => p.id === dto.paymentId) || null;
      }
    }

    // If no booking found/provided, it might be an event request payment, or we just look up payment directly carefully.
    // The dto might have eventRequestId if we updated DTO, but confirm dto usually relies on paymentId
    // Let's modify logic to find payment first if we trust paymentId ownership check.

    // However, existing logic finds booking first.
    // If bookingId is missing, check if eventRequestId is in DTO?
    // The user's ConfirmPaymentDto usually has bookingId optional.

    let externalGatewayPaymentId: string | undefined;

    if (!payment) {
      // Try finding payment directly and verify ownership via relations
      payment = await this.paymentRepository.findOne({
        where: { id: dto.paymentId },
        relations: ['booking', 'booking.payments'], // 'eventRequest' relation?
      });

      // If payment is linked to booking, ensure booking matches current user (if passed in DTO?)
      // Or if event request. Since we don't have explicit eventRequest relation in Payment entity (yet),
      // we relied on 'bookingId' or 'eventRequestId' column.

      // Use query builder to handle both cases if relations are set up
      const qb = this.paymentRepository
        .createQueryBuilder('p')
        .leftJoinAndSelect('p.booking', 'b')
        .where('p.id = :paymentId', { paymentId: dto.paymentId });

      // We might need to join eventRequest manually if relation doesn't differ
      // Assuming we added eventRequestId to Payment entity in previous step via partial<Payment>
      // Let's assume Payment entity has 'bookingId' and 'eventRequestId' columns now.

      const loadedPayment = await qb.getOne();

      if (loadedPayment) {
        if (loadedPayment.bookingId) {
          booking = await this.bookingRepository.findOne({
            where: { id: loadedPayment.bookingId, userId },
          });
          if (!booking)
            throw new NotFoundException('Booking not found or access denied');
          payment = loadedPayment;
        } else if (loadedPayment.eventRequestId) {
          const eventRepo = this.dataSource.getRepository(EventRequest);
          const eventId = loadedPayment.eventRequestId;
          eventRequest = await eventRepo.findOne({
            where: { id: eventId, requesterId: userId },
          });
          if (!eventRequest)
            throw new NotFoundException(
              'Event request not found or access denied',
            );
          payment = loadedPayment;
        } else if (loadedPayment.tripRequestId) {
          // Handle trip request payment
          tripRequest = await this.dataSource
            .getRepository(SchoolTripRequest)
            .findOne({
              where: { id: loadedPayment.tripRequestId, requesterId: userId },
            });
          if (!tripRequest)
            throw new NotFoundException(
              'Trip request not found or access denied',
            );
          payment = loadedPayment;
        } else if (loadedPayment.offerBookingId) {
          offerBooking = await this.dataSource
            .getRepository(OfferBooking)
            .findOne({
              where: { id: loadedPayment.offerBookingId, userId },
            });
          if (!offerBooking) {
            throw new NotFoundException(
              'Offer booking not found or access denied',
            );
          }
          payment = loadedPayment;
        } else if (loadedPayment.subscriptionPurchaseId) {
          subscriptionPurchase = await this.dataSource
            .getRepository(SubscriptionPurchase)
            .findOne({
              where: {
                id: loadedPayment.subscriptionPurchaseId,
                userId,
              },
            });
          if (!subscriptionPurchase) {
            throw new NotFoundException(
              'Subscription purchase not found or access denied',
            );
          }
          payment = loadedPayment;
        } else if (loadedPayment.giftOrderId) {
          giftOrder = await this.dataSource.getRepository(GiftOrder).findOne({
            where: { id: loadedPayment.giftOrderId, senderUserId: userId },
          });
          if (!giftOrder) {
            throw new NotFoundException(
              'Gift order not found or access denied',
            );
          }
          payment = loadedPayment;
        } else {
          const ctx = this.getPendingFlowContext(loadedPayment);
          if (!ctx) {
            // Orphan payment?
            throw new NotFoundException('Payment entity context lost');
          }
          // Deferred-flow payments (wallet recharge, offer/subscription/gift,
          // pay-first event/trip) carry their owner in the stored context.
          // Enforce ownership here — otherwise a caller could confirm another
          // user's pending payment and have the entitlement/credit (e.g. a
          // wallet top-up) applied to their own account.
          if (ctx.userId && ctx.userId !== userId) {
            throw new NotFoundException('Payment not found or access denied');
          }
          payment = loadedPayment;
        }
      }
    }

    // If client passed external gateway payment id, map it to latest pending payment by context.
    if (
      !payment &&
      (dto.bookingId ||
        dto.eventRequestId ||
        dto.tripRequestId ||
        dto.offerBookingId ||
        dto.subscriptionPurchaseId ||
        dto.giftOrderId)
    ) {
      externalGatewayPaymentId = dto.paymentId;

      if (dto.offerBookingId) {
        offerBooking = await this.dataSource
          .getRepository(OfferBooking)
          .findOne({
            where: { id: dto.offerBookingId, userId },
          });
        if (!offerBooking) {
          throw new NotFoundException(
            'Offer booking not found or access denied',
          );
        }
      }

      if (dto.subscriptionPurchaseId) {
        subscriptionPurchase = await this.dataSource
          .getRepository(SubscriptionPurchase)
          .findOne({
            where: { id: dto.subscriptionPurchaseId, userId },
          });
        if (!subscriptionPurchase) {
          throw new NotFoundException(
            'Subscription purchase not found or access denied',
          );
        }
      }

      if (dto.giftOrderId) {
        giftOrder = await this.dataSource.getRepository(GiftOrder).findOne({
          where: { id: dto.giftOrderId, senderUserId: userId },
        });
        if (!giftOrder) {
          throw new NotFoundException('Gift order not found or access denied');
        }
      }

      payment = await this.paymentRepository.findOne({
        where: {
          ...(dto.bookingId ? { bookingId: dto.bookingId } : {}),
          ...(dto.eventRequestId ? { eventRequestId: dto.eventRequestId } : {}),
          ...(dto.tripRequestId ? { tripRequestId: dto.tripRequestId } : {}),
          ...(dto.offerBookingId ? { offerBookingId: dto.offerBookingId } : {}),
          ...(dto.subscriptionPurchaseId
            ? { subscriptionPurchaseId: dto.subscriptionPurchaseId }
            : {}),
          ...(dto.giftOrderId ? { giftOrderId: dto.giftOrderId } : {}),
          status: PaymentStatus.PROCESSING,
        },
        order: { createdAt: 'DESC' },
      });
    }

    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.status === PaymentStatus.COMPLETED) {
      const gatewayPayload = dto.gatewayPayload || {};
      const reportedChargeId = (gatewayPayload.moyasarPaymentId ||
        gatewayPayload.paymentId) as string | undefined;
      if (
        reportedChargeId &&
        payment.gatewayRef &&
        reportedChargeId !== payment.gatewayRef
      ) {
        await this.flagDuplicateGatewayCharge(payment, reportedChargeId);
      }
      if (payment.offerBookingId && this.offerBookingsService) {
        await this.offerBookingsService.confirmPayment(payment.offerBookingId);
      }
      if (payment.subscriptionPurchaseId && this.subscriptionPurchasesService) {
        await this.subscriptionPurchasesService.confirmPayment(
          payment.subscriptionPurchaseId,
        );
      }
      // Catch-up: webhook may have completed the payment without awarding.
      await this.awardLoyaltyForPayment(payment, userId, payment.bookingId);
      await this.rewards?.grantForPayment(payment.id);
      // Idempotent re-confirm: client still needs context ids for deep links.
      return {
        success: true,
        paymentId: payment.id,
        bookingId: payment.bookingId ?? undefined,
        eventRequestId: payment.eventRequestId ?? undefined,
        tripRequestId: payment.tripRequestId ?? undefined,
        offerBookingId: payment.offerBookingId ?? undefined,
        subscriptionPurchaseId: payment.subscriptionPurchaseId ?? undefined,
        giftOrderId: payment.giftOrderId ?? undefined,
      };
    }
    const pendingFlowContext = this.getPendingFlowContext(payment);

    // Ensure payment context entities are loaded before any downstream logic.
    // This avoids null access (e.g. booking/event/trip id) for flows that
    // resolve payment directly via eventRequestId/tripRequestId filters.
    if (!booking && payment.bookingId) {
      booking = await this.bookingRepository.findOne({
        where: { id: payment.bookingId, userId },
      });
      if (!booking) {
        throw new NotFoundException('Booking not found or access denied');
      }
    }

    if (!eventRequest && payment.eventRequestId) {
      const eventRepo = this.dataSource.getRepository(EventRequest);
      eventRequest = await eventRepo.findOne({
        where: { id: payment.eventRequestId, requesterId: userId },
        relations: ['requester'],
      });
      if (!eventRequest) {
        throw new NotFoundException('Event request not found or access denied');
      }
    }

    if (!tripRequest && payment.tripRequestId) {
      const tripRepo = this.dataSource.getRepository(SchoolTripRequest);
      tripRequest = await tripRepo.findOne({
        where: { id: payment.tripRequestId, requesterId: userId },
      } as any);
      if (!tripRequest) {
        throw new NotFoundException('Trip request not found or access denied');
      }
    }

    if (!offerBooking && payment.offerBookingId) {
      offerBooking = await this.dataSource.getRepository(OfferBooking).findOne({
        where: { id: payment.offerBookingId, userId },
      });
      if (!offerBooking) {
        throw new NotFoundException('Offer booking not found or access denied');
      }
    }

    if (!subscriptionPurchase && payment.subscriptionPurchaseId) {
      subscriptionPurchase = await this.dataSource
        .getRepository(SubscriptionPurchase)
        .findOne({
          where: { id: payment.subscriptionPurchaseId, userId },
        });
      if (!subscriptionPurchase) {
        throw new NotFoundException(
          'Subscription purchase not found or access denied',
        );
      }
    }

    if (!giftOrder && payment.giftOrderId) {
      giftOrder = await this.dataSource.getRepository(GiftOrder).findOne({
        where: { id: payment.giftOrderId, senderUserId: userId },
      });
      if (!giftOrder) {
        throw new NotFoundException('Gift order not found or access denied');
      }
    }

    // Handle wallet payments
    if (
      payment.method === PaymentMethod.WALLET &&
      pendingFlowContext?.flowType !== 'wallet_recharge'
    ) {
      if (!this.walletService) {
        throw new BadRequestException('Wallet service not available');
      }
      // Deduct from wallet. Only `bookings.id` may be stored in relatedBookingId (FK).
      const walletLink = booking
        ? {
            relatedBookingId: booking.id,
            reference: `booking_${booking.id}`,
            metadata: { bookingId: booking.id, paymentId: payment.id },
          }
        : eventRequest
          ? {
              relatedBookingId: null,
              reference: `event_request_${eventRequest.id}`,
              metadata: {
                eventRequestId: eventRequest.id,
                paymentId: payment.id,
              },
            }
          : tripRequest
            ? {
                relatedBookingId: null,
                reference: `trip_request_${tripRequest.id}`,
                metadata: {
                  tripRequestId: tripRequest.id,
                  paymentId: payment.id,
                },
              }
            : offerBooking
              ? {
                  relatedBookingId: null,
                  reference: `offer_booking_${offerBooking.id}`,
                  metadata: {
                    offerBookingId: offerBooking.id,
                    paymentId: payment.id,
                  },
                }
              : subscriptionPurchase
                ? {
                    relatedBookingId: null,
                    reference: `subscription_purchase_${subscriptionPurchase.id}`,
                    metadata: {
                      subscriptionPurchaseId: subscriptionPurchase.id,
                      paymentId: payment.id,
                    },
                  }
                : giftOrder
                  ? {
                      relatedBookingId: null,
                      reference: `gift_order_${giftOrder.id}`,
                      metadata: {
                        giftOrderId: giftOrder.id,
                        paymentId: payment.id,
                      },
                    }
                  : pendingFlowContext
                    ? {
                        relatedBookingId: null,
                        reference: `payment_${pendingFlowContext.flowType}_${payment.id}`,
                        metadata: {
                          ...pendingFlowContext,
                          paymentId: payment.id,
                        },
                      }
                    : null;
      if (!walletLink) {
        throw new BadRequestException('Payment context id is missing');
      }
      await this.walletService.deductWallet(userId, payment.amount, walletLink);
    } else {
      const bypass = this.isPaymentBypassEnabled();
      if (!bypass) {
        if (!this.moyasarService)
          throw new BadRequestException('Payment gateway not configured');
        const gatewayPayload = dto.gatewayPayload || {};
        const maybePayloadId = (gatewayPayload.moyasarPaymentId ||
          gatewayPayload.paymentId) as string | undefined;
        const moyasarPaymentId =
          maybePayloadId || externalGatewayPaymentId || payment.gatewayRef;

        if (!moyasarPaymentId) {
          throw new BadRequestException('Missing Moyasar payment id');
        }

        const moyasarPayment =
          await this.moyasarService.retrievePayment(moyasarPaymentId);
        const succeeded = ['paid', 'authorized'].includes(
          (moyasarPayment.status || '').toLowerCase(),
        );
        if (!succeeded) {
          const userMessage = await this.recordGatewayFailure(
            payment,
            moyasarPayment.source,
          );
          throw new BadRequestException(userMessage);
        }

        const expectedAmount = Math.round(Number(payment.amount) * 100);
        if (Number(moyasarPayment.amount) !== expectedAmount) {
          await this.alignSubscriptionPaymentAmountWithGateway(
            payment,
            Number(moyasarPayment.amount),
          );
        }
        if (
          (moyasarPayment.currency || '').toUpperCase() !==
          (payment.currency || '').toUpperCase()
        ) {
          throw new BadRequestException('Payment currency mismatch');
        }

        payment.gatewayRef = moyasarPaymentId;
        this.recordGatewaySource(payment, moyasarPayment.source);

        // The client app labels every card as `credit_card`; recording the
        // network Moyasar actually charged is what makes a mada-specific
        // success/failure rate measurable.
        if (
          (moyasarPayment.source?.company || '').toLowerCase() === 'mada' &&
          payment.method !== PaymentMethod.MADA
        ) {
          payment.method = PaymentMethod.MADA;
        }
      }
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    let transactionStarted = false;
    let savedBooking: Booking | null = null;
    let createdOfferBooking: OfferBooking | null = null;
    let createdSubscriptionPurchase: SubscriptionPurchase | null = null;

    try {
      await queryRunner.startTransaction();
      transactionStarted = true;

      payment.status = PaymentStatus.COMPLETED;
      payment.paidAt = new Date();
      if (!payment.transactionId) {
        payment.transactionId = `txn_${payment.id}`;
      }
      await queryRunner.manager.save(payment);

      if (pendingFlowContext?.flowType === 'wallet_recharge') {
        if (!this.walletService) {
          throw new BadRequestException('Wallet service not available');
        }

        walletRechargeResult =
          await this.walletService.completeRechargeFromPayment(
            userId,
            Number(payment.amount),
            payment.id,
            queryRunner.manager,
            payment.method,
          );
      } else if (pendingFlowContext?.flowType === 'offer_product') {
        createdOfferBooking = await this.createOfferBookingAfterPayment(
          queryRunner,
          userId,
          pendingFlowContext,
        );
        payment.offerBookingId = createdOfferBooking.id;
        payment.webhookData = this.serializePaymentJson({
          ...pendingFlowContext,
          createdOfferBookingId: createdOfferBooking.id,
        });
        await queryRunner.manager.save(payment);
      } else if (pendingFlowContext?.flowType === 'subscription_plan') {
        createdSubscriptionPurchase =
          await this.createSubscriptionPurchaseAfterPayment(
            queryRunner,
            userId,
            pendingFlowContext,
          );
        payment.subscriptionPurchaseId = createdSubscriptionPurchase.id;
        payment.webhookData = this.serializePaymentJson({
          ...pendingFlowContext,
          createdSubscriptionPurchaseId: createdSubscriptionPurchase.id,
        });
        await queryRunner.manager.save(payment);
      } else if (pendingFlowContext?.flowType === 'event_request_pay_first') {
        // ── Pay-First: Create EventRequest after payment ─────────────────
        const ep = pendingFlowContext.eventRequestPayload as {
          type: string;
          branchId: string;
          startTime: string;
          selectedTimeSlot: string;
          durationHours: number;
          persons: number;
          paymentOption: 'full' | 'deposit';
          addOns?: Array<{
            id: string;
            name: string;
            price: number;
            quantity: number;
            category?: string;
          }>;
          notes?: string;
          acceptedTerms: boolean;
          couponCode?: string;
        };

        const totalAmount = Number(pendingFlowContext.totalAmount ?? 0);
        const depositAmount = Number(pendingFlowContext.depositAmount ?? 0);
        const addOnsSubtotal = Number(pendingFlowContext.addOnsSubtotal ?? 0);
        const paidAmount = Number(payment.amount);
        const remainingAmount = Math.max(
          0,
          Math.round((totalAmount - paidAmount) * 100) / 100,
        );

        const resolvedAddOns = (ep.addOns || []).map((a) => ({
          id: a.id,
          name: a.name,
          category: a.category ?? null,
          price: Number(a.price),
          quantity: Number(a.quantity),
        }));

        // Build slot window for startTime storage
        const normalizedDate = String(ep.startTime).split('T')[0].trim();
        const [startSlot] = ep.selectedTimeSlot.split('-');
        const [startHour, startMin] = startSlot.split(':').map(Number);
        const startTimeStr = `${normalizedDate}T${String(startHour).padStart(2, '0')}:${String(startMin).padStart(2, '0')}:00+03:00`;
        const eventStartTime = new Date(startTimeStr);

        const eventRepo = queryRunner.manager.getRepository(EventRequest);
        const newEventRequest = eventRepo.create({
          requesterId: userId,
          type: ep.type,
          decorated: resolvedAddOns.some((a) => a.category === 'event_decor'),
          branchId: ep.branchId,
          startTime: eventStartTime,
          durationHours: 2,
          selectedTimeSlot: ep.selectedTimeSlot,
          persons: ep.persons,
          packageSnapshot: pendingFlowContext.packageSnapshot ?? null,
          addOns: resolvedAddOns as any,
          notes: ep.notes,
          acceptedTerms: true,
          status:
            remainingAmount > 0
              ? EventRequestStatus.DEPOSIT_PAID
              : EventRequestStatus.CONFIRMED,
          quotedPrice: totalAmount,
          hallRentalPrice: Number(pendingFlowContext.hallRentalPrice ?? 200),
          extraPersonsAmount: Number(
            pendingFlowContext.extraPersonsAmount ?? 0,
          ),
          addOnsSubtotal,
          totalAmount,
          paymentOption: ep.paymentOption,
          depositAmount,
          amountPaid: paidAmount,
          remainingAmount,
          paymentMethod: payment.method,
        });
        const savedEventRequest = await eventRepo.save(newEventRequest);

        // Link payment to event request
        payment.eventRequestId = savedEventRequest.id;
        payment.webhookData = this.serializePaymentJson({
          ...pendingFlowContext,
          createdEventRequestId: savedEventRequest.id,
        });
        await queryRunner.manager.save(payment);

        await this.redeemPayFirstCoupon(queryRunner.manager, {
          code: ep.couponCode,
          userId,
          amount: totalAmount,
          reference: savedEventRequest.id,
          branchId: ep.branchId,
          productType: 'event',
        });

        // Create Booking
        const newBooking = queryRunner.manager.create(Booking, {
          userId,
          branchId: ep.branchId,
          startTime: eventStartTime,
          durationHours: 2,
          persons: ep.persons,
          totalPrice: totalAmount,
          status: BookingStatus.CONFIRMED,
          addOns: resolvedAddOns,
          specialRequests: ep.notes,
          metadata: {
            eventRequestId: savedEventRequest.id,
            eventType: ep.type,
            packageName: pendingFlowContext.packageSnapshot?.name ?? null,
            selectedTimeSlot: ep.selectedTimeSlot,
            paymentOption: ep.paymentOption,
            amountPaid: paidAmount,
            remainingAmount,
          },
        });
        savedBooking = await queryRunner.manager.save(newBooking);
        savedEventRequest.bookingId = savedBooking.id;
        await eventRepo.save(savedEventRequest);

        // Create Ticket
        const { validFrom, validUntil } = resolveEventTicketWindow(
          eventStartTime,
          2,
        );
        const qrToken = this.qrCodeService
          ? this.qrCodeService.generateQRToken(
              savedBooking.id,
              `${savedBooking.id}-private-group`,
            )
          : `${savedBooking.id}-private-group-${Date.now()}`;
        const qrTokenHash = this.qrCodeService
          ? this.qrCodeService.generateQRTokenHash(qrToken)
          : crypto.createHash('sha256').update(qrToken).digest('hex');

        const groupTicket = queryRunner.manager.create(Ticket, {
          bookingId: savedBooking.id,
          qrTokenHash,
          status: TicketStatus.VALID,
          personCount: ep.persons,
          validFrom,
          validUntil,
        });
        await queryRunner.manager.save(groupTicket);

        await this.notifications.enqueue({
          type: 'TICKETS_ISSUED',
          to: { userId },
          data: { bookingId: savedBooking.id },
          channels: ['sms', 'push'],
        });
      } else if (pendingFlowContext?.flowType === 'trip_request_pay_first') {
        const createdTrip =
          await this.tripsService.insertSchoolTripFromPayFirstConfirmation(
            queryRunner.manager,
            userId,
            pendingFlowContext,
            payment,
          );
        payment.tripRequestId = createdTrip.id;
        payment.webhookData = this.serializePaymentJson({
          ...pendingFlowContext,
          createdTripRequestId: createdTrip.id,
        });
        await queryRunner.manager.save(payment);
        tripRequest = createdTrip;
        const newPaidAmount = Number(createdTrip.amountPaid ?? 0);
        const remainingAmount = Number(createdTrip.remainingAmount ?? 0);
        savedBooking = await this.syncSchoolTripBookingAfterPayment(
          queryRunner,
          payment,
          createdTrip,
          newPaidAmount,
          remainingAmount,
        );
      } else if (pendingFlowContext?.flowType === 'gift_order') {
        const giftOrderRepo = queryRunner.manager.getRepository(GiftOrder);
        const giftOrder = await giftOrderRepo.findOne({
          where: { id: pendingFlowContext.giftOrderId },
        });
        if (giftOrder) {
          const giftBatchId = pendingFlowContext.giftBatchId?.toString();
          if (giftBatchId) {
            await giftOrderRepo
              .createQueryBuilder()
              .update(GiftOrder)
              .set({
                paymentStatus: GiftPaymentStatus.PAID,
                whatsappMessageStatus: WhatsAppStatus.PENDING,
              })
              .where(`metadata->>'batchId' = :batchId`, {
                batchId: giftBatchId,
              })
              .andWhere('"senderUserId" = :senderUserId', {
                senderUserId: pendingFlowContext.userId,
              })
              .execute();
          } else {
            giftOrder.paymentStatus = GiftPaymentStatus.PAID;
            giftOrder.whatsappMessageStatus = WhatsAppStatus.PENDING;
            await giftOrderRepo.save(giftOrder);
          }
        }
      } else if (booking) {
        booking.status = BookingStatus.CONFIRMED;
        await queryRunner.manager.save(booking);
      } else if (eventRequest) {
        await this.ensureEventSlotStillAvailable(
          queryRunner.manager,
          eventRequest,
        );

        const totalAmount = Number(
          eventRequest.totalAmount ?? eventRequest.quotedPrice ?? 0,
        );
        const existingPaidAmount = Number(eventRequest.amountPaid ?? 0);
        const newPaidAmount =
          Math.round((existingPaidAmount + Number(payment.amount)) * 100) / 100;
        const remainingAmount = Math.max(
          0,
          Math.round((totalAmount - newPaidAmount) * 100) / 100,
        );

        eventRequest.amountPaid = newPaidAmount as any;
        eventRequest.remainingAmount = remainingAmount as any;
        eventRequest.paymentMethod = payment.method;
        eventRequest.status =
          remainingAmount > 0
            ? EventRequestStatus.DEPOSIT_PAID
            : EventRequestStatus.CONFIRMED;

        if (eventRequest.bookingId) {
          savedBooking = await queryRunner.manager.findOne(Booking, {
            where: { id: eventRequest.bookingId },
          });
        }

        if (!savedBooking) {
          const newBooking = queryRunner.manager.create(Booking, {
            userId: eventRequest.requesterId,
            branchId: eventRequest.branchId,
            startTime: eventRequest.startTime,
            durationHours: eventRequest.durationHours,
            persons: eventRequest.persons,
            totalPrice:
              eventRequest.totalAmount || eventRequest.quotedPrice || 0,
            status: BookingStatus.CONFIRMED,
            addOns: eventRequest.addOns,
            specialRequests: eventRequest.notes,
            metadata: {
              eventRequestId: eventRequest.id,
              selectedTimeSlot: eventRequest.selectedTimeSlot,
              paymentOption: eventRequest.paymentOption,
              amountPaid: newPaidAmount,
              remainingAmount,
            },
          });
          savedBooking = await queryRunner.manager.save(newBooking);
          eventRequest.bookingId = savedBooking.id;
        } else {
          savedBooking.metadata = {
            ...(savedBooking.metadata || {}),
            eventRequestId: eventRequest.id,
            selectedTimeSlot: eventRequest.selectedTimeSlot,
            paymentOption: eventRequest.paymentOption,
            amountPaid: newPaidAmount,
            remainingAmount,
          };
          await queryRunner.manager.save(savedBooking);
        }

        const ticketCount = await queryRunner.manager.count(Ticket, {
          where: { bookingId: savedBooking.id },
        });
        if (ticketCount === 0) {
          const { validFrom, validUntil } = resolveEventTicketWindow(
            eventRequest.startTime,
            eventRequest.durationHours,
          );
          const qrToken = this.qrCodeService
            ? this.qrCodeService.generateQRToken(
                savedBooking.id,
                `${savedBooking.id}-private-group`,
              )
            : `${savedBooking.id}-private-group-${Date.now()}-${Math.random().toString(36).substring(7)}`;
          const qrTokenHash = this.qrCodeService
            ? this.qrCodeService.generateQRTokenHash(qrToken)
            : crypto.createHash('sha256').update(qrToken).digest('hex');

          const groupTicket = queryRunner.manager.create(Ticket, {
            bookingId: savedBooking.id,
            qrTokenHash,
            status: TicketStatus.VALID,
            personCount: eventRequest.persons,
            validFrom,
            validUntil,
          });
          await queryRunner.manager.save(groupTicket);

          await this.notifications.enqueue({
            type: 'TICKETS_ISSUED',
            to: { userId: eventRequest.requesterId },
            data: { bookingId: savedBooking.id },
            channels: ['sms', 'push'],
          });
        }

        await queryRunner.manager.save(eventRequest);
      } else if (tripRequest) {
        const totalAmount = Number(
          tripRequest.totalAmount ?? tripRequest.quotedPrice ?? 0,
        );
        const existingPaidAmount = Number(tripRequest.amountPaid ?? 0);
        const newPaidAmount =
          Math.round((existingPaidAmount + Number(payment.amount)) * 100) / 100;
        const remainingAmount = Math.max(
          0,
          Math.round((totalAmount - newPaidAmount) * 100) / 100,
        );

        tripRequest.amountPaid = newPaidAmount as any;
        tripRequest.remainingAmount = remainingAmount as any;
        tripRequest.paymentMethod = payment.method;

        tripRequest.status =
          remainingAmount > 0
            ? TripRequestStatus.DEPOSIT_PAID
            : TripRequestStatus.PAID;
        await queryRunner.manager.save(tripRequest);

        savedBooking = await this.syncSchoolTripBookingAfterPayment(
          queryRunner,
          payment,
          tripRequest,
          newPaidAmount,
          remainingAmount,
        );
      }

      await queryRunner.commitTransaction();
      transactionStarted = false;

      if (pendingFlowContext?.flowType === 'wallet_recharge') {
        await this.notifications.enqueue({
          type: 'PAYMENT_SUCCESS',
          to: { userId },
          data: { amount: payment.amount, currency: payment.currency },
          channels: ['sms', 'push'],
        });

        if (walletRechargeResult) {
          await this.notifications.enqueue({
            type: 'WALLET_RECHARGED',
            to: { userId },
            data: {
              amount: Number(payment.amount),
              currency: payment.currency,
              balance: walletRechargeResult.newBalance,
            },
            channels: ['sms', 'push'],
          });
        }

        return {
          success: true,
          paymentId: payment.id,
          transactionId: walletRechargeResult?.transactionId,
          walletBalance: walletRechargeResult?.newBalance,
        };
      }

      // Queue ZATCA e-invoice issuance (non-blocking, post-commit).
      this.queueEInvoice(payment.id);

      // Post-confirmation actions (tickets, notifications) - outside transaction
      // Use savedBooking if it was created, otherwise use booking.id, or null if neither exists
      const bookingIdForLoyalty = savedBooking
        ? savedBooking.id
        : booking
          ? booking.id
          : null;
      const targetId =
        createdOfferBooking?.id ??
        createdSubscriptionPurchase?.id ??
        booking?.id ??
        eventRequest?.id ??
        tripRequest?.id ??
        giftOrder?.id ??
        payment.bookingId ??
        payment.eventRequestId ??
        payment.tripRequestId ??
        payment.offerBookingId ??
        payment.subscriptionPurchaseId ??
        payment.giftOrderId;
      if (!targetId) {
        throw new BadRequestException('Payment target id is missing');
      }

      try {
        if (booking && this.bookings) {
          await this.bookings.issueTicketsForBooking(booking.id);
          await this.notifications.enqueue({
            type: 'TICKETS_ISSUED',
            to: { userId },
            data: { bookingId: booking.id },
            channels: ['sms', 'push'],
          });
        }
      } catch (e) {
        this.logger.error(
          `Failed to issue tickets post-payment: ${e?.message || e}`,
        );
      }

      // Handle offer booking payment confirmation
      if (payment.offerBookingId && this.offerBookingsService) {
        try {
          await this.offerBookingsService.confirmPayment(
            payment.offerBookingId,
          );
        } catch (e) {
          this.logger.error(
            `Failed to confirm offer booking payment: ${e?.message || e}`,
          );
        }
      }

      // Handle subscription purchase payment confirmation
      if (payment.subscriptionPurchaseId && this.subscriptionPurchasesService) {
        try {
          await this.subscriptionPurchasesService.confirmPayment(
            payment.subscriptionPurchaseId,
          );
        } catch (e) {
          // The payment is already committed as COMPLETED. Reporting success
          // here left a paid subscription stuck in pending_payment (hidden in
          // the app). Fail the call instead: the app's re-check confirms again,
          // and the COMPLETED branch retries the activation.
          this.logger.error(
            `Failed to confirm subscription purchase payment ${payment.id}: ${e?.message || e}`,
          );
          throw new ServiceUnavailableException(
            'تم استلام الدفع ولكن تعذّر تفعيل الاشتراك الآن. اضغط إعادة التحقق بعد لحظات.',
          );
        }
      }

      if (payment.giftOrderId && this.giftOrdersService) {
        try {
          await this.giftOrdersService.dispatchGiftInvite(
            payment.giftOrderId,
            'payment_confirmed',
          );
        } catch (e) {
          this.logger.error(
            `Failed to queue gift invite after payment: ${e?.message || e}`,
          );
        }
      }

      // Notify payment success and booking confirmed
      await this.notifications.enqueue({
        type: 'PAYMENT_SUCCESS',
        to: { userId },
        data: { amount: payment.amount, currency: payment.currency },
        channels: ['sms', 'push'],
      });

      await this.notifications.enqueue({
        type: 'BOOKING_CONFIRMED',
        to: { userId },
        data: { bookingId: targetId }, // Generic ID
        channels: ['sms', 'push'],
      });

      // Award loyalty points - use bookingId only if it exists (not eventRequest.id or tripRequest.id)
      await this.awardLoyaltyForPayment(
        payment,
        userId,
        bookingIdForLoyalty || undefined,
      );

      // Referral reward: granted to the referrer only after the referee's
      // first successful payment (idempotent; never throws).
      if (this.referralsService) {
        await this.referralsService.processRefereePayment(userId, payment.id);
      }
      await this.rewards?.grantForPayment(payment.id);

      // Realtime updates
      // this.realtime?.emitBookingUpdated(booking.id, { bookingId: booking.id, status: booking.status });
      // TODO: Emit for events?

      return {
        success: true,
        paymentId: payment.id,
        eventRequestId: payment.eventRequestId ?? undefined,
        tripRequestId: payment.tripRequestId ?? undefined,
        giftOrderId: payment.giftOrderId ?? undefined,
      };
    } catch (e) {
      if (transactionStarted) {
        await queryRunner.rollbackTransaction();
      }
      throw e;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Constant-time string comparison to avoid leaking the secret via timing.
   * Returns false on any length mismatch or non-string input.
   */
  private secretsMatch(a?: string | null, b?: string | null): boolean {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const aBuf = Buffer.from(a);
    const bBuf = Buffer.from(b);
    if (aBuf.length !== bBuf.length) return false;
    return crypto.timingSafeEqual(aBuf, bBuf);
  }

  async handleWebhook(dto: WebhookEventDto) {
    // Webhook authentication. Moyasar sends `secret_token` matching the shared
    // secret configured in the dashboard. The secret is REQUIRED — there is no
    // hardcoded fallback, so a deployment that forgot to configure it rejects
    // all webhooks (fail-closed) instead of trusting a well-known default.
    const expectedSecret = this.configService.get<string>(
      'PAYMENT_WEBHOOK_SECRET',
    );
    if (!expectedSecret) {
      this.logger.error(
        'PAYMENT_WEBHOOK_SECRET is not configured — rejecting webhook',
      );
      throw new UnauthorizedException('Webhook secret not configured');
    }
    const providedSecret =
      (dto as any).secret_token ||
      (dto as any).secret ||
      dto.data?.secret_token ||
      dto.data?.secret;
    if (!this.secretsMatch(providedSecret, expectedSecret)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    // Normalize Moyasar event payload to internal shape.
    // Moyasar uses `type` ("payment_paid", "payment_failed", ...) and
    // `data.id` for the gateway payment id. Older code paths used
    // `eventType` ("payment.succeeded"/"payment.failed") and `data.paymentId`.
    const rawType = (dto.type || dto.eventType || '').toString();
    const moyasarEventMap: Record<string, string> = {
      payment_paid: 'payment.succeeded',
      payment_captured: 'payment.succeeded',
      payment_authorized: 'payment.succeeded',
      payment_failed: 'payment.failed',
      payment_voided: 'payment.failed',
      payment_expired: 'payment.failed',
      payment_refunded: 'payment.refunded',
    };
    const eventType = moyasarEventMap[rawType] || rawType;

    // Try to resolve our internal payment id from (in order):
    //  1) data.metadata.paymentId (set by client when creating Moyasar payment)
    //  2) data.paymentId (legacy)
    //  3) lookup via gatewayRef = data.id (Moyasar's payment id)
    const metadataPaymentId = dto.data?.metadata?.paymentId;
    const moyasarPaymentId = dto.data?.id;
    const candidateInternalId = metadataPaymentId || dto.data?.paymentId;

    if (!eventType || (!candidateInternalId && !moyasarPaymentId)) {
      throw new BadRequestException('Invalid webhook');
    }

    let payment: Payment | null = null;
    if (candidateInternalId) {
      payment = await this.paymentRepository.findOne({
        where: { id: candidateInternalId },
        relations: ['booking'],
      });
    }
    if (!payment && moyasarPaymentId) {
      payment = await this.paymentRepository.findOne({
        where: { gatewayRef: moyasarPaymentId },
        relations: ['booking'],
      });
    }
    if (!payment) {
      this.logger.warn(
        `Webhook payment not found. moyasarId=${moyasarPaymentId} metaId=${metadataPaymentId}`,
      );
      throw new NotFoundException('Payment not found');
    }

    // Persist Moyasar's id on first webhook so later lookups work.
    if (moyasarPaymentId && !payment.gatewayRef) {
      payment.gatewayRef = moyasarPaymentId;
      await this.paymentRepository.save(payment);
    }

    // Reshape dto so downstream code keeps working unchanged.
    dto.eventType = eventType;
    dto.data = { ...dto.data, paymentId: payment.id };

    // Idempotency for webhook processing
    const idempotencyKey = `pay:webhook:${dto.eventType}:${dto.data.paymentId}`;
    const processed = await this.redisService.get(idempotencyKey);
    if (processed) {
      return { received: true, idempotent: true };
    }

    if (dto.eventType === 'payment.failed') {
      if (
        payment.status !== PaymentStatus.FAILED &&
        payment.status !== PaymentStatus.COMPLETED
      ) {
        // Moyasar reports the issuer decline under `source.message`; the old
        // `data.failureReason` lookup never resolved, so every failure was
        // recorded without a reason.
        const source = ((dto.data as any)?.source ||
          null) as MoyasarPaymentSource | null;
        await this.recordGatewayFailure(payment, source);
        await this.adminNotifications.notify({
          type: 'PAYMENT_FAILED',
          severity: 'critical',
          title: 'فشل دفع',
          body: `فشل دفع بقيمة ${payment.amount} عبر ${payment.method || 'غير معروف'}`,
          branchId: (payment as any).booking?.branchId || null,
          resourceType: 'payment',
          resourceId: payment.id,
          data: {
            amount: payment.amount,
            method: payment.method,
            cardNetwork: source?.company || null,
            failureReason: payment.failureReason,
          },
        });
      }
    }

    if (dto.eventType === 'payment.succeeded') {
      if (
        payment.status === PaymentStatus.COMPLETED &&
        moyasarPaymentId &&
        payment.gatewayRef &&
        moyasarPaymentId !== payment.gatewayRef
      ) {
        await this.flagDuplicateGatewayCharge(payment, moyasarPaymentId);
      }
      if (payment.status !== PaymentStatus.COMPLETED) {
        // Defense-in-depth: independently confirm with Moyasar that this
        // payment really succeeded for the expected amount/currency before
        // granting any entitlement. A forged webhook (even one with a leaked
        // secret, or one tampering with the amount) cannot pass this, because
        // it cannot fake Moyasar's authenticated API response.
        // Verify the charge this event is about: gatewayRef is set by the
        // first event seen, which may be an earlier failed attempt on the same
        // payment, and verifying that one rejected the paid retry.
        const gatewayId = moyasarPaymentId || payment.gatewayRef;
        const isInternalRef =
          !gatewayId ||
          gatewayId.startsWith('bypass_') ||
          gatewayId.startsWith('wallet_');
        if (
          !this.isPaymentBypassEnabled() &&
          this.moyasarService &&
          !isInternalRef
        ) {
          let verified: {
            status?: string;
            amount?: number;
            currency?: string;
            source?: MoyasarPaymentSource;
          };
          try {
            verified = await this.moyasarService.retrievePayment(gatewayId);
          } catch (e) {
            this.logger.error(
              `Webhook gateway verification failed for payment ${payment.id}: ${
                e?.message || e
              }`,
            );
            throw new BadRequestException(
              'Unable to verify payment with gateway',
            );
          }
          const succeeded = ['paid', 'authorized'].includes(
            (verified.status || '').toLowerCase(),
          );
          const expectedAmount = Math.round(Number(payment.amount) * 100);
          if (
            !succeeded ||
            (verified.currency || '').toUpperCase() !==
              (payment.currency || '').toUpperCase()
          ) {
            this.logger.warn(
              `Webhook verification mismatch payment=${payment.id} status=${verified.status} amount=${verified.amount} expected=${expectedAmount}`,
            );
            throw new BadRequestException(
              'Webhook payment verification mismatch',
            );
          }
          if (Number(verified.amount) !== expectedAmount) {
            try {
              await this.alignSubscriptionPaymentAmountWithGateway(
                payment,
                Number(verified.amount),
              );
            } catch {
              this.logger.warn(
                `Webhook verification mismatch payment=${payment.id} status=${verified.status} amount=${verified.amount} expected=${expectedAmount}`,
              );
              throw new BadRequestException(
                'Webhook payment verification mismatch',
              );
            }
          }
          this.recordGatewaySource(payment, verified.source);
        }

        if (moyasarPaymentId) payment.gatewayRef = moyasarPaymentId;
        payment.status = PaymentStatus.COMPLETED;
        payment.paidAt = new Date();
        if (!payment.transactionId) {
          payment.transactionId = `txn_${payment.id}`;
        }
        await this.paymentRepository.save(payment);
        await this.adminNotifications.notify({
          type: 'PAYMENT_SUCCESS',
          severity: 'success',
          title: 'دفعة جديدة ناجحة',
          body: `${payment.amount} عبر ${payment.method || 'غير معروف'}`,
          branchId: (payment as any).booking?.branchId || null,
          resourceType: 'payment',
          resourceId: payment.id,
          data: {
            amount: payment.amount,
            method: payment.method,
            bookingId: payment.bookingId,
            offerBookingId: payment.offerBookingId,
            subscriptionPurchaseId: payment.subscriptionPurchaseId,
            giftOrderId: payment.giftOrderId,
          },
        });
        const pendingFlowContext = this.getPendingFlowContext(payment);
        if (
          pendingFlowContext?.flowType &&
          !payment.offerBookingId &&
          !payment.subscriptionPurchaseId
        ) {
          await this.dataSource.transaction(async (manager) => {
            const qr = manager.getRepository(Payment);
            const reloadedPayment = await qr.findOne({
              where: { id: payment.id },
            });
            if (!reloadedPayment) return;
            const reloadedContext = this.getPendingFlowContext(reloadedPayment);
            if (
              reloadedPayment.offerBookingId ||
              reloadedPayment.subscriptionPurchaseId
            ) {
              return;
            }

            if (pendingFlowContext.flowType === 'offer_product') {
              const createdOfferBooking =
                await this.createOfferBookingAfterPayment(
                  { manager },
                  (reloadedContext?.userId as string) || '',
                  pendingFlowContext,
                );
              reloadedPayment.offerBookingId = createdOfferBooking.id;
            } else if (pendingFlowContext.flowType === 'wallet_recharge') {
              await this.walletService?.completeRechargeFromPayment(
                (reloadedContext?.userId as string) || '',
                Number(reloadedPayment.amount),
                reloadedPayment.id,
                manager,
                reloadedPayment.method,
              );
            } else if (pendingFlowContext.flowType === 'subscription_plan') {
              const createdPurchase =
                await this.createSubscriptionPurchaseAfterPayment(
                  { manager },
                  (reloadedContext?.userId as string) || '',
                  pendingFlowContext,
                );
              reloadedPayment.subscriptionPurchaseId = createdPurchase.id;
            } else if (pendingFlowContext.flowType === 'gift_order') {
              const giftOrderRepo = manager.getRepository(GiftOrder);
              const senderUserId = (reloadedContext?.userId as string) || '';
              const gift = await giftOrderRepo.findOne({
                where: {
                  id: pendingFlowContext.giftOrderId,
                  senderUserId,
                },
              });
              if (!gift) {
                throw new NotFoundException('Gift order not found');
              }

              const giftBatchId = pendingFlowContext.giftBatchId?.toString();
              if (giftBatchId) {
                await giftOrderRepo
                  .createQueryBuilder()
                  .update(GiftOrder)
                  .set({
                    paymentStatus: GiftPaymentStatus.PAID,
                    whatsappMessageStatus: WhatsAppStatus.PENDING,
                  })
                  .where(`metadata->>'batchId' = :batchId`, {
                    batchId: giftBatchId,
                  })
                  .andWhere('"senderUserId" = :senderUserId', {
                    senderUserId,
                  })
                  .execute();
              } else {
                gift.paymentStatus = GiftPaymentStatus.PAID;
                gift.whatsappMessageStatus = WhatsAppStatus.PENDING;
                await giftOrderRepo.save(gift);
              }
            }

            await manager.save(Payment, reloadedPayment);
          });
        }
        if (
          payment.booking &&
          payment.booking.status !== BookingStatus.CONFIRMED
        ) {
          payment.booking.status = BookingStatus.CONFIRMED;
          await this.bookingRepository.save(payment.booking);
        }

        // Handle offer booking payment
        if (payment.offerBookingId && this.offerBookingsService) {
          try {
            await this.offerBookingsService.confirmPayment(
              payment.offerBookingId,
            );
          } catch (e) {
            this.logger.error(
              `Webhook: Failed to confirm offer booking: ${e?.message || e}`,
            );
          }
        }

        // Handle subscription purchase payment
        if (
          payment.subscriptionPurchaseId &&
          this.subscriptionPurchasesService
        ) {
          try {
            await this.subscriptionPurchasesService.confirmPayment(
              payment.subscriptionPurchaseId,
            );
          } catch (e) {
            this.logger.error(
              `Webhook: Failed to confirm subscription purchase: ${e?.message || e}`,
            );
          }
        }

        if (payment.giftOrderId && this.giftOrdersService) {
          try {
            await this.giftOrdersService.dispatchGiftInvite(
              payment.giftOrderId,
              'payment_confirmed',
            );
          } catch (e) {
            this.logger.error(
              `Webhook: Failed to queue gift invite: ${e?.message || e}`,
            );
          }
        }

        // Loyalty must run on webhook too — client confirm often hits the
        // already-COMPLETED early return and previously skipped awarding.
        const payerId = await this.resolvePaymentUserId(payment);
        await this.awardLoyaltyForPayment(payment, payerId, payment.bookingId);

        if (this.referralsService && payerId) {
          await this.referralsService.processRefereePayment(
            payerId,
            payment.id,
          );
        }
        await this.rewards?.grantForPayment(payment.id);

        // Queue ZATCA e-invoice issuance (non-blocking) now that it's completed.
        this.queueEInvoice(payment.id);
      }
    }

    await this.redisService.set(idempotencyKey, { ok: true }, 300);
    return { received: true };
  }

  async refundPayment(dto: RefundDto) {
    const payment = await this.paymentRepository.findOne({
      where: { id: dto.paymentId },
      relations: ['booking'],
    });
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.status !== PaymentStatus.COMPLETED)
      throw new BadRequestException('Only completed payments can be refunded');

    const amountToRefund = dto.amount ?? payment.amount;
    if (amountToRefund <= 0 || amountToRefund > payment.amount)
      throw new BadRequestException('Invalid refund amount');

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      payment.refundedAmount = (payment.refundedAmount || 0) + amountToRefund;
      payment.refundedAt = new Date();
      payment.status =
        payment.refundedAmount >= payment.amount
          ? PaymentStatus.REFUNDED
          : PaymentStatus.PARTIALLY_REFUNDED;
      await queryRunner.manager.save(payment);

      // Optional: mark booking cancelled on full refund
      if (
        payment.booking &&
        payment.refundedAmount >= payment.amount &&
        payment.booking.status === BookingStatus.CONFIRMED
      ) {
        payment.booking.status = BookingStatus.CANCELLED;
        await queryRunner.manager.save(payment.booking);
      }

      await queryRunner.commitTransaction();
      return { success: true, status: payment.status };
    } catch (e) {
      await queryRunner.rollbackTransaction();
      throw e;
    } finally {
      await queryRunner.release();
    }
  }

  async getPaymentById(userId: string, id: string) {
    const payment = await this.paymentRepository.findOne({
      where: { id },
      relations: [
        'booking',
        'offerBooking',
        'subscriptionPurchase',
        'eventRequest',
        'tripRequest',
        'giftOrder',
      ],
    });
    if (!payment) throw new NotFoundException('Payment not found');

    // Owner or admin/ staff guarded at controller for other routes; here enforce owner check
    const isOwner =
      payment.booking?.userId === userId ||
      payment.offerBooking?.userId === userId ||
      payment.subscriptionPurchase?.userId === userId ||
      payment.eventRequest?.requesterId === userId ||
      payment.tripRequest?.requesterId === userId ||
      payment.giftOrder?.senderUserId === userId;
    if (!isOwner) {
      throw new NotFoundException('Payment not found');
    }
    return payment;
  }

  async getPaymentByIdAdmin(id: string) {
    const payment = await this.paymentRepository.findOne({
      where: { id },
      relations: ['booking'],
    });
    if (!payment) throw new NotFoundException('Payment not found');
    return payment;
  }

  async listPaymentsAdmin(params: {
    status?: PaymentStatus;
    method?: PaymentMethod;
    from?: string;
    to?: string;
    userId?: string;
    bookingId?: string;
    branchId?: string;
    page?: number;
    pageSize?: number;
  }) {
    const {
      status,
      method,
      from,
      to,
      userId,
      bookingId,
      branchId,
      page = 1,
      pageSize = 20,
    } = params;

    const qb = this.paymentRepository
      .createQueryBuilder('p')
      .leftJoinAndSelect('p.booking', 'b')
      .leftJoin('p.eventRequest', 'er')
      .leftJoin('p.tripRequest', 'tr')
      .leftJoin('p.offerBooking', 'ob')
      .leftJoin('p.subscriptionPurchase', 'sp')
      .leftJoin('p.giftOrder', 'go')
      .addSelect([
        'er.id',
        'er.branchId',
        'tr.id',
        'tr.branchId',
        'ob.id',
        'ob.branchId',
        'sp.id',
        'sp.branchId',
        'go.id',
        'go.branchId',
      ])
      .orderBy('p.paidAt', 'DESC', 'NULLS LAST')
      .addOrderBy('p.createdAt', 'DESC');

    if (status) qb.andWhere('p.status = :status', { status });
    if (method) qb.andWhere('p.method = :method', { method });
    if (bookingId) qb.andWhere('p.bookingId = :bookingId', { bookingId });
    if (userId) qb.andWhere('b.userId = :userId', { userId });
    if (branchId) {
      qb.andWhere(
        '(b.branchId = :branchId OR er.branchId = :branchId OR tr.branchId = :branchId OR ob.branchId = :branchId OR sp.branchId = :branchId OR go.branchId = :branchId)',
        { branchId },
      );
    }
    if (from)
      qb.andWhere('(p.paidAt IS NOT NULL AND p.paidAt >= :from)', { from });
    if (to) qb.andWhere('(p.paidAt IS NOT NULL AND p.paidAt <= :to)', { to });

    const [items, total] = await qb
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    const mapped = items.map((p: any) => {
      const resolvedBranchId =
        p.booking?.branchId ||
        p.eventRequest?.branchId ||
        p.tripRequest?.branchId ||
        p.offerBooking?.branchId ||
        p.subscriptionPurchase?.branchId ||
        p.giftOrder?.branchId ||
        null;
      return { ...p, branchId: resolvedBranchId };
    });

    return { items: mapped, total, page, pageSize };
  }
}
