// Pure aggregation for the operations report tabs; the SQL lives in operations-report.service.ts.

const num = (v: unknown) => Number(v ?? 0) || 0;
const round = (n: number) => Math.round(n * 100) / 100;

export type CustomerRow = {
  userId: string;
  orders: number | string;
  spent: number | string;
  firstPaidAt: string | Date;
};

/** A customer is new when their first paid order (in scope) falls inside the period. */
export function summarizeCustomers(rows: CustomerRow[], from?: string) {
  const start = from ? new Date(from).getTime() : -Infinity;
  let fresh = 0;
  let spent = 0;
  let orders = 0;
  for (const r of rows) {
    if (new Date(r.firstPaidAt).getTime() >= start) fresh++;
    spent += num(r.spent);
    orders += num(r.orders);
  }
  return {
    customers: rows.length,
    new: fresh,
    returning: rows.length - fresh,
    orders,
    spent: round(spent),
    avgSpent: rows.length ? round(spent / rows.length) : 0,
  };
}

export type PaymentState = 'paid' | 'partial' | 'unpaid';

export function paymentState(total: unknown, paid: unknown): PaymentState {
  const t = num(total);
  const p = num(paid);
  if (p <= 0) return 'unpaid';
  return t > 0 && p < t - 0.01 ? 'partial' : 'paid';
}

export type EventRow = {
  kind: 'event' | 'trip';
  status: string;
  persons: number | string | null;
  total: number | string | null;
  paid: number | string | null;
  issued: number | string | null;
  attended: number | string | null;
};

const CLOSED = ['cancelled', 'rejected'];

export function summarizeEvents(rows: EventRow[]) {
  const by = new Map<string, ReturnType<typeof emptyEvents>>();
  const total = emptyEvents('total');
  for (const r of rows) {
    if (!by.has(r.kind)) by.set(r.kind, emptyEvents(r.kind));
    const state = paymentState(r.total, r.paid);
    for (const t of [by.get(r.kind)!, total]) {
      t.requests++;
      if (CLOSED.includes(r.status)) t.cancelled++;
      t.persons += num(r.persons);
      t.issued += num(r.issued);
      t.attended += num(r.attended);
      t[state]++;
      t.revenue = round(t.revenue + num(r.paid));
      if (!CLOSED.includes(r.status))
        t.outstanding = round(
          t.outstanding + Math.max(0, num(r.total) - num(r.paid)),
        );
    }
  }
  return { byKind: [...by.values()], total };
}

function emptyEvents(kind: string) {
  return {
    kind,
    requests: 0,
    cancelled: 0,
    persons: 0,
    issued: 0,
    attended: 0,
    paid: 0,
    partial: 0,
    unpaid: 0,
    revenue: 0,
    outstanding: 0,
  };
}

export type TicketState = 'used' | 'unused' | 'expired' | 'cancelled';
export type TicketCount = {
  kind: string;
  state: TicketState;
  count: number | string;
};

/** Tickets per type and state, with a total row last. */
export function summarizeTickets(rows: TicketCount[]) {
  const empty = (kind: string) => ({
    kind,
    issued: 0,
    used: 0,
    unused: 0,
    expired: 0,
    cancelled: 0,
    usedRate: 0,
  });
  const by = new Map<string, ReturnType<typeof empty>>();
  const total = empty('total');
  for (const r of rows) {
    if (!by.has(r.kind)) by.set(r.kind, empty(r.kind));
    for (const t of [by.get(r.kind)!, total]) {
      t.issued += num(r.count);
      t[r.state] += num(r.count);
    }
  }
  for (const t of [...by.values(), total]) {
    t.usedRate = t.issued ? Math.round((t.used / t.issued) * 1000) / 10 : 0;
  }
  return { byKind: [...by.values()], total };
}

/** Counts rows per key, in first-seen order. */
export function countBy<T>(rows: T[], key: (r: T) => string) {
  const m = new Map<string, number>();
  for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
  return [...m].map(([k, count]) => ({ key: k, count }));
}
