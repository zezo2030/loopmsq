import {
  countBy,
  paymentState,
  summarizeCustomers,
  summarizeEvents,
  summarizeTickets,
} from './operations-report';

describe('operations report', () => {
  it('splits new and returning customers by their first paid order', () => {
    const s = summarizeCustomers(
      [
        { userId: 'a', orders: 2, spent: '150.50', firstPaidAt: '2026-12-03' },
        { userId: 'b', orders: '1', spent: 49.5, firstPaidAt: '2026-01-10' },
      ],
      '2026-12-01T00:00:00Z',
    );
    expect(s).toEqual({
      customers: 2,
      new: 1,
      returning: 1,
      orders: 3,
      spent: 200,
      avgSpent: 100,
    });
    expect(summarizeCustomers([], undefined).avgSpent).toBe(0);
  });

  it('classifies payment state', () => {
    expect(paymentState(1000, 0)).toBe('unpaid');
    expect(paymentState(1000, 300)).toBe('partial');
    expect(paymentState(1000, '1000.00')).toBe('paid');
    expect(paymentState(null, 50)).toBe('paid');
  });

  it('sums events and trips, leaving cancelled ones out of the outstanding amount', () => {
    const { byKind, total } = summarizeEvents([
      {
        kind: 'event',
        status: 'deposit_paid',
        persons: 20,
        total: 1000,
        paid: 300,
        issued: 20,
        attended: 18,
      },
      {
        kind: 'event',
        status: 'cancelled',
        persons: 10,
        total: 500,
        paid: 0,
        issued: 0,
        attended: 0,
      },
      {
        kind: 'trip',
        status: 'completed',
        persons: '40',
        total: '2000',
        paid: '2000',
        issued: 40,
        attended: 35,
      },
    ]);
    expect(byKind.map((k) => k.kind)).toEqual(['event', 'trip']);
    expect(byKind[0]).toMatchObject({
      requests: 2,
      cancelled: 1,
      partial: 1,
      unpaid: 1,
      revenue: 300,
      outstanding: 700,
    });
    expect(total).toMatchObject({
      requests: 3,
      persons: 70,
      issued: 60,
      attended: 53,
      paid: 1,
      revenue: 2300,
      outstanding: 700,
    });
  });

  it('counts by key', () => {
    expect(countBy(['a', 'b', 'a'], (x) => x)).toEqual([
      { key: 'a', count: 2 },
      { key: 'b', count: 1 },
    ]);
  });
});

describe('summarizeTickets', () => {
  it('splits by type and state, with the share used', () => {
    const { byKind, total } = summarizeTickets([
      { kind: 'ticket', state: 'used', count: 3 },
      { kind: 'ticket', state: 'unused', count: '1' },
      { kind: 'offer', state: 'expired', count: 2 },
    ]);
    expect(byKind.map((k) => [k.kind, k.issued, k.usedRate])).toEqual([
      ['ticket', 4, 75],
      ['offer', 2, 0],
    ]);
    expect(total).toMatchObject({ issued: 6, used: 3, unused: 1, expired: 2 });
    expect(summarizeTickets([]).total.usedRate).toBe(0);
  });
});
