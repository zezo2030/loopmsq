import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import {
  EventRequest,
  EventRequestStatus,
} from '../../database/entities/event-request.entity';
import { Booking, BookingStatus } from '../../database/entities/booking.entity';
import { Ticket, TicketStatus } from '../../database/entities/ticket.entity';
import { Payment, PaymentStatus } from '../../database/entities/payment.entity';
import { CreateEventRequestDto } from './dto/create-event-request.dto';
import { QuoteEventRequestDto } from './dto/quote-event-request.dto';
import { CancelEventRequestDto } from './dto/cancel-event-request.dto';
import { NotificationsService } from '../notifications/notifications.service';
import { AdminNotificationsService } from '../admin-notifications/admin-notifications.service';
import { ContentService } from '../content/content.service';
import { AdminConfigService } from '../admin-config/admin-config.service';
import { CouponsService } from '../coupons/coupons.service';
import type { CouponProductType } from '../../database/entities/coupon.entity';
import { resolveEventTicketWindow } from '../../utils/event-ticket-window.util';
import * as crypto from 'crypto';
import { calculatePrivateEventPrice } from './private-event-pricing';
import { PackagesService } from '../packages/packages.service';
import {
  packagePricing,
  snapshotPackage,
} from '../packages/event-package.util';
import { EventInvitationDto } from './dto/event-invitation.dto';

type ResolvedEventAddon = {
  id: string;
  name: string;
  category?: string;
  description?: string | null;
  imageUrl?: string | null;
  price: number;
  quantity: number;
  metadata?: Record<string, unknown> | null;
  [key: string]: unknown;
};

