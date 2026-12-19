import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EncryptionService } from '../../utils/encryption.util';
import { PAYMENT_CHANNEL_SQL, PAYMENTS_BASE_SQL } from './reports.service';
import { KNOWN_METHODS, PAID_STATUSES } from './financial-report';
import {
  countBy,
  CustomerRow,
  EventRow,
  paymentState,
  summarizeCustomers,
  summarizeEvents,
  summarizeTickets,
  TicketCount,
} from './operations-report';

export type OpsFilters = {
  from?: string;
  to?: string;
  branchId?: string;
  kind?: string;
  method?: string;
  status?: string;
};

// shortcut: detail lists are capped; summaries still cover every row. Page them if exports need more.
const MAX_ROWS = 5000;

/** Amount kept after refunds; a refunded payment without refundedAmount kept nothing. */
const collected = (a: string) =>
  `(${a}.amount - CASE WHEN ${a}.status::text = 'refunded' AND ${a}."refundedAmount" IS NULL
    THEN ${a}.amount ELSE COALESCE(${a}."refundedAmount", 0) END)`;

function sql() {
  const params: unknown[] = [];
  const add = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  /** Conditions for a date column inside the from/to period. */
  const period = (col: string, f: OpsFilters) => {
    const w: string[] = [];
    if (f.from) w.push(`${col} >= ${add(new Date(f.from))}`);
    if (f.to) w.push(`${col} <= ${add(new Date(f.to))}`);
    return w;
  };
  /** Conditions for a payment channel expression. */
  const channel = (expr: string, f: OpsFilters) => {
    if (!f.method) return [];
    return f.method === 'other'
      ? [`NOT (${expr} = ANY(${add(KNOWN_METHODS)}))`]
      : [`${expr} = ${add(f.method)}`];
  };
  /** Keeps orders with a payment `p` matching `link`, made with the chosen method. */
  const paidWith = (link: string, f: OpsFilters) =>
    f.method
      ? [
          `EXISTS (SELECT 1 FROM payments p WHERE (${link})
             AND p.status::text = ANY(${add(PAID_STATUSES)})
             AND ${all(channel(PAYMENT_CHANNEL_SQL, f))})`,
        ]
      : [];
  return { params, add, period, channel, paidWith };
}

/** Every hall and offer ticket; the filters' conditions go inside each half. */
function ticketsSql(q: ReturnType<typeof sql>, f: OpsFilters) {
  const hall = q.paidWith(
    `p."bookingId" = b.id OR p."eventRequestId" = er.id OR p."tripRequestId" = (b.metadata->>'tripRequestId')::uuid`,
    f,
  );
  const offer = q.paidWith('p."offerBookingId" = ob.id', f);
  const state = (status: string, until: string) => `CASE
      WHEN ${status} = 'cancelled' THEN 'cancelled'
      WHEN s."scannedAt" IS NOT NULL OR ${status} IN ('used', 'in_use') THEN 'used'
      WHEN ${status} = 'expired' OR ${until} < now() THEN 'expired'
      ELSE 'unused' END`;
  return `
    SELECT s.id, CASE WHEN er.id IS NOT NULL THEN 'event'
        WHEN b.metadata->>'tripRequestId' IS NOT NULL THEN 'trip'
        WHEN b."totalPrice" = 0 THEN 'free' ELSE 'ticket' END AS kind,
      NULL AS title, b."userId", b."branchId", s."personCount" AS persons,
      s."createdAt", s."scannedAt", s."staffId",
      ${state('s.status::text', `COALESCE((b.metadata->>'expiresAt')::timestamptz, s."validUntil"::timestamptz)`)} AS state
    FROM tickets s
    JOIN bookings b ON b.id = s."bookingId"
    LEFT JOIN event_requests er ON er."bookingId" = b.id
    WHERE ${all(hall)}
    UNION ALL
    SELECT s.id, CASE WHEN ob."totalPrice" = 0 THEN 'free' ELSE 'offer' END,
      ob."offerSnapshot"->>'title', ob."userId", s."branchId", 1,
      s."createdAt", s."scannedAt", s."staffId",
      ${state('s.status::text', `(s.metadata->>'validUntil')::timestamptz`)}
    FROM offer_tickets s
    JOIN offer_bookings ob ON ob.id = s."offerBookingId"
    WHERE ob."paymentStatus" = 'completed' AND ${all(offer)}`;
}
const all = (w: string[]) => (w.length ? w.join(' AND ') : 'true');
const cap = <T>(rows: T[]) => ({
  rows: rows.slice(0, MAX_ROWS),
  rowsTruncated: rows.length > MAX_ROWS,
});

