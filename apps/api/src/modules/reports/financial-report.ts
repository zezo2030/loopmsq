/**
 * Pure aggregation for the financial report, kept apart from SQL so the
 * money arithmetic is unit-testable.
 */

export const PAID_STATUSES = ['completed', 'partially_refunded', 'refunded'];

export type FinancialPaymentRow = {
  id: string;
  paidAt: Date | string;
  status: string;
  channel: string; // payment method, or 'apple_pay' from Moyasar's source type
  service: string;
  branchId: string | null;
  branchName: string | null;
  amount: number | string;
  refundedAmount: number | string | null;
  invoiceVat: number | string | null;
  invoiceTotal: number | string | null;
  refs: string[]; // payment id + order ids, matched against coupon_redemptions.reference
};

export type FinancialRedemption = {
  reference: string;
  discountAmount: number | string;
  auto: boolean;
};

export type VatSettings = { rate: number; inclusive: boolean };

type Totals = {
  count: number;
  gross: number;
  couponDiscount: number;
  autoDiscount: number;
  discounts: number;
  paid: number;
  refunded: number;
  vat: number;
  net: number;
};

export const KNOWN_METHODS = [
  'apple_pay',
  'mada',
  'credit_card',
  'debit_card',
  'samsung_pay',
  'wallet',
  'cash',
  'bank_transfer',
];

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => Number(v) || 0;

const zero = (): Totals => ({
  count: 0,
  gross: 0,
  couponDiscount: 0,
  autoDiscount: 0,
  discounts: 0,
  paid: 0,
  refunded: 0,
  vat: 0,
  net: 0,
});

const roundTotals = (t: Totals): Totals =>
  Object.fromEntries(
    Object.entries(t).map(([k, v]) => [k, k === 'count' ? v : round2(v)]),
  ) as Totals;

export function buildFinancialReport(
  payments: FinancialPaymentRow[],
  redemptions: FinancialRedemption[],
  vat: VatSettings,
) {
  // An order paid in parts (deposit + remainder) shares one redemption:
  // count its discount once, on the earliest payment.
  const sorted = [...payments].sort(
    (a, b) => new Date(a.paidAt).getTime() - new Date(b.paidAt).getTime(),
  );
  const ownerOfRef = new Map<string, string>();
  for (const p of sorted)
    for (const ref of p.refs)
      if (!ownerOfRef.has(ref)) ownerOfRef.set(ref, p.id);
  const discountByPayment = new Map<string, { coupon: number; auto: number }>();
  for (const r of redemptions) {
    const owner = ownerOfRef.get(r.reference);
    if (!owner) continue;
    const d = discountByPayment.get(owner) || { coupon: 0, auto: 0 };
    if (r.auto) d.auto += num(r.discountAmount);
    else d.coupon += num(r.discountAmount);
    discountByPayment.set(owner, d);
  }

  const summary = zero();
  const byMethod = new Map<string, Totals>();
  const byService = new Map<string, Totals>();
  const byBranch = new Map<string, Totals & { branchName: string | null }>();

  const rows = sorted.map((p) => {
    const received = PAID_STATUSES.includes(p.status);
    const amount = num(p.amount);
    const refunded = received
      ? p.status === 'refunded' && p.refundedAmount == null
        ? amount
        : Math.min(num(p.refundedAmount), amount)
      : 0;
    const paid = received ? amount : 0;
    const collected = paid - refunded;
    const d = received
      ? discountByPayment.get(p.id) || { coupon: 0, auto: 0 }
      : { coupon: 0, auto: 0 };
    const invoiceTotal = num(p.invoiceTotal);
    const rowVat = !received
      ? 0
      : p.invoiceVat != null && invoiceTotal > 0
        ? (num(p.invoiceVat) * collected) / invoiceTotal
        : vat.inclusive
          ? (collected * vat.rate) / (100 + vat.rate)
          : (collected * vat.rate) / 100;
    const line: Totals = {
      count: 1,
      gross: paid + d.coupon + d.auto,
      couponDiscount: d.coupon,
      autoDiscount: d.auto,
      discounts: d.coupon + d.auto,
      paid,
      refunded,
      vat: rowVat,
      net: vat.inclusive ? collected - rowVat : collected,
    };

    const channel = KNOWN_METHODS.includes(p.channel) ? p.channel : 'other';
    const branchKey = p.branchId || 'none';
    if (!byMethod.has(channel)) byMethod.set(channel, zero());
    if (!byService.has(p.service)) byService.set(p.service, zero());
    if (!byBranch.has(branchKey))
      byBranch.set(branchKey, { ...zero(), branchName: p.branchName });
    for (const t of [
      summary,
      byMethod.get(channel)!,
      byService.get(p.service)!,
      byBranch.get(branchKey)!,
    ]) {
      for (const k of Object.keys(line) as (keyof Totals)[]) t[k] += line[k];
    }

    return {
      id: p.id,
      paidAt: p.paidAt,
      status: p.status,
      method: channel,
      service: p.service,
      branchId: p.branchId,
      branchName: p.branchName,
      ...roundTotals(line),
      invoiced: p.invoiceVat != null,
    };
  });

  const byAmount = (a: Totals, b: Totals) => b.paid - a.paid;
  return {
    summary: roundTotals(summary),
    byMethod: [...byMethod.entries()]
      .map(([method, t]) => ({ method, ...roundTotals(t) }))
      .sort(byAmount),
    byService: [...byService.entries()]
      .map(([service, t]) => ({ service, ...roundTotals(t) }))
      .sort(byAmount),
    byBranch: [...byBranch.entries()]
      .map(([branchId, t]) => ({
        branchId: branchId === 'none' ? null : branchId,
        ...roundTotals(t),
        branchName: t.branchName,
      }))
      .sort(byAmount),
    rows,
  };
}
