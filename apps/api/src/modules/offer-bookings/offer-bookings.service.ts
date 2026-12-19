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
import {
  Repository,
  DataSource,
  IsNull,
  LessThanOrEqual,
  MoreThanOrEqual,
} from 'typeorm';
import {
  OfferBooking,
  OfferBookingPaymentStatus,
  OfferBookingStatus,
} from '../../database/entities/offer-booking.entity';
import {
  OfferTicket,
  OfferTicketKind,
  OfferTicketStatus,
} from '../../database/entities/offer-ticket.entity';
import {
  OfferProduct,
  OfferCategory,
} from '../../database/entities/offer-product.entity';
import { Payment, PaymentStatus } from '../../database/entities/payment.entity';
import { QRCodeService } from '../../utils/qr-code.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AdminNotificationsService } from '../admin-notifications/admin-notifications.service';
import { User } from '../../database/entities/user.entity';
import { instanceToPlain } from 'class-transformer';
import { OfferQuoteDto } from './dto/offer-quote.dto';
import { CreateOfferBookingDto } from './dto/create-offer-booking.dto';
import {
  CouponsService,
  offerCouponProductType,
} from '../coupons/coupons.service';
import type { CouponProductType } from '../../database/entities/coupon.entity';
import { EncryptionService } from '../../utils/encryption.util';
import {
  qrAllowsBranch,
  qrBranchLabel,
} from '../../common/utils/qr-scope.util';
import {
  BATCH_TICKET_INACTIVE,
  isBatchTicketInactive,
} from '../../common/utils/batch-ticket.util';

type OfferBookingListFilters = {
  status?: OfferBookingStatus;
  paymentStatus?: OfferBookingPaymentStatus;
  branchId?: string;
  from?: string;
  to?: string;
  search?: string;
};

@Injectable()
export class OfferBookingsService {
  private readonly logger = new Logger(OfferBookingsService.name);

  constructor(
    @InjectRepository(OfferBooking)
    private readonly bookingRepo: Repository<OfferBooking>,
    @InjectRepository(OfferTicket)
    private readonly ticketRepo: Repository<OfferTicket>,
    @InjectRepository(OfferProduct)
    private readonly offerProductRepo: Repository<OfferProduct>,
    @InjectRepository(Payment)
    private readonly paymentRepo: Repository<Payment>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly qrCodeService: QRCodeService,
    private readonly notificationsService: NotificationsService,
    private readonly adminNotifications: AdminNotificationsService,
    private readonly dataSource: DataSource,
    private readonly couponsService: CouponsService,
    private readonly encryptionService: EncryptionService,
  ) {}