@Injectable()
export class OperationsReportService {
  constructor(
    private readonly ds: DataSource,
    private readonly encryption: EncryptionService,
  ) {}

  private phone(v: string | null) {
    if (!v) return null;
    try {
      return this.encryption.decrypt(v) || v;
    } catch {
      return v; // legacy plain value
    }
  }

  /** Paying customers in the period: new vs returning, top spenders. */
  async customers(f: OpsFilters) {
    const q = sql();
    const scope = [
      `x.status = ANY(${q.add(PAID_STATUSES)})`,
      `x.service <> 'wallet'`, // top-ups are spent later on orders
      `x."userId" IS NOT NULL`,
    ];
    if (f.branchId) scope.push(`x."branchId" = ${q.add(f.branchId)}`);
    // Filters sit here, not in the scope, so "new" still looks at the first order ever.
    const inPeriod = all([
      ...q.period('b."paidAt"', f),
      ...q.channel('b.channel', f),
      ...(f.status ? [`b.status = ${q.add(f.status)}`] : []),
    ]);
    const rows: (CustomerRow & Record<string, unknown>)[] = await this.ds.query(
      `WITH b AS (
         SELECT x.*, ${collected('x')} AS kept, COALESCE(x.refs[2], x.refs[1]) AS "orderRef"
         FROM (${PAYMENTS_BASE_SQL}) x WHERE ${scope.join(' AND ')}
       )
       SELECT b."userId", u.name, u.phone, u.email,
         COUNT(DISTINCT b."orderRef") FILTER (WHERE ${inPeriod})::int AS orders,
         COALESCE(SUM(b.kept) FILTER (WHERE ${inPeriod}), 0) AS spent,
         MIN(b."paidAt") AS "firstPaidAt",
         MAX(b."paidAt") FILTER (WHERE ${inPeriod}) AS "lastPaidAt",
         COUNT(DISTINCT b."orderRef")::int AS "lifetimeOrders"
       FROM b JOIN users u ON u.id = b."userId"
       GROUP BY b."userId", u.id
       HAVING COUNT(*) FILTER (WHERE ${inPeriod}) > 0
       ORDER BY spent DESC`,
      q.params,
    );
    const summary = summarizeCustomers(rows, f.from);
    const start = f.from ? new Date(f.from).getTime() : -Infinity;
    const list = cap(rows).rows.map((r) => ({
      ...r,
      phone: this.phone(r.phone as string | null),
      spent: Number(r.spent),
      isNew: new Date(r.firstPaidAt).getTime() >= start,
    }));

    let registered: { total: number; joined: number } | null = null;
    if (!f.branchId) {
      const u = sql();
      [registered] = await this.ds.query(
        `SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE ${all(u.period('"createdAt"', f))})::int AS joined
         FROM users WHERE 'user' = ANY(roles)`,
        u.params,
      );
    }
    return {
      summary: {
        ...summary,
        registered: registered?.total ?? null,
        joined: registered?.joined ?? null,
      },
      rows: list,
      rowsTruncated: rows.length > MAX_ROWS,
    };
  }

