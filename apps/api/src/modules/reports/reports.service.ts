import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, Brackets, Repository } from 'typeorm';
import { Booking, BookingStatus } from '../../database/entities/booking.entity';
import { Ticket } from '../../database/entities/ticket.entity';
import { Payment, PaymentStatus } from '../../database/entities/payment.entity';
import { getZatcaConfig } from '../../config/zatca.config';
import {
  buildFinancialReport,
  KNOWN_METHODS,
  FinancialPaymentRow,
  FinancialRedemption,
  PAID_STATUSES,
} from './financial-report';

export type FinancialFilters = {
  from?: string;
  to?: string;
  branchId?: string;
  service?: string;
  method?: string;
  status?: string;
};

/** One row per payment with its order's service, branch, payer and e-invoice VAT. */
/** How payment `p` was paid: its method, or Apple Pay from Moyasar's source type. */
export const PAYMENT_CHANNEL_SQL = `CASE WHEN lower(p."gatewayResponse"->>'sourceType') = 'applepay'
        THEN 'apple_pay' ELSE p.method::text END`;

export const PAYMENTS_BASE_SQL = `
    SELECT p.id, p.status::text AS status, p.amount, p."refundedAmount",
      COALESCE(p."paidAt", p."createdAt") AS "paidAt",
      ${PAYMENT_CHANNEL_SQL} AS channel,
      CASE
        WHEN p."offerBookingId" IS NOT NULL THEN 'offer'
        WHEN p."subscriptionPurchaseId" IS NOT NULL THEN 'subscription'
        WHEN p."giftOrderId" IS NOT NULL THEN 'gift'
        WHEN p."tripRequestId" IS NOT NULL THEN 'trip'
        WHEN p."eventRequestId" IS NOT NULL THEN 'event'
        WHEN p."bookingId" IS NOT NULL THEN 'ticket'
        WHEN p."webhookData"->>'flowType' = 'wallet_recharge' THEN 'wallet'
        ELSE 'other' END AS service,
      COALESCE(ob."branchId", sp."branchId", g."branchId", tr."branchId",
        er."branchId", b."branchId") AS "branchId",
      COALESCE(ob."userId", sp."userId", g."senderUserId", tr."requesterId",
        er."requesterId", b."userId") AS "userId",
      ARRAY_REMOVE(ARRAY[p.id::text, p."bookingId"::text,
        p."offerBookingId"::text, p."subscriptionPurchaseId"::text,
        p."giftOrderId"::text, p."tripRequestId"::text,
        p."eventRequestId"::text], NULL) AS refs,
      inv.vat AS "invoiceVat", inv.total AS "invoiceTotal"
    FROM payments p
    LEFT JOIN bookings b ON b.id = p."bookingId"
    LEFT JOIN offer_bookings ob ON ob.id = p."offerBookingId"
    LEFT JOIN subscription_purchases sp ON sp.id = p."subscriptionPurchaseId"
    LEFT JOIN gift_orders g ON g.id = p."giftOrderId"
    LEFT JOIN school_trip_requests tr ON tr.id = p."tripRequestId"
    LEFT JOIN event_requests er ON er.id = p."eventRequestId"
    LEFT JOIN LATERAL (
      SELECT SUM(e."totalVat") AS vat, SUM(e."totalInclVat") AS total
      FROM einvoices e
      WHERE e."paymentId" = p.id AND e."documentType" = 'invoice'
        AND e.status NOT IN ('rejected', 'failed')
      HAVING COUNT(*) > 0
    ) inv ON true`;

// shortcut: the details list is capped; totals still cover every payment. Page it if exports need more.
const MAX_DETAIL_ROWS = 5000;

@Injectable()
export class ReportsService {
  constructor(
    @InjectRepository(Booking)
    private readonly bookingRepo: Repository<Booking>,
    @InjectRepository(Ticket) private readonly ticketRepo: Repository<Ticket>,
    @InjectRepository(Payment)
    private readonly paymentRepo: Repository<Payment>,
    private readonly config: ConfigService,
  ) {}