@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);

  private static readonly FIXED_DURATION_HOURS = 2;
  private static readonly TIME_SLOTS = [
    '16:00-18:00',
    '19:00-21:00',
    '22:00-00:00',
  ] as const;

  constructor(
    @InjectRepository(EventRequest)
    private readonly eventRepo: Repository<EventRequest>,
    @InjectRepository(Booking)
    private readonly bookingRepo: Repository<Booking>,
    @InjectRepository(Ticket)
    private readonly ticketRepo: Repository<Ticket>,
    @InjectRepository(Payment)
    private readonly paymentRepo: Repository<Payment>,
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationsService,
    private readonly adminNotifications: AdminNotificationsService,
    private readonly contentService: ContentService,
    private readonly adminConfigService: AdminConfigService,
    private readonly couponsService: CouponsService,
    private readonly packages: PackagesService,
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

  async getPublicConfig(branchId?: string, date?: string) {
    const addOns = await this.getEventAddOnCatalog(branchId);
    const config = await this.adminConfigService.getPrivateEventTermsConfig();
    let timeSlots: string[] = [...EventsService.TIME_SLOTS];
    let bookedTimeSlots: string[] = [];

    if (branchId && date) {
      const availability = await this.getAvailableSlotsForDate(branchId, date);
      timeSlots = availability.availableSlots;
      bookedTimeSlots = availability.bookedSlots;
    }

    const packages = (await this.packages.listBookable(branchId)).map((p) => ({
      ...snapshotPackage(p),
      eventType: p.eventType,
      description: p.description,
      maxPersons: packagePricing(p, config).maxPersons,
    }));

    return {
      packages,
      baseHallRentalPrice: config.baseHallRentalPrice,
      depositPercentage: config.depositPercentage,
      maxPersons: config.maxPersons,
      includedPersons: config.includedPersons,
      extraPersonPrice: config.extraPersonPrice,
      durationHours: EventsService.FIXED_DURATION_HOURS,
      timeSlots,
      bookedTimeSlots,
      terms: config.terms,
      addOns,
    };
  }

  private async getAvailableSlotsForDate(branchId: string, date: string) {
    const normalizedDate = String(date).split('T')[0].trim();
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    if (!datePattern.test(normalizedDate)) {
      throw new BadRequestException('Invalid date format. Use YYYY-MM-DD');
    }

    this.logger.log(
      `Checking slot availability for branch ${branchId} on date ${normalizedDate}`,
    );

    const availableSlots: string[] = [];
    const bookedSlots: string[] = [];

    for (const slot of EventsService.TIME_SLOTS) {
      const { startTime, endTime } = this.buildSlotWindow(normalizedDate, slot);
      const isBooked = await this.hasSlotConflict(branchId, startTime, endTime);

      this.logger.log(
        `Slot ${slot}: ${isBooked ? 'BOOKED' : 'AVAILABLE'} (checking ${startTime.toISOString()} - ${endTime.toISOString()})`,
      );

      if (isBooked) {
        bookedSlots.push(slot);
      } else {
        availableSlots.push(slot);
      }
    }

    this.logger.log(
      `Result - Available: ${availableSlots.join(', ')}, Booked: ${bookedSlots.join(', ')}`,
    );

    return { availableSlots, bookedSlots };
  }

  private async hasSlotConflict(
    branchId: string,
    startTime: Date,
    endTime: Date,
  ): Promise<boolean> {
    const activeEventStatuses = [
      EventRequestStatus.QUOTED,
      EventRequestStatus.PAID,
      EventRequestStatus.DEPOSIT_PAID,
      EventRequestStatus.CONFIRMED,
    ];
    const activeBookingStatuses = [
      BookingStatus.PENDING,
      BookingStatus.CONFIRMED,
      BookingStatus.COMPLETED,
    ];

    this.logger.debug(
      `Checking conflicts for branch ${branchId}, slot ${startTime.toISOString()} - ${endTime.toISOString()}`,
    );

    const conflictingEvent = await this.eventRepo
      .createQueryBuilder('event')
      .where('event.branchId = :branchId', { branchId })
      .andWhere('event.status IN (:...statuses)', {
        statuses: activeEventStatuses,
      })
      .andWhere('event.startTime < :endTime', { endTime })
      .andWhere(
        '(event.startTime + make_interval(hours => event.durationHours)) > :startTime',
        { startTime },
      )
      .getOne();

    if (conflictingEvent) {
      this.logger.log(
        `Found conflicting event ${conflictingEvent.id} (status: ${conflictingEvent.status}, startTime: ${conflictingEvent.startTime}, duration: ${conflictingEvent.durationHours}h) blocking slot`,
      );
      return true;
    }

    const conflictingBooking = await this.bookingRepo
      .createQueryBuilder('booking')
      .where('booking.branchId = :branchId', { branchId })
      .andWhere('booking.status IN (:...statuses)', {
        statuses: activeBookingStatuses,
      })
      .andWhere('booking.startTime < :endTime', { endTime })
      .andWhere(
        '(booking.startTime + make_interval(hours => booking.durationHours)) > :startTime',
        { startTime },
      )
      .getOne();

    if (conflictingBooking) {
      this.logger.log(
        `Found conflicting booking ${conflictingBooking.id} (status: ${conflictingBooking.status}, startTime: ${conflictingBooking.startTime}, duration: ${conflictingBooking.durationHours}h) blocking slot`,
      );
      return true;
    }

    this.logger.debug('No conflicts found for this slot');
    return false;
  }

  async createRequest(userId: string, dto: CreateEventRequestDto) {
    const branch = await this.contentService.findBranchById(dto.branchId);
    if (!branch.hasEventBookings) {
      throw new BadRequestException(
        'This branch does not accept special event booking requests',
      );
    }
    const existingQuotedRequest = await this.eventRepo.findOne({
      where: {
        requesterId: userId,
        branchId: dto.branchId,
        status: EventRequestStatus.QUOTED,
      },
      order: { createdAt: 'DESC' },
    });
    if (existingQuotedRequest) {
      throw new BadRequestException({
        message:
          'You already have a quoted private event request for this branch. Please complete payment first.',
        code: 'EVENT_REQUEST_PAYMENT_PENDING',
        eventRequestId: existingQuotedRequest.id,
      });
    }
    if (!dto.acceptedTerms) {
      throw new BadRequestException('Terms and conditions must be accepted');
    }
    const { startTime, endTime } = this.buildSlotWindow(
      dto.startTime,
      dto.selectedTimeSlot,
    );
    await this.ensureNoConflict(dto.branchId, startTime, endTime);

    const {
      packageSnapshot,
      resolvedAddOns,
      hallRentalPrice,
      extraPersonsAmount,
      addOnsSubtotal,
      grossAmount,
      totalAmount,
      depositAmount,
    } = await this.priceEventRequest(dto, userId);
    const remainingAmount =
      dto.paymentOption === 'deposit'
        ? this.normalizeMoney(totalAmount - depositAmount)
        : 0;

    const req = this.eventRepo.create({
      requesterId: userId,
      type: dto.type,
      decorated:
        resolvedAddOns.some((item) => item.category === 'event_decor') ||
        dto.decorated ||
        false,
      branchId: dto.branchId,
      startTime,
      durationHours: EventsService.FIXED_DURATION_HOURS,
      selectedTimeSlot: dto.selectedTimeSlot,
      persons: dto.persons,
      packageSnapshot,
      addOns: resolvedAddOns as any,
      notes: dto.notes,
      acceptedTerms: true,
      status: EventRequestStatus.QUOTED,
      quotedPrice: totalAmount,
      hallRentalPrice,
      extraPersonsAmount,
      addOnsSubtotal,
      totalAmount,
      paymentOption: dto.paymentOption,
      depositAmount,
      amountPaid: 0,
      remainingAmount,
      paymentMethod: dto.paymentMethod,
    });
    const saved = await this.eventRepo.save(req);

    // Record coupon redemption (best-effort, idempotent on event request id).
    await this.couponsService.tryRedeem({
      code: dto.couponCode,
      userId,
      amount: grossAmount,
      reference: saved.id,
      branchId: dto.branchId || undefined,
      productType: 'event',
    });

    await this.adminNotifications.notify({
      type: 'EVENT_REQUEST_CREATED',
      severity: 'warning',
      title: 'طلب مناسبة خاصة جديد',
      body: `${saved.type} — ${saved.persons} شخص — ${new Date(saved.startTime).toLocaleString('ar')}`,
      branchId: saved.branchId || null,
      resourceType: 'event_request',
      resourceId: saved.id,
      data: {
        userId,
        eventType: saved.type,
        persons: saved.persons,
        startTime: saved.startTime,
        totalAmount: saved.totalAmount,
        paymentOption: saved.paymentOption,
      },
    });

    return { id: saved.id };
  }

  async getRequest(user: any, id: string) {
    const req = await this.eventRepo.findOne({
      where: { id },
      relations: ['requester'],
    });
    if (!req) throw new NotFoundException('Request not found');
    const isOwner = req.requesterId === user.id;
    const roles: string[] = user.roles || [];
    const isStaff = roles.includes('staff') || roles.includes('admin');
    if (!isOwner && !isStaff) throw new ForbiddenException('Not allowed');

    if (req.branchId) {
      try {
        const branch = await this.contentService.findBranchById(req.branchId);
        (req as any).branch = branch;
      } catch (error) {
        this.logger.error(
          `Failed to load branch ${req.branchId} for event request ${req.id}`,
          error,
        );
      }
    }

    return req;
  }

  async findUserRequests(
    userId: string,
    page: number = 1,
    limit: number = 10,
    filters?: { status?: string; type?: string },
  ): Promise<{
    requests: EventRequest[];
    total: number;
    page: number;
    totalPages: number;
  }> {
    const where: any = { requesterId: userId };
    if (filters?.status) where.status = filters.status as any;
    if (filters?.type) where.type = filters.type;

    const [requests, total] = await this.eventRepo.findAndCount({
      where,
      relations: ['requester'],
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    for (const request of requests) {
      if (request.branchId) {
        try {
          const branch = await this.contentService.findBranchById(
            request.branchId,
          );
          (request as any).branch = branch;
        } catch (error) {
          this.logger.error(
            `Failed to load branch ${request.branchId} for event request ${request.id}`,
            error,
          );
        }
      }
    }

    return {
      requests,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Branch manager: list event (special booking) requests for their branch,
   * with full add-on details so the staff app can display them.
   */
  async findBranchRequests(
    branchId: string,
    page: number = 1,
    limit: number = 10,
    filters?: { status?: string; type?: string },
  ): Promise<{
    data: ReturnType<EventsService['mapBranchEventRequest']>[];
    total: number;
    page: number;
    totalPages: number;
  }> {
    const where: any = { branchId };
    if (filters?.status) where.status = filters.status as any;
    if (filters?.type) where.type = filters.type;

    const [requests, total] = await this.eventRepo.findAndCount({
      where,
      relations: ['requester'],
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    let branchName = '';
    try {
      const branch = await this.contentService.findBranchById(branchId);
      branchName = branch.name_en || branch.name_ar || '';
    } catch (error) {
      this.logger.error(`Failed to load branch ${branchId}`, error);
    }

    return {
      data: requests.map((req) => this.mapBranchEventRequest(req, branchName)),
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  private mapBranchEventRequest(req: EventRequest, branchName: string) {
    const addOns = Array.isArray(req.addOns) ? req.addOns : [];
    return {
      id: req.id,
      type: req.type,
      status: req.status,
      branchName,
      customerName: req.requester?.name ?? 'Unknown',
      customerPhone: req.requester?.phone ?? null,
      startTime: req.startTime,
      durationHours: req.durationHours,
      selectedTimeSlot: req.selectedTimeSlot,
      persons: req.persons,
      decorated: req.decorated,
      notes: req.notes ?? null,
      hallRentalPrice: Number(req.hallRentalPrice ?? 0),
      extraPersonsAmount: Number(req.extraPersonsAmount ?? 0),
      addOnsSubtotal: Number(req.addOnsSubtotal ?? 0),
      totalAmount: Number(req.totalAmount ?? req.quotedPrice ?? 0),
      depositAmount: Number(req.depositAmount ?? 0),
      amountPaid: Number(req.amountPaid ?? 0),
      remainingAmount: Number(req.remainingAmount ?? 0),
      paymentOption: req.paymentOption,
      paymentMethod: req.paymentMethod ?? null,
      refundDueAmount: Number(req.refundDueAmount ?? 0),
      cancelledAt: req.cancelledAt ?? null,
      cancellationReason: req.cancellationReason ?? null,
      packageName: req.packageSnapshot?.name ?? null,
      // Included services first, so the branch sees what to prepare.
      addOns: [
        ...(req.packageSnapshot?.items ?? []).map((name) => ({
          id: '',
          name,
          price: 0,
          quantity: 1,
          category: 'event_package',
        })),
        ...addOns,
      ].map((a: any) => ({
        id: a?.id ?? '',
        name: a?.name ?? '',
        price: Number(a?.price ?? 0),
        quantity: Number(a?.quantity ?? 1),
        category: a?.category ?? null,
        imageUrl: a?.imageUrl ?? null,
        selectedColors: a?.selectedColors ?? null,
      })),
      createdAt: req.createdAt,
    };
  }

  async quote(id: string, dto: QuoteEventRequestDto) {
    const req = await this.eventRepo.findOne({ where: { id } });
    if (!req) throw new NotFoundException('Request not found');
    if (
      ![
        EventRequestStatus.SUBMITTED,
        EventRequestStatus.UNDER_REVIEW,
        EventRequestStatus.QUOTED,
      ].includes(req.status)
    ) {
      throw new BadRequestException('Request is not in a quotable state');
    }

    const base =
      dto.basePrice ?? Number(req.hallRentalPrice ?? req.quotedPrice ?? 0);
    const addOnsTotal = this.normalizeMoney(
      (req.addOns || []).reduce((s, a) => s + a.price * a.quantity, 0),
    );
    const total = this.normalizeMoney(
      base + Number(req.extraPersonsAmount ?? 0) + addOnsTotal,
    );
    const { depositPercentage } =
      await this.adminConfigService.getPrivateEventTermsConfig();
    const depositAmount = this.normalizeMoney(
      total * (depositPercentage / 100),
    );
    const paymentOption = req.paymentOption === 'deposit' ? 'deposit' : 'full';

    req.hallRentalPrice = base;
    req.addOnsSubtotal = addOnsTotal;
    req.quotedPrice = total;
    req.totalAmount = total;
    req.depositAmount = depositAmount;
    req.remainingAmount =
      paymentOption === 'deposit'
        ? this.normalizeMoney(total - depositAmount)
        : 0;
    req.status = EventRequestStatus.QUOTED;
    await this.eventRepo.save(req);

    await this.notifications.enqueue({
      type: 'EVENT_STATUS',
      to: { userId: req.requesterId },
      data: { status: 'QUOTED' },
      channels: ['sms', 'push'],
    });

    return { quotedPrice: req.quotedPrice };
  }

  async confirm(id: string) {
    const req = await this.eventRepo.findOne({ where: { id } });
    if (!req) throw new NotFoundException('Request not found');
    if (
      ![
        EventRequestStatus.PAID,
        EventRequestStatus.DEPOSIT_PAID,
        EventRequestStatus.CONFIRMED,
      ].includes(req.status)
    ) {
      throw new BadRequestException(
        'Event cannot be confirmed before successful payment',
      );
    }

    if (req.status !== EventRequestStatus.CONFIRMED) {
      const hasCompletedPayment = await this.paymentRepo.exist({
        where: {
          eventRequestId: req.id,
          status: PaymentStatus.COMPLETED,
        },
      });
      if (!hasCompletedPayment) {
        throw new BadRequestException(
          'Event cannot be confirmed before successful payment',
        );
      }
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const totalAmount = Number(
        req.totalAmount ?? req.quotedPrice ?? req.hallRentalPrice ?? 0,
      );
      if (totalAmount <= 0) {
        throw new BadRequestException('Event request has no payable amount');
      }

      let savedBooking: Booking | null = null;
      if (req.bookingId) {
        savedBooking = await queryRunner.manager.findOne(Booking, {
          where: { id: req.bookingId },
        });
      }

      if (!savedBooking) {
        savedBooking = await this.createBookingArtifacts(queryRunner, req);
        req.bookingId = savedBooking.id;
      }

      req.status =
        Number(req.remainingAmount ?? 0) > 0
          ? EventRequestStatus.DEPOSIT_PAID
          : EventRequestStatus.CONFIRMED;
      await queryRunner.manager.save(req);
      await queryRunner.commitTransaction();

      await this.notifications.enqueue({
        type: 'EVENT_STATUS',
        to: { userId: req.requesterId },
        data: { status: req.status.toUpperCase(), bookingId: savedBooking.id },
        channels: ['sms', 'push'],
      });

      return { success: true, bookingId: savedBooking.id, status: req.status };
    } catch (e) {
      await queryRunner.rollbackTransaction();
      this.logger.error(`Failed to confirm event ${id}`, e);
      throw e;
    } finally {
      await queryRunner.release();
    }
  }

  async cancel(
    id: string,
    user: { id: string; roles?: string[]; branchId?: string },
    dto: CancelEventRequestDto,
  ) {
    const req = await this.eventRepo.findOne({ where: { id } });
    if (!req) throw new NotFoundException('Request not found');

    const roles: string[] = user.roles || [];
    const isAdmin = roles.includes('admin');
    const isStaff = roles.includes('staff');
    const isBranchManager = roles.includes('branch_manager');
    if (!isAdmin && !isStaff && !isBranchManager) {
      throw new ForbiddenException('Not allowed to cancel this request');
    }
    if (isBranchManager && user.branchId && req.branchId !== user.branchId) {
      throw new ForbiddenException('Not allowed to cancel requests for other branches');
    }

    if (req.status === EventRequestStatus.CANCELLED) {
      throw new BadRequestException('Request is already cancelled');
    }
    if (req.status === EventRequestStatus.REJECTED) {
      throw new BadRequestException('Rejected requests cannot be cancelled');
    }

    const paidAmount = this.normalizeMoney(Number(req.amountPaid ?? 0));
    const refundDueAmount =
      paidAmount > 0
        ? paidAmount
        : req.paymentOption === 'deposit' && Number(req.depositAmount ?? 0) > 0
          ? this.normalizeMoney(Number(req.depositAmount ?? 0))
          : 0;

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      let bookingId = req.bookingId;
      if (!bookingId) {
        const payment = await queryRunner.manager.findOne(Payment, {
          where: {
            eventRequestId: req.id,
            status: PaymentStatus.COMPLETED,
          },
          order: { createdAt: 'DESC' },
        });
        bookingId = payment?.bookingId ?? null;
      }

      if (bookingId) {
        const booking = await queryRunner.manager.findOne(Booking, {
          where: { id: bookingId },
        });
        if (booking && booking.status !== BookingStatus.CANCELLED) {
          booking.status = BookingStatus.CANCELLED;
          booking.cancelledAt = new Date();
          if (dto.reason) booking.cancellationReason = dto.reason;
          await queryRunner.manager.save(booking);
          await queryRunner.manager.update(
            Ticket,
            { bookingId: booking.id },
            { status: TicketStatus.CANCELLED },
          );
        }
      }

      req.status = EventRequestStatus.CANCELLED;
      req.cancelledAt = new Date();
      req.cancellationReason = dto.reason?.trim() || null;
      req.refundDueAmount = refundDueAmount > 0 ? refundDueAmount : null;
      await queryRunner.manager.save(req);
      await queryRunner.commitTransaction();

      await this.notifications.enqueue({
        type: 'EVENT_STATUS',
        to: { userId: req.requesterId },
        data: { status: 'CANCELLED' },
        channels: ['sms', 'push'],
      });

      await this.adminNotifications.notify({
        type: 'BOOKING_CANCELLED',
        severity: 'warning',
        title: 'تم إلغاء حجز مناسبة خاصة',
        body:
          refundDueAmount > 0
            ? `طلب #${String(req.id).slice(0, 8)} — مبلغ مستحق الاسترداد: ${refundDueAmount} ر.س`
            : `طلب #${String(req.id).slice(0, 8)}${dto.reason ? ` — ${dto.reason}` : ''}`,
        branchId: req.branchId || null,
        resourceType: 'event_request',
        resourceId: req.id,
        data: {
          refundDueAmount,
          amountPaid: paidAmount,
          paymentOption: req.paymentOption,
          reason: dto.reason ?? null,
        },
      });

      return {
        success: true,
        status: req.status,
        refundDueAmount,
        amountPaid: paidAmount,
        depositAmount: Number(req.depositAmount ?? 0),
        paymentOption: req.paymentOption,
        cancellationReason: req.cancellationReason,
        cancelledAt: req.cancelledAt,
      };
    } catch (e) {
      await queryRunner.rollbackTransaction();
      this.logger.error(`Failed to cancel event request ${id}`, e);
      throw e;
    } finally {
      await queryRunner.release();
    }
  }

  async findAllRequests(
    page: number = 1,
    limit: number = 10,
    filters?: {
      status?: string;
      type?: string;
      branchId?: string;
      from?: string;
      to?: string;
    },
  ): Promise<{
    requests: EventRequest[];
    total: number;
    page: number;
    totalPages: number;
    stats: {
      total: number;
      pending: number;
      quoted: number;
      confirmed: number;
      totalRevenue: number;
    };
  }> {
    const where: any = {};
    if (filters?.status) where.status = filters.status as any;
    if (filters?.type) where.type = filters.type;
    if (filters?.branchId) where.branchId = filters.branchId;
    if (filters?.from && filters?.to) {
      where.startTime = In([
        new Date(filters.from) as any,
        new Date(filters.to) as any,
      ]) as any;
    }

    const [requests, total] = await this.eventRepo.findAndCount({
      where,
      relations: ['requester'],
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    } as any);

    for (const request of requests) {
      if (request.branchId) {
        try {
          const branch = await this.contentService.findBranchById(
            request.branchId,
          );
          (request as any).branch = branch;
        } catch (error) {
          this.logger.error(
            `Failed to load branch ${request.branchId} for event request ${request.id}`,
            error,
          );
        }
      }
    }

    const pending = await this.eventRepo.count({
      where: [
        { ...where, status: EventRequestStatus.SUBMITTED },
        { ...where, status: EventRequestStatus.UNDER_REVIEW },
      ] as any,
    });
    const quoted = await this.eventRepo.count({
      where: { ...where, status: EventRequestStatus.QUOTED },
    });
    const confirmed = await this.eventRepo.count({
      where: [
        { ...where, status: EventRequestStatus.CONFIRMED },
        { ...where, status: EventRequestStatus.DEPOSIT_PAID },
      ] as any,
    });
    const revenueRows = await this.eventRepo.find({
      where: [
        { ...where, status: EventRequestStatus.CONFIRMED },
        { ...where, status: EventRequestStatus.DEPOSIT_PAID },
      ],
    });
    const totalRevenue = revenueRows.reduce(
      (sum, row) => sum + Number(row.amountPaid ?? 0),
      0,
    );

    return {
      requests,
      total,
      page,
      totalPages: Math.ceil(total / limit),
      stats: {
        total,
        pending,
        quoted,
        confirmed,
        totalRevenue,
      },
    };
  }

  /** Customer's invitation card; the link stays the same when it is edited. */
  async saveInvitation(userId: string, id: string, dto: EventInvitationDto) {
    const req = await this.eventRepo.findOne({ where: { id } });
    if (!req) throw new NotFoundException('Request not found');
    if (req.requesterId !== userId) throw new ForbiddenException('Not allowed');
    if (
      ![
        EventRequestStatus.DEPOSIT_PAID,
        EventRequestStatus.PAID,
        EventRequestStatus.CONFIRMED,
      ].includes(req.status)
    ) {
      throw new BadRequestException('تتوفر بطاقة الدعوة بعد تأكيد الحجز');
    }
    const invitation = {
      hostName: dto.hostName,
      message: dto.message || null,
    };
    const invitationToken =
      req.invitationToken ?? crypto.randomBytes(16).toString('hex');
    await this.eventRepo.update(id, { invitation, invitationToken });
    const base = process.env.APP_BASE_URL || 'https://kinetic-app-sa.org';
    return { ...invitation, url: `${base}/i/${invitationToken}` };
  }

  /** Only what a guest needs: no prices, phone or booking ids. */
  async findInvitation(token: string) {
    if (!/^[0-9a-f]{32}$/.test(token)) return null;
    const req = await this.eventRepo.findOne({
      where: { invitationToken: token },
    });
    if (!req?.invitation) return null;
    const branch = await this.contentService.findBranchById(req.branchId);
    return {
      ...req.invitation,
      type: req.type,
      startTime: req.startTime,
      durationHours: req.durationHours,
      cancelled: [
        EventRequestStatus.CANCELLED,
        EventRequestStatus.REJECTED,
      ].includes(req.status),
      branchName: branch.name_ar,
      location: branch.location,
      latitude: branch.latitude,
      longitude: branch.longitude,
    };
  }

  async getEventTickets(eventRequestId: string, user: any): Promise<Ticket[]> {
    const eventRequest = await this.eventRepo.findOne({
      where: { id: eventRequestId },
    });
    if (!eventRequest) throw new NotFoundException('Event request not found');

    const isOwner = eventRequest.requesterId === user.id;
    const roles: string[] = user.roles || [];
    const isStaff = roles.includes('staff') || roles.includes('admin');
    if (!isOwner && !isStaff) throw new ForbiddenException('Not allowed');

    if (eventRequest.bookingId) {
      return this.ticketRepo.find({
        where: { bookingId: eventRequest.bookingId },
      });
    }

    const payment = await this.paymentRepo.findOne({
      where: {
        eventRequestId,
        status: PaymentStatus.COMPLETED,
      },
      order: { createdAt: 'DESC' },
    });

    const bookingId = payment?.bookingId ?? undefined;
    if (!bookingId) return [];

    return this.ticketRepo.find({
      where: { bookingId },
    });
  }

  /**
   * Single source for private event pricing, shared by the create-request path
   * and the pay-first payment intent. Add-on prices come from the catalog.
   */
  async priceEventRequest(
    dto: {
      type: string;
      packageId?: string | null;
      branchId: string;
      persons: number;
      durationHours: number;
      selectedTimeSlot: string;
      addOns?: Array<{ id?: string; quantity?: number }> | null;
      couponCode?: string | null;
    },
    userId?: string,
  ) {
    const config = await this.adminConfigService.getPrivateEventTermsConfig();
    const pkg = dto.packageId
      ? await this.packages.getBookable(dto.packageId, dto.branchId, dto.type)
      : null;
    const pricing = pkg ? packagePricing(pkg, config) : config;
    if (!Number.isInteger(dto.persons) || dto.persons < 1) {
      throw new BadRequestException('Invalid persons count');
    }
    if (dto.persons > pricing.maxPersons) {
      throw new BadRequestException(
        `Private event booking allows up to ${pricing.maxPersons} persons only`,
      );
    }
    if (
      dto.durationHours !== EventsService.FIXED_DURATION_HOURS ||
      !EventsService.TIME_SLOTS.includes(dto.selectedTimeSlot as any)
    ) {
      throw new BadRequestException('Invalid private event time slot');
    }

    const resolvedAddOns = await this.resolveSelectedAddOns(
      dto.branchId,
      dto.addOns,
    );
    const price = calculatePrivateEventPrice(
      dto.persons,
      resolvedAddOns.reduce(
        (sum, item) => sum + Number(item.price) * Number(item.quantity),
        0,
      ),
      pricing,
    );
    const { finalAmount: totalAmount } = await this.resolveCouponDiscount(
      dto.couponCode,
      price.grossAmount,
      dto.branchId,
      userId,
      { productType: 'event' },
    );
    return {
      ...price,
      packageSnapshot: pkg ? snapshotPackage(pkg) : null,
      resolvedAddOns,
      totalAmount,
      depositAmount: this.normalizeMoney(
        totalAmount * (config.depositPercentage / 100),
      ),
    };
  }

  private async getEventAddOnCatalog(branchId?: string) {
    return this.contentService.getBranchSpecialBookingAddOns(branchId);
  }

  private async resolveSelectedAddOns(
    branchId: string,
    selected?: Array<{
      id?: string;
      name?: string;
      price?: number;
      quantity?: number;
      category?: string;
      description?: string;
      imageUrl?: string;
      selectedColors?: string;
    }> | null,
  ): Promise<ResolvedEventAddon[]> {
    if (!selected?.length) return [];
    const catalog = await this.getEventAddOnCatalog(branchId);
    const catalogMap = new Map<string, (typeof catalog)[number]>(
      catalog.map((item) => [item.id, item] as const),
    );

    return selected.map((item) => {
      const id = String(item.id ?? '');
      const quantity = Math.max(1, Number(item.quantity ?? 1));
      const found = catalogMap.get(id);
      if (!found) {
        throw new BadRequestException(`Invalid event add-on: ${id}`);
      }
      return {
        ...item,
        id: found.id,
        name: found.name,
        category: found.category,
        description: found.description,
        imageUrl: found.imageUrl,
        price: Number(found.price),
        quantity,
        metadata: found.metadata ?? null,
      };
    });
  }

  private buildSlotWindow(dateInput: string, slot: string) {
    const normalizedDate = String(dateInput).split('T')[0].trim();
    const [year, month, day] = normalizedDate.split('-').map(Number);
    if (!year || !month || !day) {
      throw new BadRequestException('Invalid private event date');
    }

    const [start, end] = slot.split('-');
    const [startHour, startMinute] = start.split(':').map(Number);
    const [endHourRaw, endMinute] = end.split(':').map(Number);
    const endHour = endHourRaw === 0 ? 24 : endHourRaw;

    const startStr = `${year}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}T${startHour.toString().padStart(2, '0')}:${startMinute.toString().padStart(2, '0')}:00+03:00`;
    const endStr = `${year}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}T${endHour.toString().padStart(2, '0')}:${endMinute.toString().padStart(2, '0')}:00+03:00`;

    const startTime = new Date(startStr);
    const endTime = new Date(endStr);

    this.logger.debug(
      `buildSlotWindow: date=${normalizedDate}, slot=${slot}, startTime=${startTime.toISOString()}, endTime=${endTime.toISOString()}`,
    );

    return { startTime, endTime };
  }

  private async ensureNoConflict(
    branchId: string,
    startTime: Date,
    endTime: Date,
  ) {
    const isBooked = await this.hasSlotConflict(branchId, startTime, endTime);
    if (isBooked) {
      throw new BadRequestException('هذا الموعد محجوز بالفعل');
    }
  }

  private async createBookingArtifacts(
    queryRunner: any,
    req: EventRequest,
  ): Promise<Booking> {
    const booking = queryRunner.manager.create(Booking, {
      userId: req.requesterId,
      branchId: req.branchId,
      startTime: req.startTime,
      durationHours: req.durationHours,
      persons: req.persons,
      totalPrice: req.totalAmount || req.quotedPrice || 0,
      status: BookingStatus.CONFIRMED,
      addOns: req.addOns,
      specialRequests: req.notes,
      metadata: {
        eventRequestId: req.id,
        eventType: req.type,
        packageName: req.packageSnapshot?.name ?? null,
        selectedTimeSlot: req.selectedTimeSlot,
        paymentOption: req.paymentOption,
        amountPaid: Number(req.amountPaid ?? 0),
        remainingAmount: Number(req.remainingAmount ?? 0),
      },
    } as Partial<Booking>);

    const savedBooking = await queryRunner.manager.save(booking);
    const existingTickets = await queryRunner.manager.find(Ticket, {
      where: { bookingId: savedBooking.id },
    });
    if (existingTickets.length === 0) {
      const { validFrom, validUntil } = resolveEventTicketWindow(
        req.startTime,
        req.durationHours,
      );
      const qrToken = `${savedBooking.id}-private-group-${crypto.randomBytes(16).toString('hex')}`;
      const qrTokenHash = crypto
        .createHash('sha256')
        .update(qrToken)
        .digest('hex');
      const groupTicket = queryRunner.manager.create(Ticket, {
        bookingId: savedBooking.id,
        qrTokenHash,
        status: TicketStatus.VALID,
        personCount: req.persons,
        validFrom,
        validUntil,
      } as Partial<Ticket>);
      await queryRunner.manager.save(groupTicket);
    }
    return savedBooking;
  }

  private normalizeMoney(value: number) {
    return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
  }
}