  /** One customer's paid orders (in the branch, for a branch manager). */
  async customer(userId: string, branchId?: string) {
    const q = sql();
    const w = [
      `x."userId" = ${q.add(userId)}`,
      `x.status = ANY(${q.add(PAID_STATUSES)})`,
    ];
    if (branchId) w.push(`x."branchId" = ${q.add(branchId)}`);
    const rows: Record<string, unknown>[] = await this.ds.query(
      `SELECT x.id, x."paidAt", x.service, x.channel AS method, x.status, x.amount,
         ${collected('x')} AS kept, br.name_ar AS "branchName"
       FROM (${PAYMENTS_BASE_SQL}) x LEFT JOIN branches br ON br.id = x."branchId"
       WHERE ${w.join(' AND ')} ORDER BY x."paidAt" DESC`,
      q.params,
    );
    const [user]: {
      name: string;
      phone: string | null;
      email: string | null;
      createdAt: Date;
    }[] = await this.ds.query(
      `SELECT name, phone, email, "createdAt" FROM users WHERE id = $1`,
      [userId],
    );
    return {
      user: user ? { ...user, phone: this.phone(user.phone) } : null,
      rows: rows.map((r) => ({
        ...r,
        amount: Number(r.amount),
        kept: Number(r.kept),
      })),
    };
  }

  /** Subscriptions sold in the period, current active/scheduled counts and the renewal rate. */
  async subscriptions(f: OpsFilters) {
    const q = sql();
    const w = [
      ...(f.branchId ? [`sp."branchId" = ${q.add(f.branchId)}`] : []),
      ...q.period('sp."createdAt"', f),
      ...q.paidWith('p."subscriptionPurchaseId" = sp.id', f),
      ...(f.status ? [`sp.status::text = ${q.add(f.status)}`] : []),
    ];
    const rows: Record<string, unknown>[] = await this.ds.query(
      `SELECT sp.id, sp.status::text AS status, sp."createdAt", sp."startedAt", sp."endsAt",
         sp."totalHours", sp."remainingHours", COALESCE(pl.title, sp."planSnapshot"->>'title') AS plan,
         u.name AS customer, br.name_ar AS "branchName"
       FROM subscription_purchases sp
       LEFT JOIN subscription_plans pl ON pl.id = sp."subscriptionPlanId"
       LEFT JOIN users u ON u.id = sp."userId"
       LEFT JOIN branches br ON br.id = sp."branchId"
       WHERE sp."paymentStatus" = 'completed' AND ${all(w)}
       ORDER BY sp."createdAt" DESC`,
      q.params,
    );

    const n = sql();
    const nw = [
      ...(f.branchId ? [`s."branchId" = ${n.add(f.branchId)}`] : []),
      ...n.paidWith('p."subscriptionPurchaseId" = s.id', f),
    ];
    const now: { status: string; count: number }[] = await this.ds.query(
      `SELECT s.status::text AS status, COUNT(*)::int AS count FROM subscription_purchases s
       WHERE s."paymentStatus" = 'completed' AND ${all(nw)} GROUP BY 1`,
      n.params,
    );

    // Ended in the period (expired, used up, or past endsAt); renewed = the same customer bought another later.
    const r = sql();
    const rw = [
      ...(f.branchId ? [`s."branchId" = ${r.add(f.branchId)}`] : []),
      ...r.paidWith('p."subscriptionPurchaseId" = s.id', f),
    ];
    const [renewal]: { ended: number; renewed: number }[] = await this.ds.query(
      `SELECT COUNT(*)::int AS ended,
         COUNT(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM subscription_purchases n
           WHERE n."userId" = s."userId" AND n.id <> s.id
             AND n."paymentStatus" = 'completed' AND n."createdAt" > s."createdAt"))::int AS renewed
       FROM (
         SELECT s.*, CASE WHEN s.status = 'depleted' THEN s."updatedAt" ELSE s."endsAt" END AS "endedAt"
         FROM subscription_purchases s
         WHERE s."paymentStatus" = 'completed' AND ${all(rw)}
           AND (s.status IN ('expired', 'depleted') OR (s.status = 'active' AND s."endsAt" < now()))
       ) s
       WHERE ${all(r.period('s."endedAt"', f))}`,
      r.params,
    );

    const current = (st: string) =>
      now.find((x) => x.status === st)?.count ?? 0;
    const plans = new Map<
      string,
      { plan: string; sold: number; active: number; scheduled: number }
    >();
    for (const row of rows) {
      const name = (row.plan as string | null) ?? '-';
      const p = plans.get(name) ?? {
        plan: name,
        sold: 0,
        active: 0,
        scheduled: 0,
      };
      p.sold++;
      if (row.status === 'active') p.active++;
      if (row.status === 'scheduled') p.scheduled++;
      plans.set(name, p);
    }
    return {
      summary: {
        sold: rows.length,
        active: current('active'),
        scheduled: current('scheduled'),
        expired: current('expired'),
        depleted: current('depleted'),
        ended: renewal.ended,
        renewed: renewal.renewed,
        renewalRate: renewal.ended
          ? Math.round((renewal.renewed / renewal.ended) * 1000) / 10
          : 0,
      },
      byStatus: countBy(rows, (x) => String(x.status)).map((s) => ({
        status: s.key,
        count: s.count,
      })),
      byPlan: [...plans.values()].sort((a, b) => b.sold - a.sold),
      ...cap(rows),
    };
  }