  /** Sales, discounts, VAT and net from the payments table, split by method, service and branch. */
  async financial(f: FinancialFilters) {
    const params: unknown[] = [];
    const where: string[] = [];
    const add = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    if (f.from) where.push(`x."paidAt" >= ${add(new Date(f.from))}`);
    if (f.to) where.push(`x."paidAt" <= ${add(new Date(f.to))}`);
    if (f.branchId) where.push(`x."branchId" = ${add(f.branchId)}`);
    if (f.service) where.push(`x.service = ${add(f.service)}`);
    if (f.method === 'other') {
      where.push(`NOT (x.channel = ANY(${add(KNOWN_METHODS)}))`);
    } else if (f.method) {
      where.push(`x.channel = ${add(f.method)}`);
    }
    where.push(
      `x.status = ANY(${add(f.status ? f.status.split(',') : PAID_STATUSES)})`,
    );

    const payments: FinancialPaymentRow[] = await this.paymentRepo.query(
      `SELECT * FROM (${PAYMENTS_BASE_SQL}) x
      WHERE ${where.join(' AND ')}`,
      params,
    );

    const refs = [...new Set(payments.flatMap((p) => p.refs))];
    const redemptions: FinancialRedemption[] = refs.length
      ? await this.paymentRepo.query(
          `SELECT r.reference, r."discountAmount", c."autoApply" AS auto
           FROM coupon_redemptions r JOIN coupons c ON c.id = r."couponId"
           WHERE r.reference = ANY($1)`,
          [refs],
        )
      : [];

    const branchIds = [
      ...new Set(payments.map((p) => p.branchId).filter(Boolean)),
    ];
    const branches: { id: string; name_ar: string; name_en: string }[] =
      branchIds.length
        ? await this.paymentRepo.query(
            `SELECT id, name_ar, name_en FROM branches WHERE id = ANY($1)`,
            [branchIds],
          )
        : [];
    const names = new Map(branches.map((b) => [b.id, b.name_ar || b.name_en]));
    for (const p of payments) p.branchName = names.get(p.branchId!) ?? null;

    const zatca = getZatcaConfig(this.config);
    const report = buildFinancialReport(payments, redemptions, {
      rate: zatca.defaultVatRate,
      inclusive: zatca.amountIncludesVat,
    });
    return {
      ...report,
      vatRate: zatca.defaultVatRate,
      rows: report.rows.slice(-MAX_DETAIL_ROWS).reverse(),
      rowsTruncated: report.rows.length > MAX_DETAIL_ROWS,
    };
  }

  async overview(input: { from?: string; to?: string; branchId?: string }) {
    const fromDate = input.from && input.to ? new Date(input.from) : undefined;
    const toDate = input.from && input.to ? new Date(input.to) : undefined;

    const whereBooking: any = {};
    if (input.branchId) whereBooking.branchId = input.branchId;
    if (fromDate && toDate) {
      whereBooking.createdAt = Between(fromDate, toDate);
    }

    const [bookingsTotal, bookingsConfirmed, bookingsCancelled] =
      await Promise.all([
        this.bookingRepo.count({ where: whereBooking }),
        this.bookingRepo.count({
          where: { ...whereBooking, status: BookingStatus.CONFIRMED },
        }),
        this.bookingRepo.count({
          where: { ...whereBooking, status: BookingStatus.CANCELLED },
        }),
      ]);

    const scansQuery = this.ticketRepo.createQueryBuilder('ticket');
    if (input.branchId) {
      scansQuery
        .innerJoin('ticket.booking', 'booking')
        .andWhere('booking.branchId = :branchId', { branchId: input.branchId });
    }
    if (fromDate && toDate) {
      scansQuery.andWhere('ticket.createdAt BETWEEN :fromDate AND :toDate', {
        fromDate,
        toDate,
      });
    }
    const scans = await scansQuery.getCount();

    const paymentsQuery = this.paymentRepo.createQueryBuilder('payment');
    if (input.branchId) {
      paymentsQuery
        .leftJoin('payment.booking', 'booking')
        .leftJoin('payment.offerBooking', 'offerBooking')
        .leftJoin('payment.subscriptionPurchase', 'subscriptionPurchase')
        .leftJoin('payment.giftOrder', 'giftOrder')
        .leftJoin('payment.tripRequest', 'tripRequest')
        .leftJoin('payment.eventRequest', 'eventRequest')
        .andWhere(
          new Brackets((qb) => {
            qb.where('booking.branchId = :branchId', {
              branchId: input.branchId,
            })
              .orWhere('offerBooking.branchId = :branchId', {
                branchId: input.branchId,
              })
              .orWhere('subscriptionPurchase.branchId = :branchId', {
                branchId: input.branchId,
              })
              .orWhere('giftOrder.branchId = :branchId', {
                branchId: input.branchId,
              })
              .orWhere('tripRequest.branchId = :branchId', {
                branchId: input.branchId,
              })
              .orWhere('eventRequest.branchId = :branchId', {
                branchId: input.branchId,
              });
          }),
        );
    }
    if (fromDate && toDate) {
      paymentsQuery.andWhere(
        'payment.createdAt BETWEEN :fromDate AND :toDate',
        {
          fromDate,
          toDate,
        },
      );
    }
    const payments = await paymentsQuery.getMany();
    const revenueByMethod = payments.reduce(
      (acc, p) => {
        if (p.status === PaymentStatus.COMPLETED) {
          const key = p.method || 'unknown';
          acc[key] = (acc[key] || 0) + Number(p.amount);
        }
        return acc;
      },
      {} as Record<string, number>,
    );

    return {
      bookings: {
        total: bookingsTotal,
        confirmed: bookingsConfirmed,
        cancelled: bookingsCancelled,
      },
      scans,
      revenueByMethod,
    };
  }
}