  /** Decrypts a stored phone value; returns the original string if decrypt fails. */
  decryptPhone(phone?: string | null): string {
    if (!phone) return '';
    try {
      const decrypted = this.encryptionService.decrypt(phone);
      return decrypted || phone;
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
    if (!couponCode || !couponCode.trim()) {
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

  /**
   * Calculate pricing for an offer purchase before payment.
   */
  async getQuote(userId: string, dto: OfferQuoteDto) {
    const offer = await this.findActiveOffer(dto.offerProductId);
    const quantity = this.resolveQuantity(dto.quantity, offer);

    if (!offer.canRepeatInSameOrder) {
      const existingBooking = await this.bookingRepo.findOne({
        where: {
          userId,
          offerProductId: offer.id,
          status: OfferBookingStatus.ACTIVE,
        },
        order: { createdAt: 'DESC' },
      });
      if (existingBooking) {
        throw new ConflictException(
          'Cannot repeat this offer — an active booking already exists',
        );
      }
    }

    const subtotal = Number(offer.price) * quantity;
    const resolvedAddOns = this.resolveSelectedAddOns(offer, dto.addOns);
    const addonsTotal = resolvedAddOns.reduce(
      (sum, item) => sum + item.price * item.quantity,
      0,
    );
    const grossTotal = subtotal + addonsTotal;
    const { discount, finalAmount } = await this.resolveCouponDiscount(
      dto.couponCode,
      grossTotal,
      offer.branchId,
      userId,
      {
        productType: offerCouponProductType(offer.offerCategory),
        productId: offer.id,
      },
    );

    return {
      offerProductId: offer.id,
      offerTitle: offer.title,
      ticketMode: 'single_ticket',
      offerType: this.buildOfferTypeSummary(offer),
      quantity,
      subtotal,
      addOns: resolvedAddOns,
      addonsTotal,
      couponCode: dto.couponCode?.trim() || null,
      couponDiscount: discount,
      totalPrice: finalAmount,
      currency: offer.currency || 'SAR',
    };
  }

  /**
   * Normalize requested quantity. Enforces `canRepeatInSameOrder == false → 1`.
   */
  private resolveQuantity(
    requested: number | undefined | null,
    offer: OfferProduct,
  ): number {
    const raw = Number(requested ?? 1);
    if (!Number.isFinite(raw) || raw < 1) {
      return 1;
    }
    const clamped = Math.min(Math.floor(raw), 20);
    if (!offer.canRepeatInSameOrder && clamped > 1) {
      throw new BadRequestException(
        'This offer cannot be purchased in multiple copies in the same order',
      );
    }
    return clamped;
  }

  /**
   * Create an offer booking and initiate payment.
   */
  async createBooking(userId: string, dto: CreateOfferBookingDto) {
    const offer = await this.findActiveOffer(dto.offerProductId);
    const quantity = this.resolveQuantity(dto.quantity, offer);

    if (!dto.acceptedTerms) {
      throw new BadRequestException(
        'Offer terms and conditions must be accepted',
      );
    }

    // Check canRepeatInSameOrder
    if (!offer.canRepeatInSameOrder) {
      const existingBooking = await this.bookingRepo.findOne({
        where: {
          userId,
          offerProductId: offer.id,
          status: OfferBookingStatus.ACTIVE,
        },
      });
      if (existingBooking) {
        throw new ConflictException(
          'Cannot repeat this offer — an active booking already exists',
        );
      }
    }

    const subtotal = Number(offer.price) * quantity;
    const selectedAddOns = this.resolveSelectedAddOns(offer, dto.addOns);
    const addonsTotal = selectedAddOns.reduce(
      (sum, item) => sum + item.price * item.quantity,
      0,
    );

    const grossTotal = subtotal + addonsTotal;
    const { discount: couponDiscount, finalAmount: totalPrice } =
      await this.resolveCouponDiscount(
        dto.couponCode,
        grossTotal,
        offer.branchId,
        userId,
        {
          productType: offerCouponProductType(offer.offerCategory),
          productId: offer.id,
        },
      );

    // Create offer snapshot
    const offerSnapshot = this.buildOfferSnapshot(offer, quantity);

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Create booking
      const booking = queryRunner.manager.create(OfferBooking, {
        userId,
        branchId: offer.branchId,
        offerProductId: offer.id,
        quantity,
        offerSnapshot,
        selectedAddOns: selectedAddOns.length > 0 ? selectedAddOns : null,
        subtotal,
        addonsTotal,
        totalPrice,
        paymentStatus: OfferBookingPaymentStatus.PENDING,
        status: OfferBookingStatus.ACTIVE,
        contactPhone: dto.contactPhone || undefined,
      });

      const savedBooking = await queryRunner.manager.save(booking);

      // Create payment record
      const payment = queryRunner.manager.create(Payment, {
        offerBookingId: savedBooking.id,
        amount: totalPrice,
        currency: offer.currency || 'SAR',
        status: PaymentStatus.PENDING,
        method: 'credit_card' as any,
      });

      const savedPayment = await queryRunner.manager.save(payment);

      await queryRunner.commitTransaction();

      // Record coupon redemption (best-effort, idempotent on booking id).
      await this.couponsService.tryRedeem({
        code: dto.couponCode,
        userId,
        amount: grossTotal,
        reference: savedBooking.id,
        branchId: offer.branchId || undefined,
        productType: offerCouponProductType(offer.offerCategory),
        productId: offer.id,
      });

      this.logger.log(
        `Offer booking created: ${savedBooking.id} for user ${userId}, payment: ${savedPayment.id}`,
      );

      return {
        id: savedBooking.id,
        paymentId: savedPayment.id,
        paymentUrl: `/pay/${savedPayment.id}`, // Client-side payment URL
        quantity,
        totalPrice,
        couponDiscount,
        currency: offer.currency || 'SAR',
        paymentRequired: true,
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      this.logger.error(
        `Failed to create offer booking: ${error.message}`,
        error.stack,
      );
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Called by PaymentsService after payment is confirmed.
   * Generates tickets using QR service in a transaction.
   * Idempotent: safe to call multiple times - skips if tickets already exist.
   */
  async confirmPayment(offerBookingId: string) {
    const booking = await this.bookingRepo.findOne({
      where: { id: offerBookingId },
    });

    if (!booking) {
      throw new NotFoundException('Offer booking not found');
    }

    if (booking.paymentStatus === OfferBookingPaymentStatus.COMPLETED) {
      this.logger.warn(`Booking ${offerBookingId} already confirmed`);
      return;
    }

    const offer = await this.offerProductRepo.findOne({
      where: { id: booking.offerProductId },
    });

    if (!offer) {
      throw new NotFoundException('Offer product not found');
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Lock the booking row so concurrent confirmations serialize here. This
      // path is re-entered by the client redirect confirm, the gateway webhook
      // and retries; checking for existing tickets outside the lock let two
      // callers both see zero and issue a full set each (quantity 2 -> 4).
      const lockedBooking = await queryRunner.manager.findOne(OfferBooking, {
        where: { id: offerBookingId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lockedBooking) {
        throw new NotFoundException('Offer booking not found');
      }

      const existingTickets = await queryRunner.manager.find(OfferTicket, {
        where: { offerBookingId },
      });

      if (existingTickets.length > 0) {
        this.logger.log(
          `Booking ${offerBookingId} already has ${existingTickets.length} tickets - ensuring consistency`,
        );
        lockedBooking.paymentStatus = OfferBookingPaymentStatus.COMPLETED;
        await queryRunner.manager.save(OfferBooking, lockedBooking);
        await queryRunner.commitTransaction();
        return;
      }

      lockedBooking.paymentStatus = OfferBookingPaymentStatus.COMPLETED;
      await queryRunner.manager.save(OfferBooking, lockedBooking);

      const tickets: OfferTicket[] = [];
      const ticketKind = offer.offerCategory === OfferCategory.HOUR_BASED
        ? OfferTicketKind.TIMED
        : OfferTicketKind.STANDARD;
      const ticketsToCreate = Math.max(1, Number(lockedBooking.quantity ?? 1));

      for (let i = 0; i < ticketsToCreate; i++) {
        const ticket = await this.createOfferTicket(
          queryRunner,
          lockedBooking,
          offer,
          ticketKind,
        );
        tickets.push(ticket);
      }

      await queryRunner.commitTransaction();

      this.logger.log(
        `Offer booking ${offerBookingId} confirmed with ${tickets.length} ticket(s) generated`,
      );

      await this.notificationsService.enqueue({
        type: 'OFFER_PURCHASE_SUCCESS',
        to: { userId: booking.userId },
        data: {
          bookingId: offerBookingId,
          offerTitle: offer.title,
          ticketCount: tickets.length,
        },
        channels: ['push'],
        lang: 'ar',
      });

      await this.adminNotifications.notify({
        type: 'OFFER_PURCHASED',
        severity: 'success',
        title: 'تم شراء عرض جديد',
        body: `${offer.title} — ${tickets.length} تذكرة`,
        branchId: offer.branchId,
        resourceType: 'offer_booking',
        resourceId: offerBookingId,
        data: {
          offerProductId: offer.id,
          offerTitle: offer.title,
          userId: booking.userId,
          ticketCount: tickets.length,
        },
      });
    } catch (error) {
      await queryRunner.rollbackTransaction();
      this.logger.error(
        `Failed to confirm offer booking: ${error.message}`,
        error.stack,
      );
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Admin manual override for offer booking payment status.
   * Mirrors subscription purchases: completed runs confirmPayment;
   * failed cancels the booking; pending/failed sync related Payment rows.
   */
  async adminUpdatePaymentStatus(
    bookingId: string,
    newStatus: OfferBookingPaymentStatus,
    adminUserId?: string,
  ) {
    const booking = await this.bookingRepo.findOne({
      where: { id: bookingId },
    });

    if (!booking) {
      throw new NotFoundException('Offer booking not found');
    }

    const previousStatus = booking.paymentStatus;

    const recordAudit = async () => {
      const fresh = await this.bookingRepo.findOne({
        where: { id: bookingId },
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
      await this.bookingRepo.save(fresh);
    };

    if (newStatus === OfferBookingPaymentStatus.COMPLETED) {
      await this.paymentRepo.update(
        { offerBookingId: bookingId, status: PaymentStatus.PENDING },
        { status: PaymentStatus.COMPLETED },
      );
      await this.confirmPayment(bookingId);
      await recordAudit();
    } else {
      booking.paymentStatus = newStatus;
      if (newStatus === OfferBookingPaymentStatus.FAILED) {
        booking.status = OfferBookingStatus.CANCELLED;
      }
      await this.bookingRepo.save(booking);

      const targetPaymentStatus =
        newStatus === OfferBookingPaymentStatus.FAILED
          ? PaymentStatus.FAILED
          : PaymentStatus.PENDING;
      await this.paymentRepo.update(
        { offerBookingId: bookingId, status: PaymentStatus.COMPLETED },
        { status: targetPaymentStatus },
      );
      await recordAudit();
    }

    this.logger.log(
      `Admin ${adminUserId || 'unknown'} set payment status of offer booking ${bookingId}: ${previousStatus} -> ${newStatus}`,
    );

    const updated = await this.bookingRepo.findOne({
      where: { id: bookingId },
    });
    return {
      id: bookingId,
      paymentStatus: updated?.paymentStatus ?? newStatus,
      status: updated?.status,
    };
  }

  /**
   * Get paginated user offer bookings.
   */
  async findUserBookings(userId: string, page: number = 1, limit: number = 10) {
    const qb = this.bookingRepo
      .createQueryBuilder('booking')
      .leftJoinAndSelect('booking.offerProduct', 'offerProduct')
      .leftJoinAndSelect('booking.tickets', 'ticket')
      .where('booking.userId = :userId', { userId })
      // An abandoned checkout is cancelled without ever holding a ticket; it is
      // noise in the user's list, not something they can act on.
      .andWhere(
        `(
          booking.status <> 'cancelled'
          OR EXISTS (
            SELECT 1 FROM offer_tickets tc
            WHERE tc."offerBookingId" = booking.id
          )
        )`
      )
      // Old bookings are decluttered from the list, but only once *every*
      // ticket is consumed. Scanning one ticket of a multi-ticket booking must
      // never hide the siblings that are still usable.
      .andWhere(
        `(
          EXISTS (
            SELECT 1 FROM offer_tickets t2
            WHERE t2."offerBookingId" = booking.id
              AND t2.status IN ('valid', 'in_use')
          )
          OR COALESCE(
               (
                 SELECT MAX(t3."scannedAt") FROM offer_tickets t3
                 WHERE t3."offerBookingId" = booking.id
               ),
               NOW()
             ) >= NOW() - INTERVAL '24 HOURS'
        )`
      )
      .orderBy('booking.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    const [bookings, total] = await qb.getManyAndCount();

    for (const b of bookings) {
      if (b.tickets?.length) {
        await this.expireTimedTicketsPastDeadline(b.tickets);
      }
    }

    const mappedBookings = bookings.map((booking) => {
      const tickets = booking.tickets ?? [];
      // A booking counts as used only when no ticket is left to scan. Deriving
      // this from "any ticket used" marked whole multi-ticket bookings as used
      // after the first scan.
      const isUsed =
        tickets.length > 0 &&
        !tickets.some(
          (t) =>
            t.status === OfferTicketStatus.VALID ||
            t.status === OfferTicketStatus.IN_USE,
        );

      // Plain object so JSON serialization always includes the derived status (spread
      // of TypeORM entities can keep the original column value in some pipelines).
      const plain = instanceToPlain(booking) as Record<string, unknown>;
      return {
        ...plain,
        status: isUsed ? 'used' : plain.status,
      };
    });

    return {
      bookings: mappedBookings,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  async findAdminBookings(
    page: number = 1,
    limit: number = 20,
    filters: OfferBookingListFilters = {},
  ) {
    return this.findBookingsList(page, limit, filters);
  }

  async findBranchBookings(
    branchId: string,
    page: number = 1,
    limit: number = 20,
    filters: Omit<OfferBookingListFilters, 'branchId'> = {},
  ) {
    return this.findBookingsList(page, limit, { ...filters, branchId });
  }

  /**
   * Get offer booking details (owner only).
   */
  async findBookingById(bookingId: string, userId: string) {
    const booking = await this.bookingRepo.findOne({
      where: { id: bookingId, userId },
    });

    if (!booking) {
      throw new NotFoundException('Offer booking not found');
    }

    return booking;
  }

  async findBookingForAdmin(bookingId: string) {
    return this.findBookingDetail(bookingId);
  }

  async findBookingForBranch(bookingId: string, branchId: string) {
    return this.findBookingDetail(bookingId, branchId);
  }

  /**
   * Get all tickets for a booking (owner only).
   */
  async findBookingTickets(bookingId: string, userId: string) {
    const booking = await this.bookingRepo.findOne({
      where: { id: bookingId, userId },
    });

    if (!booking) {
      throw new NotFoundException('Offer booking not found');
    }

    const tickets = await this.ticketRepo.find({
      where: { offerBookingId: bookingId },
      order: { createdAt: 'ASC' },
    });

    await this.expireTimedTicketsPastDeadline(tickets);

    return { tickets };
  }

  /**
   * Timed tickets remain `in_use` in the DB until a read path runs this check.
   * Marks them `expired` when now is past `expiresAt` (user app, staff scan, lists).
   */
  private async expireTimedTicketsPastDeadline(
    tickets: OfferTicket[],
  ): Promise<void> {
    if (!tickets?.length) return;
    const now = new Date();
    const updated: OfferTicket[] = [];
    for (const t of tickets) {
      if (
        t.ticketKind === OfferTicketKind.TIMED &&
        t.status === OfferTicketStatus.IN_USE &&
        t.expiresAt &&
        now > new Date(t.expiresAt)
      ) {
        t.status = OfferTicketStatus.EXPIRED;
        updated.push(t);
      }
    }
    if (updated.length) {
      await this.ticketRepo.save(updated);
    }
  }

  /**
   * Find offer ticket by QR token hash (for staff scan preview).
   * Stored hashes use the full raw QR payload `OT:{ticketId}:{suffix}`.
   * Staff preview may pass `{ticketId}:{suffix}` (no prefix); normalize before hashing.
   */
  async findTicketByToken(token: string) {
    const trimmed = token.trim();
    const normalized = trimmed.startsWith('OT:')
      ? trimmed
      : `OT:${trimmed}`;
    const qrTokenHash = this.qrCodeService.hashToken(normalized);

    const ticket = await this.ticketRepo.findOne({
      where: { qrTokenHash },
      relations: [
        'offerBooking',
        'offerBooking.offerProduct',
        'user',
        'branch',
      ],
    });

    if (!ticket) {
      throw new NotFoundException('Ticket not found');
    }

    await this.expireTimedTicketsPastDeadline([ticket]);

    return ticket;
  }

  /**
   * Staff may only preview/scan offer tickets accepted at their branch, as
   * the offer's QR scope stood when it was bought.
   */
  private async assertStaffOfferTicketBranch(
    staffId: string,
    ticket: OfferTicket,
  ): Promise<void> {
    const staff = await this.userRepo.findOne({ where: { id: staffId } });
    const scope = ticket.offerBooking?.offerSnapshot?.qrBranchIds;
    if (!qrAllowsBranch(scope, ticket.branchId, staff?.branchId)) {
      const ticketBranchName = await qrBranchLabel(
        this.dataSource.manager,
        scope,
        ticket.branch,
      );
      throw new HttpException(
        {
          errorCode: 'BRANCH_MISMATCH',
          ticketBranchName,
        },
        HttpStatus.FORBIDDEN,
      );
    }
  }

  /** Resolve ticket by QR token and ensure the staff user belongs to the ticket's branch. */
  async findTicketByTokenForStaff(token: string, staffId: string) {
    const ticket = await this.findTicketByToken(token);
    await this.assertStaffOfferTicketBranch(staffId, ticket);
    if (
      ticket.offerBooking?.metadata?.ticketBatchId &&
      (await isBatchTicketInactive(
        this.dataSource.manager,
        'offerTicketId',
        ticket.id,
      ))
    ) {
      throw new HttpException(BATCH_TICKET_INACTIVE, HttpStatus.FORBIDDEN);
    }
    return ticket;
  }

  /**
   * Find active offer product with validation.
   */
  async findActiveOffer(offerProductId: string): Promise<OfferProduct> {
    const offer = await this.offerProductRepo.findOne({
      where: { id: offerProductId },
    });

    if (!offer) {
      throw new NotFoundException('Offer not found');
    }

    if (!offer.isActive) {
      throw new BadRequestException('Offer is not active');
    }

    const now = new Date();
    if (offer.startsAt && now < offer.startsAt) {
      throw new BadRequestException('Offer has not started yet');
    }
    if (offer.endsAt && now > offer.endsAt) {
      throw new BadRequestException('Offer has expired');
    }

    return offer;
  }

  /**
   * Staff: Scan offer ticket - validate and mark as used or start timer.
   */
  async scanTicket(token: string, staffId: string) {
    const ticket = await this.findTicketByTokenForStaff(token, staffId);

    if (ticket.status === OfferTicketStatus.USED) {
      throw new BadRequestException('Ticket already used');
    }
    if (ticket.status === OfferTicketStatus.EXPIRED) {
      throw new BadRequestException('Ticket expired');
    }
    if (ticket.status === OfferTicketStatus.CANCELLED) {
      throw new BadRequestException('Ticket cancelled');
    }

    const now = new Date();

    // Free tickets may carry a last day to use them (see issueFree).
    const validUntil: unknown = ticket.metadata?.validUntil;
    if (
      ticket.status === OfferTicketStatus.VALID &&
      typeof validUntil === 'string' &&
      now > new Date(validUntil)
    ) {
      throw new BadRequestException('Ticket expired');
    }

    if (ticket.ticketKind === OfferTicketKind.STANDARD) {
      ticket.status = OfferTicketStatus.USED;
      ticket.scannedAt = now;
      ticket.staffId = staffId;
      await this.ticketRepo.save(ticket);

      await this.notifyTicketScanned(ticket, 'used');

      return {
        success: true,
        message: 'Ticket validated successfully',
        ticket,
      };
    }

    if (ticket.ticketKind === OfferTicketKind.TIMED) {
      const offer = await this.offerProductRepo.findOne({
        where: { id: ticket.offerProductId },
      });
      const durationHours = offer?.hoursConfig?.durationHours || 3;

      ticket.status = OfferTicketStatus.IN_USE;
      ticket.scannedAt = now;
      ticket.startedAt = now;
      ticket.expiresAt = new Date(
        now.getTime() + durationHours * 60 * 60 * 1000,
      );
      ticket.staffId = staffId;
      await this.ticketRepo.save(ticket);

      await this.notifyTicketScanned(ticket, 'started', { durationHours });

      return {
        success: true,
        message: 'Timer started',
        ticket: {
          ...ticket,
          durationHours,
        },
      };
    }

    throw new BadRequestException('Invalid ticket kind');
  }

  private async notifyTicketScanned(
    ticket: OfferTicket,
    mode: 'used' | 'started',
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    const offer = await this.offerProductRepo.findOne({
      where: { id: ticket.offerProductId },
    });
    const offerTitle = offer?.title || '';

    // User push: تأكيد له أن تذكرته استخدمت/بدأت
    try {
      await this.notificationsService.enqueue({
        type: 'ADMIN_MESSAGE',
        to: { userId: ticket.userId },
        data: {
          message:
            mode === 'used'
              ? `تم استخدام تذكرتك "${offerTitle}" الآن.`
              : `بدأ مؤقت تذكرتك "${offerTitle}".`,
          ticketId: ticket.id,
          ...extra,
        },
        channels: ['push'],
        lang: 'ar',
      });
    } catch (e) {
      this.logger.warn(
        `Failed to push scan notification to user: ${(e as Error).message}`,
      );
    }

    // Admin event
    await this.adminNotifications.notify({
      type: 'OFFER_TICKET_SCANNED',
      severity: 'info',
      title: mode === 'used' ? 'مسح تذكرة عرض' : 'بدء مؤقت تذكرة',
      body: offerTitle || 'تذكرة عرض',
      branchId: ticket.branchId || offer?.branchId || null,
      resourceType: 'offer_ticket',
      resourceId: ticket.id,
      data: {
        offerProductId: ticket.offerProductId,
        offerTitle,
        userId: ticket.userId,
        staffId: ticket.staffId,
        mode,
        ...extra,
      },
    });
  }

  async findStaffScans(
    staffId: string,
    page: number = 1,
    limit: number = 50,
    dateFrom?: string,
    dateTo?: string,
  ) {
    const from = dateFrom ? new Date(dateFrom) : undefined;
    const to = dateTo ? new Date(dateTo) : undefined;

    const qb = this.ticketRepo
      .createQueryBuilder('ticket')
      .leftJoinAndSelect('ticket.user', 'user')
      .leftJoinAndSelect('ticket.branch', 'branch')
      .where('ticket.staffId = :staffId', { staffId })
      .andWhere('ticket.scannedAt IS NOT NULL')
      .orderBy('ticket.scannedAt', 'DESC')
      .skip((Math.max(page, 1) - 1) * Math.max(limit, 1))
      .take(Math.max(limit, 1));

    if (from && !Number.isNaN(from.getTime())) {
      qb.andWhere('ticket.scannedAt >= :from', { from });
    }
    if (to && !Number.isNaN(to.getTime())) {
      qb.andWhere('ticket.scannedAt <= :to', { to });
    }

    const [scans, total] = await qb.getManyAndCount();

    return {
      scans: scans.map((ticket) => ({
        id: ticket.id,
        status: ticket.status,
        ticketKind: ticket.ticketKind,
        scannedAt: ticket.scannedAt,
        customerName: ticket.user?.name || 'Unknown',
        branchName:
          ticket.branch?.name_ar ||
          ticket.branch?.name_en ||
          'Unknown Branch',
      })),
      total,
      page,
      limit,
    };
  }

  /**
   * Find offer by ID.
   */
  async findOfferById(offerProductId: string): Promise<OfferProduct> {
    const offer = await this.offerProductRepo.findOne({
      where: { id: offerProductId },
    });
    if (!offer) {
      throw new NotFoundException('Offer not found');
    }
    return offer;
  }

  private async findBookingsList(
    page: number,
    limit: number,
    filters: OfferBookingListFilters,
  ) {
    const qb = this.bookingRepo
      .createQueryBuilder('booking')
      .leftJoinAndSelect('booking.user', 'user')
      .leftJoinAndSelect('booking.branch', 'branch')
      .leftJoinAndSelect('booking.offerProduct', 'offerProduct')
      .loadRelationCountAndMap('booking.ticketsCount', 'booking.tickets');

    if (filters.branchId) {
      qb.andWhere('booking.branchId = :branchId', {
        branchId: filters.branchId,
      });
    }

    if (filters.status) {
      qb.andWhere('booking.status = :status', { status: filters.status });
    }

    if (filters.paymentStatus) {
      qb.andWhere('booking.paymentStatus = :paymentStatus', {
        paymentStatus: filters.paymentStatus,
      });
    }

    if (filters.from) {
      qb.andWhere('booking.createdAt >= :from', { from: filters.from });
    }

    if (filters.to) {
      qb.andWhere('booking.createdAt <= :to', { to: filters.to });
    }

    if (filters.search?.trim()) {
      const search = `%${filters.search.trim().toLowerCase()}%`;
      qb.andWhere(
        `(
          LOWER(COALESCE(user.name, '')) LIKE :search OR
          LOWER(COALESCE(user.phone, '')) LIKE :search OR
          LOWER(COALESCE(branch.name_ar, branch.name_en, '')) LIKE :search OR
          LOWER(COALESCE(offerProduct.title, booking.offerSnapshot->>'title', '')) LIKE :search OR
          LOWER(COALESCE(booking.id::text, '')) LIKE :search
        )`,
        { search },
      );
    }

    qb.orderBy('booking.createdAt', 'DESC');

    const [items, total] = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    const statsQb = this.bookingRepo
      .createQueryBuilder('booking')
      .select('COUNT(*)', 'total')
      .addSelect(
        `SUM(CASE WHEN booking.status = :activeStatus THEN 1 ELSE 0 END)`,
        'active',
      )
      .addSelect(
        `SUM(CASE WHEN booking.status = :completedStatus THEN 1 ELSE 0 END)`,
        'completed',
      )
      .addSelect(
        `SUM(CASE WHEN booking.status = :cancelledStatus THEN 1 ELSE 0 END)`,
        'cancelled',
      )
      .addSelect(
        `SUM(CASE WHEN booking.paymentStatus = :completedPaymentStatus THEN 1 ELSE 0 END)`,
        'paid',
      )
      .addSelect(
        `COALESCE(SUM(CASE WHEN booking.paymentStatus = :completedPaymentStatus THEN booking.totalPrice ELSE 0 END), 0)`,
        'revenue',
      )
      .setParameters({
        activeStatus: OfferBookingStatus.ACTIVE,
        completedStatus: OfferBookingStatus.COMPLETED,
        cancelledStatus: OfferBookingStatus.CANCELLED,
        completedPaymentStatus: OfferBookingPaymentStatus.COMPLETED,
      });

    if (filters.branchId) {
      statsQb.andWhere('booking.branchId = :branchId', {
        branchId: filters.branchId,
      });
    }
    if (filters.status) {
      statsQb.andWhere('booking.status = :status', { status: filters.status });
    }
    if (filters.paymentStatus) {
      statsQb.andWhere('booking.paymentStatus = :paymentStatus', {
        paymentStatus: filters.paymentStatus,
      });
    }
    if (filters.from) {
      statsQb.andWhere('booking.createdAt >= :from', { from: filters.from });
    }
    if (filters.to) {
      statsQb.andWhere('booking.createdAt <= :to', { to: filters.to });
    }

    const rawStats = await statsQb.getRawOne<{
      total: string;
      active: string;
      completed: string;
      cancelled: string;
      paid: string;
      revenue: string;
    }>();

    return {
      bookings: items.map((booking: any) => ({
        id: booking.id,
        status: booking.status,
        paymentStatus: booking.paymentStatus,
        quantity: Number(booking.quantity ?? 1),
        subtotal: Number(booking.subtotal || 0),
        addonsTotal: Number(booking.addonsTotal || 0),
        totalPrice: Number(booking.totalPrice || 0),
        selectedAddOns: booking.selectedAddOns || [],
        contactPhone: booking.contactPhone || '',
        createdAt: booking.createdAt,
        updatedAt: booking.updatedAt,
        ticketsCount: Number(booking.ticketsCount || 0),
        user: {
          id: booking.userId,
          name: booking.user?.name || 'User',
          phone: this.decryptPhone(booking.user?.phone),
          email: booking.user?.email || '',
        },
        branch: {
          id: booking.branchId,
          name: booking.branch?.name_ar || booking.branch?.name_en || 'Branch',
        },
        offer: {
          id: booking.offerProductId,
          title:
            booking.offerProduct?.title ||
            booking.offerSnapshot?.title ||
            'Offer',
          category:
            booking.offerProduct?.offerCategory ||
            booking.offerSnapshot?.offerCategory ||
            OfferCategory.TICKET_BASED,
          price:
            booking.offerProduct?.price != null
              ? Number(booking.offerProduct.price)
              : Number(booking.offerSnapshot?.price || 0),
          currency:
            booking.offerProduct?.currency ||
            booking.offerSnapshot?.currency ||
            'SAR',
          imageUrl:
            booking.offerProduct?.imageUrl ||
            booking.offerSnapshot?.imageUrl ||
            null,
        },
      })),
      stats: {
        total: Number(rawStats?.total || 0),
        active: Number(rawStats?.active || 0),
        completed: Number(rawStats?.completed || 0),
        cancelled: Number(rawStats?.cancelled || 0),
        paid: Number(rawStats?.paid || 0),
        revenue: Number(rawStats?.revenue || 0),
      },
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  private buildOfferTypeSummary(offer: OfferProduct): string {
    if (offer.offerCategory === OfferCategory.HOUR_BASED) {
      const duration = Number(offer.hoursConfig?.durationHours || 0);
      const bonus = Number(offer.hoursConfig?.bonusHours || 0);
      const isOpenTime = offer.hoursConfig?.isOpenTime === true;
      if (isOpenTime) {
        return 'open_time';
      }
      if (duration > 0 && bonus > 0) {
        return `${duration}_plus_${bonus}_hours`;
      }
      if (duration > 0) {
        return `${duration}_hours`;
      }
    }

    const paid = Number(offer.ticketConfig?.paidTicketCount || 1);
    const free = Number(offer.ticketConfig?.freeTicketCount || 0);
    if (free > 0) {
      return `${paid}_plus_${free}_tickets`;
    }
    return 'single_entry';
  }

  private buildOfferSnapshot(offer: OfferProduct, quantity: number = 1) {
    return {
      id: offer.id,
      title: offer.title,
      description: offer.description,
      imageUrl: offer.imageUrl,
      termsAndConditions: offer.termsAndConditions,
      offerCategory: offer.offerCategory,
      offerType: this.buildOfferTypeSummary(offer),
      ticketMode: 'single_ticket',
      price: Number(offer.price),
      currency: offer.currency,
      ticketConfig: offer.ticketConfig,
      hoursConfig: offer.hoursConfig,
      includedAddOns: offer.includedAddOns,
      qrBranchIds: offer.qrBranchIds ?? null,
      quantity,
      ticketCount: quantity,
      paidTicketsCount: quantity,
      freeTicketsCount: 0,
      durationHours: offer.hoursConfig?.durationHours ?? null,
      bonusHours: offer.hoursConfig?.bonusHours ?? 0,
      isOpenTime: offer.hoursConfig?.isOpenTime ?? false,
      includedItems: (offer.includedAddOns || []).map((item) => item.name),
    };
  }

  private resolveSelectedAddOns(
    offer: OfferProduct,
    selected?: { id: string; quantity: number }[],
  ) {
    const catalog = new Map(
      (offer.includedAddOns || []).map((item) => [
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

  private async findBookingDetail(bookingId: string, branchId?: string) {
    const whereClause: Record<string, any> = { id: bookingId };
    if (branchId) whereClause.branchId = branchId;

    const booking = await this.bookingRepo.findOne({
      where: whereClause,
      relations: ['user', 'branch', 'offerProduct', 'tickets'],
    });

    if (!booking) {
      throw new NotFoundException('Offer booking not found');
    }

    await this.expireTimedTicketsPastDeadline(booking.tickets || []);

    // Staff can show or scan a ticket's QR from the dashboard (e.g. when the
    // customer can't open the app); rendered here so the console needs no QR lib.
    const orderedTickets = [...(booking.tickets || [])].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
    const tickets = await Promise.all(
      orderedTickets.map(async (ticket) => {
        const qrData: string | null = ticket.metadata?.qrData ?? null;
        let qrImage: string | null = null;
        if (qrData) {
          try {
            qrImage = await this.qrCodeService.generateQRCode(qrData);
          } catch {
            qrImage = null;
          }
        }
        return {
          id: ticket.id,
          ticketKind: ticket.ticketKind,
          status: ticket.status,
          scannedAt: ticket.scannedAt,
          startedAt: ticket.startedAt,
          expiresAt: ticket.expiresAt,
          createdAt: ticket.createdAt,
          qrData,
          qrImage,
        };
      }),
    );

    return {
      id: booking.id,
      status: booking.status,
      paymentStatus: booking.paymentStatus,
      quantity: Number(booking.quantity ?? 1),
      subtotal: Number(booking.subtotal || 0),
      addonsTotal: Number(booking.addonsTotal || 0),
      totalPrice: Number(booking.totalPrice || 0),
      selectedAddOns: booking.selectedAddOns || [],
      contactPhone: booking.contactPhone || '',
      createdAt: booking.createdAt,
      updatedAt: booking.updatedAt,
      ticketsCount: tickets.length,
      tickets,
      user: {
        id: booking.userId,
        name: booking.user?.name || 'User',
        phone: this.decryptPhone(booking.user?.phone),
        email: booking.user?.email || '',
      },
      branch: {
        id: booking.branchId,
        name: booking.branch?.name_ar || booking.branch?.name_en || 'Branch',
      },
      offer: {
        id: booking.offerProductId,
        title:
          booking.offerProduct?.title ||
          booking.offerSnapshot?.title ||
          'Offer',
        category:
          booking.offerProduct?.offerCategory ||
          booking.offerSnapshot?.offerCategory ||
          OfferCategory.TICKET_BASED,
        price:
          booking.offerProduct?.price != null
            ? Number(booking.offerProduct.price)
            : Number(booking.offerSnapshot?.price || 0),
        currency:
          booking.offerProduct?.currency ||
          booking.offerSnapshot?.currency ||
          'SAR',
        imageUrl:
          booking.offerProduct?.imageUrl ||
          booking.offerSnapshot?.imageUrl ||
          null,
        description:
          booking.offerProduct?.description ||
          booking.offerSnapshot?.description ||
          null,
      },
    };
  }

  /** A free ticket for an offer (no payment), e.g. from a bulk ticket batch. */
  async issueFree(
    userId: string,
    offer: OfferProduct,
    opts: { metadata: Record<string, unknown>; validUntil?: Date | null },
  ): Promise<OfferTicket> {
    return this.dataSource.transaction(async (manager) => {
      const booking = await manager.save(
        manager.create(OfferBooking, {
          userId,
          branchId: offer.branchId,
          offerProductId: offer.id,
          quantity: 1,
          offerSnapshot: this.buildOfferSnapshot(offer, 1),
          subtotal: 0,
          addonsTotal: 0,
          totalPrice: 0,
          paymentStatus: OfferBookingPaymentStatus.COMPLETED,
          status: OfferBookingStatus.ACTIVE,
          metadata: opts.metadata,
        }),
      );
      const ticket = await this.createOfferTicket(
        { manager },
        booking,
        offer,
        offer.offerCategory === OfferCategory.HOUR_BASED
          ? OfferTicketKind.TIMED
          : OfferTicketKind.STANDARD,
      );
      if (opts.validUntil) {
        ticket.metadata = {
          ...ticket.metadata,
          validUntil: opts.validUntil.toISOString(),
        };
        await manager.save(ticket);
      }
      return ticket;
    });
  }

  /**
   * Create a single offer ticket with QR token.
   */
  private async createOfferTicket(
    queryRunner: any,
    booking: OfferBooking,
    offer: OfferProduct,
    ticketKind: OfferTicketKind,
  ): Promise<OfferTicket> {
    const provisionalQrToken = this.qrCodeService.generateOfferTicketToken(
      `pending-${booking.id}-${Date.now()}`,
    );

    const ticket = queryRunner.manager.create(OfferTicket, {
      offerBookingId: booking.id,
      userId: booking.userId,
      branchId: booking.branchId,
      offerProductId: offer.id,
      ticketKind,
      qrTokenHash: this.qrCodeService.hashToken(provisionalQrToken),
      status: OfferTicketStatus.VALID,
      metadata: {
        offerTitle: offer.title,
        offerCategory: offer.offerCategory,
        offerType: this.buildOfferTypeSummary(offer),
        termsAndConditions: offer.termsAndConditions || null,
        includedAddOns: offer.includedAddOns || [],
        hoursConfig: offer.hoursConfig || null,
      },
    });

    const savedTicket = await queryRunner.manager.save(OfferTicket, ticket);

    // Generate QR token with the ticket ID
    const rawToken = this.qrCodeService.generateOfferTicketToken(
      savedTicket.id,
    );
    const qrTokenHash = this.qrCodeService.hashToken(rawToken);

    // Update ticket with QR token hash
    savedTicket.qrTokenHash = qrTokenHash;
    await queryRunner.manager.save(OfferTicket, savedTicket);

    // Store the raw token in metadata so we can return it to the user
    // (the raw token is only shown as QR code, hash is used for lookups)
    savedTicket.metadata = {
      ...(savedTicket.metadata || {}),
      qrData: rawToken,
    };
    await queryRunner.manager.save(OfferTicket, savedTicket);

    return savedTicket;
  }
}