  /** Private events and school trips by their own date: requests, attendance, payment state, revenue. */
  async events(f: OpsFilters) {
    const q = sql();
    // Some deposits (e.g. wallet) never reached the payments table, so the request's own amountPaid is the floor.
    const paid = q.add(PAID_STATUSES);
    const w = q.period('e."eventDate"', f);
    if (f.branchId) w.push(`e."branchId" = ${q.add(f.branchId)}`);
    if (f.kind) w.push(`e.kind = ${q.add(f.kind)}`);
    if (f.status) w.push(`e.status = ${q.add(f.status)}`);
    w.push(
      ...q.paidWith('p."eventRequestId" = e.id OR p."tripRequestId" = e.id', f),
    );
    const rows: (EventRow & Record<string, unknown>)[] = await this.ds.query(
      `SELECT e.*, br.name_ar AS "branchName" FROM (
         SELECT 'event' AS kind, er.id, er.type AS title, er."branchId", er."startTime" AS "eventDate",
           er.status::text AS status, er.persons AS persons,
           COALESCE(er."totalAmount", er."quotedPrice") AS total, u.name AS customer,
           att.issued, att.attended, GREATEST(pay.paid, COALESCE(er."amountPaid", 0)) AS paid
         FROM event_requests er
         LEFT JOIN users u ON u.id = er."requesterId"
         LEFT JOIN LATERAL (
           SELECT COALESCE(SUM(t."personCount"), 0)::int AS issued,
             COALESCE(SUM(t."personCount") FILTER (WHERE t.status = 'used'), 0)::int AS attended
           FROM tickets t WHERE t."bookingId" = er."bookingId") att ON true
         LEFT JOIN LATERAL (
           SELECT COALESCE(SUM(${collected('p')}), 0) AS paid FROM payments p
           WHERE p."eventRequestId" = er.id AND p.status::text = ANY(${paid})) pay ON true
         WHERE er.status <> 'draft'
         UNION ALL
         SELECT 'trip', tr.id, tr."schoolName", tr."branchId", tr."preferredDate"::timestamp,
           tr.status::text, tr."studentsCount" + COALESCE(tr."accompanyingAdults", 0),
           COALESCE(tr."totalAmount", tr."quotedPrice"), COALESCE(u.name, tr."contactPersonName"),
           att.issued, att.attended, GREATEST(pay.paid, COALESCE(tr."amountPaid", 0))
         FROM school_trip_requests tr
         LEFT JOIN users u ON u.id = tr."requesterId"
         LEFT JOIN LATERAL (
           SELECT COALESCE(SUM(t."personCount"), 0)::int AS issued,
             COALESCE(SUM(t."personCount") FILTER (WHERE t.status = 'used'), 0)::int AS attended
           FROM tickets t JOIN bookings b ON b.id = t."bookingId"
           WHERE b.metadata->>'tripRequestId' = tr.id::text) att ON true
         LEFT JOIN LATERAL (
           SELECT COALESCE(SUM(${collected('p')}), 0) AS paid FROM payments p
           WHERE p."tripRequestId" = tr.id AND p.status::text = ANY(${paid})) pay ON true
       ) e
       LEFT JOIN branches br ON br.id = e."branchId"
       WHERE ${all(w)}
       ORDER BY e."eventDate" DESC`,
      q.params,
    );
    const list = rows.map((r) => ({
      ...r,
      total: r.total == null ? null : Number(r.total),
      paid: Number(r.paid),
      paymentState: paymentState(r.total, r.paid),
    }));
    return {
      ...summarizeEvents(rows),
      byStatus: countBy(rows, (r) => `${r.kind}:${r.status}`).map((s) => {
        const [kind, status] = s.key.split(':');
        return { kind, status, count: s.count };
      }),
      ...cap(list),
    };
  }

