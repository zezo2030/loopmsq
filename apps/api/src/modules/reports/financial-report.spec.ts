import { buildFinancialReport, FinancialPaymentRow } from './financial-report';

const row = (over: Partial<FinancialPaymentRow>): FinancialPaymentRow => ({
  id: 'p1',
  paidAt: '2026-12-01T10:00:00Z',
  status: 'completed',
  channel: 'credit_card',
  service: 'ticket',
  branchId: 'b1',
  branchName: 'فرع الرياض',
  amount: '115.00',
  refundedAmount: null,
  invoiceVat: null,
  invoiceTotal: null,
  refs: ['p1', 'booking-1'],
  ...over,
});

describe('buildFinancialReport', () => {
  const vat = { rate: 15, inclusive: true };

  it('totals paid, discounts, VAT and net, with Apple Pay and unknown methods apart', () => {
    const r = buildFinancialReport(
      [
        row({}),
        row({
          id: 'p2',
          channel: 'apple_pay',
          service: 'offer',
          branchId: 'b2',
          branchName: 'فرع جدة',
          amount: '230.00',
          refs: ['p2', 'ob-1'],
          invoiceVat: '30.00',
          invoiceTotal: '230.00',
        }),
        row({ id: 'p3', channel: 'weird', amount: '57.50', refs: ['p3'] }),
        row({ id: 'p4', status: 'failed', amount: '999', refs: ['p4'] }),
      ],
      [
        { reference: 'booking-1', discountAmount: '20', auto: false },
        { reference: 'ob-1', discountAmount: '10', auto: true },
      ],
      vat,
    );

    expect(r.summary).toEqual({
      count: 4,
      gross: 432.5,
      couponDiscount: 20,
      autoDiscount: 10,
      discounts: 30,
      paid: 402.5,
      refunded: 0,
      vat: 52.5,
      net: 350,
    });
    expect(r.byMethod.map((m) => [m.method, m.paid])).toEqual([
      ['apple_pay', 230],
      ['credit_card', 115],
      ['other', 57.5],
    ]);
    expect(r.byBranch.map((b) => [b.branchName, b.paid])).toEqual([
      ['فرع جدة', 230],
      ['فرع الرياض', 172.5],
    ]);
    const branchSum = r.byBranch.reduce((s, b) => s + b.net, 0);
    expect(branchSum).toBe(r.summary.net);
  });

  it('counts an order discount once across deposit and remainder, and nets refunds', () => {
    const r = buildFinancialReport(
      [
        row({ id: 'dep', service: 'event', refs: ['dep', 'ev-1'] }),
        row({
          id: 'rest',
          service: 'event',
          paidAt: '2026-12-05T10:00:00Z',
          status: 'partially_refunded',
          refundedAmount: '23',
          refs: ['rest', 'ev-1'],
        }),
        row({ id: 'full', status: 'refunded', refs: ['full'] }),
      ],
      [{ reference: 'ev-1', discountAmount: '50', auto: false }],
      vat,
    );

    expect(r.rows.find((x) => x.id === 'dep')!.couponDiscount).toBe(50);
    expect(r.rows.find((x) => x.id === 'rest')!.couponDiscount).toBe(0);
    expect(r.summary.paid).toBe(345);
    expect(r.summary.refunded).toBe(138);
    expect(r.summary.vat).toBe(27);
    expect(r.summary.net).toBe(180);
  });
});