  /** Tickets issued in the period, hall and offer alike: used, unused, expired, cancelled. */
  async tickets(f: OpsFilters) {
    const q = sql();
    const base = ticketsSql(q, f);
    const w = [
      ...q.period('t."createdAt"', f),
      ...(f.branchId ? [`t."branchId" = ${q.add(f.branchId)}`] : []),
      ...(f.kind ? [`t.kind = ${q.add(f.kind)}`] : []),
      ...(f.status ? [`t.state = ${q.add(f.status)}`] : []),
    ];
    const from = `FROM (${base}) t WHERE ${all(w)}`;
    const [counts, rows]: [TicketCount[], Record<string, unknown>[]] =
      await Promise.all([
        this.ds.query(
          `SELECT t.kind, t.state, COUNT(*)::int AS count ${from}
           GROUP BY 1, 2 ORDER BY 1, 2`,
          q.params,
        ),
        this.ds.query(
          `SELECT t.*, u.name AS customer, br.name_ar AS "branchName"
           FROM (SELECT t.* ${from} ORDER BY t."createdAt" DESC LIMIT ${MAX_ROWS + 1}) t
           LEFT JOIN users u ON u.id = t."userId"
           LEFT JOIN branches br ON br.id = t."branchId"
           ORDER BY t."createdAt" DESC`,
          q.params,
        ),
      ]);
    return { ...summarizeTickets(counts), ...cap(rows) };
  }

  /**
   * Customers by how often they came to each branch. A visit is one day with at
   * least one scan (ticket or subscription), so a family's four tickets are one
   * visit. The branch is the scanning employee's, else the ticket's own.
   */
  async visits(f: OpsFilters) {
    const q = sql();
    const subs = q.paidWith('p."subscriptionPurchaseId" = sp.id', f);
    const w = [
      ...q.period('v."at"', f),
      ...(f.branchId ? [`v."branchId" = ${q.add(f.branchId)}`] : []),
      ...(f.kind ? [`v.kind = ${q.add(f.kind)}`] : []),
    ];
    const rows: Record<string, unknown>[] = await this.ds.query(
      `SELECT v."userId", v."branchId", u.name, u.phone, br.name_ar AS "branchName",
         COUNT(DISTINCT (v."at"::timestamptz AT TIME ZONE 'Asia/Riyadh')::date)::int AS visits,
         COUNT(*)::int AS scans, MIN(v."at") AS "firstVisit", MAX(v."at") AS "lastVisit"
       FROM (
         SELECT t."userId", COALESCE(st."branchId", t."branchId") AS "branchId",
           t.kind, t."scannedAt" AS "at"
         FROM (${ticketsSql(q, f)}) t
         LEFT JOIN users st ON st.id = t."staffId"
         WHERE t."scannedAt" IS NOT NULL
         UNION ALL
         SELECT sp."userId", l."branchId", 'subscription', l."createdAt"
         FROM subscription_usage_logs l
         JOIN subscription_purchases sp ON sp.id = l."subscriptionPurchaseId"
         WHERE ${all(subs)}
       ) v
       JOIN users u ON u.id = v."userId"
       LEFT JOIN branches br ON br.id = v."branchId"
       WHERE ${all(w)}
       GROUP BY v."userId", v."branchId", u.id, br.id
       ORDER BY visits DESC, scans DESC, "lastVisit" DESC`,
      q.params,
    );
    const visits = rows.reduce((s, r) => s + Number(r.visits), 0);
    const customers = new Set(rows.map((r) => r.userId)).size;
    const list = cap(rows);
    return {
      summary: {
        customers,
        visits,
        avgVisits: customers ? Math.round((visits / customers) * 10) / 10 : 0,
        // Came to the same branch on more than one day.
        repeat: new Set(
          rows.filter((r) => Number(r.visits) > 1).map((r) => r.userId),
        ).size,
      },
      ...list,
      rows: list.rows.map((r) => ({
        ...r,
        id: `${String(r.userId)}:${String(r.branchId)}`,
        phone: this.phone(r.phone as string | null),
      })),
    };
  }

  /** Coupon usage by kind (regular, welcome, campaign, reward) and offer package sales. */
  async offers(f: OpsFilters) {
    const q = sql();
    const rw = [
      ...q.period('r."createdAt"', f),
      // A reference is the payment's or its order's id. Collect them in one pass:
      // an OR over the joined orders would rescan payments for every redemption.
      ...(f.method
        ? [
            `r.reference IN (
               SELECT unnest(ARRAY[p.id, p."offerBookingId", p."subscriptionPurchaseId",
                 p."eventRequestId", p."tripRequestId", p."giftOrderId", p."bookingId"])::text
               FROM payments p WHERE p.status::text = ANY(${q.add(PAID_STATUSES)})
                 AND ${all(q.channel(PAYMENT_CHANNEL_SQL, f))})`,
          ]
        : []),
    ];
    const branch = f.branchId ? q.add(f.branchId) : null;
    const kind = f.kind ? q.add(f.kind) : null;
    // A redemption's branch is its order's branch; the coupon's own branch is the fallback.
    const redemptions = `
      SELECT r.*, c.kind, COALESCE(ob."branchId", sp."branchId", er."branchId", tr."branchId",
        g."branchId", b."branchId", c."branchId") AS "branchId"
      FROM coupon_redemptions r
      JOIN coupons c ON c.id = r."couponId"
      LEFT JOIN offer_bookings ob ON ob.id::text = r.reference
      LEFT JOIN subscription_purchases sp ON sp.id::text = r.reference
      LEFT JOIN event_requests er ON er.id::text = r.reference
      LEFT JOIN school_trip_requests tr ON tr.id::text = r.reference
      LEFT JOIN gift_orders g ON g.id::text = r.reference
      LEFT JOIN bookings b ON b.id::text = r.reference
      WHERE ${all(rw)}`;
    const used = `SELECT * FROM (${redemptions}) r WHERE ${branch ? `r."branchId" = ${branch}` : 'true'}`;

    const byKind: Record<string, unknown>[] = await this.ds.query(
      `SELECT r.kind, COUNT(*)::int AS uses, COUNT(DISTINCT r."couponId")::int AS coupons,
         COUNT(DISTINCT r."userId")::int AS customers,
         COALESCE(SUM(r."discountAmount"), 0) AS discount, COALESCE(SUM(r."orderAmount"), 0) AS sales
       FROM (${used}) r ${kind ? `WHERE r.kind = ${kind}` : ''}
       GROUP BY r.kind ORDER BY uses DESC`,
      q.params,
    );

    // Every non-reward coupon used in the period, or live during it, so unused welcome offers and campaigns show too.
    const live: string[] = [];
    if (f.to)
      live.push(
        `(c."startsAt" IS NULL OR c."startsAt" <= ${q.add(new Date(f.to))})`,
      );
    if (f.from)
      live.push(
        `(c."endsAt" IS NULL OR c."endsAt" >= ${q.add(new Date(f.from))})`,
      );
    if (branch)
      live.push(
        `((c."branchId" IS NULL AND c."branchIds" IS NULL) OR c."branchId" = ${branch} OR ${branch} = ANY(c."branchIds"))`,
      );
    const coupons: Record<string, unknown>[] = await this.ds.query(
      `SELECT c.id, c.code, c.kind, c."autoApply", c."campaignRule", c."isActive", c."startsAt", c."endsAt",
         c."sentAt", c."discountType", c."discountValue",
         COUNT(r.id)::int AS uses, COUNT(DISTINCT r."userId")::int AS customers,
         COALESCE(SUM(r."discountAmount"), 0) AS discount, COALESCE(SUM(r."orderAmount"), 0) AS sales
       FROM coupons c LEFT JOIN (${used}) r ON r."couponId" = c.id
       WHERE c.kind <> 'reward' ${kind ? `AND c.kind = ${kind}` : ''}
       GROUP BY c.id
       HAVING COUNT(r.id) > 0 OR (c."isActive" AND ${all(live)})
       ORDER BY uses DESC, c."createdAt" DESC`,
      q.params,
    );

    const o = sql();
    const ow = [
      `ob."paymentStatus" = 'completed'`,
      `ob.metadata->>'ticketBatchId' IS NULL`, // free batch tickets are not sales
      ...o.paidWith('p."offerBookingId" = ob.id', f),
      ...o.period('ob."createdAt"', f),
    ];
    if (f.branchId) ow.push(`ob."branchId" = ${o.add(f.branchId)}`);
    const products: Record<string, unknown>[] = await this.ds.query(
      `SELECT ob."offerProductId" AS id, COALESCE(op.title, MIN(ob."offerSnapshot"->>'title')) AS title,
         COUNT(*)::int AS bookings, COALESCE(SUM(ob.quantity), 0)::int AS quantity,
         COALESCE(SUM(ob."totalPrice"), 0) AS sales
       FROM offer_bookings ob LEFT JOIN offer_products op ON op.id = ob."offerProductId"
       WHERE ${ow.join(' AND ')}
       GROUP BY ob."offerProductId", op.title ORDER BY sales DESC`,
      o.params,
    );
    const money = (rows: Record<string, unknown>[]) =>
      rows.map((r) => ({
        ...r,
        discount: Number(r.discount ?? 0),
        sales: Number(r.sales ?? 0),
      }));
    return {
      byKind: money(byKind),
      coupons: money(coupons),
      products: money(products),
    };
  }

  /** Paid gift orders and reward grants: how many, how many used, and their value. */
  async gifts(f: OpsFilters) {
    const q = sql();
    const gw = [
      `g."paymentStatus" IN ('paid', 'refunded')`,
      ...q.period('g."createdAt"', f),
      ...q.paidWith('p."giftOrderId" = g.id', f),
      // Same status the report shows: a refunded order counts as refunded.
      ...(f.status
        ? [
            `CASE WHEN g."paymentStatus" = 'refunded' THEN 'refunded'
               ELSE g."giftStatus"::text END = ${q.add(f.status)}`,
          ]
        : []),
    ];
    if (f.branchId) gw.push(`g."branchId" = ${q.add(f.branchId)}`);
    const orders: Record<string, unknown>[] = await this.ds.query(
      `SELECT g.id, g."giftType" AS type, g."sourceProductSnapshot"->>'title' AS title,
         g."giftStatus"::text AS status, g."paymentStatus"::text AS "paymentStatus", g.total,
         g."createdAt", g."claimedAt", u.name AS sender, br.name_ar AS "branchName"
       FROM gift_orders g
       LEFT JOIN users u ON u.id = g."senderUserId"
       LEFT JOIN branches br ON br.id = g."branchId"
       WHERE ${gw.join(' AND ')} ORDER BY g."createdAt" DESC`,
      q.params,
    );

    const r = sql();
    const rw = [
      ...r.period('x."createdAt"', f),
      ...r.paidWith('p.id = x."paymentId"', f),
      // Rewards have no order status, so a status filter shows gift orders only.
      ...(f.status ? ['false'] : []),
    ];
    if (f.branchId) rw.push(`x."branchId" = ${r.add(f.branchId)}`);
    const grants: Record<string, unknown>[] = await this.ds.query(
      `SELECT x.*, br.name_ar AS "branchName" FROM (
         SELECT gr.id, gr."walletAmount", gr."paymentId", gr.choice, gr."createdAt", gr."expiresAt", rr.name AS title, rr."rewardType",
           u.name AS customer, gr."recipientName",
           COALESCE(b."branchId", (SELECT p."branchId" FROM (${PAYMENTS_BASE_SQL}) p WHERE p.id = gr."paymentId")) AS "branchId",
           (gr."walletAmount" IS NOT NULL OR COALESCE(c."usageCount", 0) > 0 OR EXISTS (
             SELECT 1 FROM tickets t WHERE t."bookingId" = gr."bookingId" AND t.status = 'used')) AS used,
           COALESCE(gr."walletAmount", (SELECT SUM(rd."discountAmount") FROM coupon_redemptions rd
             WHERE rd."couponId" = gr."couponId"), 0) AS value
         FROM reward_grants gr
         JOIN reward_rules rr ON rr.id = gr."ruleId"
         LEFT JOIN users u ON u.id = gr."userId"
         LEFT JOIN coupons c ON c.id = gr."couponId"
         LEFT JOIN bookings b ON b.id = gr."bookingId"
       ) x LEFT JOIN branches br ON br.id = x."branchId"
       WHERE ${all(rw)} ORDER BY x."createdAt" DESC`,
      r.params,
    );

    const now = Date.now();
    const source = (
      key: string,
      list: Record<string, unknown>[],
      isUsed: (x: Record<string, unknown>) => boolean,
      isExpired: (x: Record<string, unknown>) => boolean,
      value: (x: Record<string, unknown>) => number,
    ) => ({
      source: key,
      count: list.length,
      used: list.filter(isUsed).length,
      expired: list.filter((x) => !isUsed(x) && isExpired(x)).length,
      value: Math.round(list.reduce((s, x) => s + value(x), 0) * 100) / 100,
    });
    const expiredGrant = (x: Record<string, unknown>) =>
      new Date(x.expiresAt as string).getTime() < now;
    return {
      bySource: [
        source(
          'gift_order',
          orders,
          (x) => x.status === 'claimed',
          (x) => x.status === 'expired',
          (x) => Number(x.total),
        ),
        source(
          'reward_keep',
          grants.filter((x) => x.choice === 'keep'),
          (x) => !!x.used,
          expiredGrant,
          (x) => Number(x.value),
        ),
        source(
          'reward_gift',
          grants.filter((x) => x.choice === 'gift'),
          (x) => !!x.used,
          expiredGrant,
          (x) => Number(x.value),
        ),
      ],
      byStatus: countBy(orders, (x) =>
        String(x.paymentStatus === 'refunded' ? 'refunded' : x.status),
      ).map((s) => ({
        status: s.key,
        count: s.count,
      })),
      orders: cap(orders.map((x) => ({ ...x, total: Number(x.total) }))),
      grants: cap(
        grants.map((x) => ({
          ...x,
          value: Number(x.value),
          expired: !x.used && expiredGrant(x),
        })),
      ),
    };
  }
}
