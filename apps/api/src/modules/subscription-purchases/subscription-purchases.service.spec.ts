import { ConflictException } from '@nestjs/common';
import { SubscriptionPurchasesService } from './subscription-purchases.service';
import {
  SubscriptionPurchasePaymentStatus as Pay,
  SubscriptionPurchaseStatus as St,
} from '../../database/entities/subscription-purchase.entity';

type Row = Record<string, any>;

/** Tiny in-memory repository: equality `where` (object or OR-array), save, update. */
function fakeRepo(rows: Row[]) {
  const match = (r: Row, w: Row) =>
    Object.entries(w).every(([k, v]) => r[k] === v);
  const matchAny = (r: Row, w: Row | Row[]) =>
    Array.isArray(w) ? w.some((x) => match(r, x)) : match(r, w);
  return {
    rows,
    find: jest.fn(async ({ where, order }: any = {}) => {
      const out = rows.filter((r) => !where || matchAny(r, where));
      if (order?.createdAt === 'ASC') {
        out.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      }
      return out;
    }),
    findOne: jest.fn(
      async ({ where }: any) => rows.find((r) => matchAny(r, where)) ?? null,
    ),
    save: jest.fn(async (e: Row) => {
      if (!e.id) e.id = `p${rows.length + 1}`;
      if (!rows.includes(e)) {
        const i = rows.findIndex((r) => r.id === e.id);
        if (i >= 0) rows[i] = e;
        else rows.push(e);
      }
      return e;
    }),
    update: jest.fn(async (where: Row, patch: Row) => {
      const hit = rows.filter((r) => match(r, where));
      hit.forEach((r) => Object.assign(r, patch));
      return { affected: hit.length };
    }),
  };
}

const day = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * day);

function purchase(over: Row): Row {
  return {
    userId: 'u1',
    branchId: 'b1',
    subscriptionPlanId: 'plan',
    holderName: 'Sara',
    paymentStatus: Pay.COMPLETED,
    status: St.ACTIVE,
    planSnapshot: { durationMonths: 1 },
    metadata: {},
    totalHours: 10,
    remainingHours: 10,
    dailyHoursLimit: null,
    createdAt: ago(10),
    startedAt: ago(10),
    endsAt: new Date(Date.now() + 20 * day),
    ...over,
  };
}

function setup(rows: Row[], plan: Row = { allowStacking: true }) {
  const purchaseRepo = fakeRepo(rows);
  const planRepo = {
    findOne: jest.fn(async () => ({
      id: 'plan',
      branchId: 'b1',
      title: 'Plan 99',
      price: 99,
      durationMonths: 1,
      usageMode: 'flexible_total_hours',
      totalHours: 10,
      dailyHoursLimit: null,
      isActive: true,
      ...plan,
    })),
  };
  const usageLogRepo = {
    createQueryBuilder: () => {
      const qb: any = {
        select: () => qb,
        where: () => qb,
        andWhere: () => qb,
        getRawOne: async () => ({ sum: 0 }),
      };
      return qb;
    },
    create: (o: Row) => o,
  };
  const manager = {
    save: jest.fn(async (_cls: unknown, e: Row) =>
      e.subscriptionPurchaseId && 'deductedHours' in e
        ? { ...e, id: 'log1', createdAt: new Date() }
        : purchaseRepo.save(e),
    ),
    create: (_cls: unknown, o: Row) => o,
  };
  const dataSource = {
    createQueryRunner: () => ({
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(),
      release: jest.fn(),
      manager,
    }),
  };
  const service = new SubscriptionPurchasesService(
    purchaseRepo as any,
    usageLogRepo as any,
    planRepo as any,
    { findOne: jest.fn(), save: jest.fn(), update: jest.fn() } as any,
    { findOne: jest.fn(async () => ({ id: 'staff', branchId: 'b1' })) } as any,
    {
      generateSubscriptionToken: (id: string) => `SP:tok-${id}`,
      hashToken: (t: string) => `h(${t})`,
    } as any,
    { enqueue: jest.fn() } as any,
    {} as any,
    dataSource as any,
    { preview: jest.fn(), tryRedeem: jest.fn() } as any,
    { decrypt: (v: string) => v } as any,
  );
  return { service, rows };
}

describe('SubscriptionPurchasesService — scheduled (stacked) subscriptions', () => {
  it('paying while the holder has an active one makes the new one scheduled, with its own QR and no dates', async () => {
    const { service, rows } = setup([
      purchase({ id: 'old' }),
      purchase({
        id: 'new',
        status: St.PENDING_PAYMENT,
        paymentStatus: Pay.PENDING,
        createdAt: new Date(),
      }),
    ]);

    await service.confirmPayment('new');

    const fresh = rows.find((r) => r.id === 'new')!;
    expect(fresh.status).toBe(St.SCHEDULED);
    expect(fresh.startedAt).toBeNull();
    expect(fresh.endsAt).toBeNull();
    expect(fresh.metadata.qrData).toBe('SP:tok-new');
    expect(fresh.qrTokenHash).toBe('h(SP:tok-new)');
    expect(rows.find((r) => r.id === 'old')!.status).toBe(St.ACTIVE);
  });

  it('paying with no active one (or for another child) activates right away', async () => {
    const { service, rows } = setup([
      purchase({ id: 'sibling', holderName: 'Omar' }),
      purchase({
        id: 'new',
        status: St.PENDING_PAYMENT,
        paymentStatus: Pay.PENDING,
      }),
    ]);

    await service.confirmPayment('new');

    const fresh = rows.find((r) => r.id === 'new')!;
    expect(fresh.status).toBe(St.ACTIVE);
    expect(fresh.startedAt).toBeInstanceOf(Date);
    expect(fresh.endsAt).toBeInstanceOf(Date);
  });

  it('refuses to start checkout when the plan does not allow stacking', async () => {
    const { service } = setup([purchase({ id: 'old' })], {
      allowStacking: false,
    });

    await expect(
      service.createPurchase('u1', {
        subscriptionPlanId: 'plan',
        acceptedTerms: true,
        holderName: ' sara ',
        holderImageUrl: 'https://x/img.png',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('when the active one has expired, the oldest scheduled one starts with fresh dates', async () => {
    const { service, rows } = setup([
      purchase({ id: 'old', endsAt: ago(1) }),
      purchase({
        id: 'second',
        status: St.SCHEDULED,
        startedAt: null,
        endsAt: null,
        createdAt: ago(5),
      }),
      purchase({
        id: 'third',
        status: St.SCHEDULED,
        startedAt: null,
        endsAt: null,
        createdAt: ago(2),
      }),
    ]);

    const n = await service.activateDueScheduled();

    expect(n).toBe(1);
    const second = rows.find((r) => r.id === 'second')!;
    expect(rows.find((r) => r.id === 'old')!.status).toBe(St.EXPIRED);
    expect(second.status).toBe(St.ACTIVE);
    expect(Math.abs(second.startedAt.getTime() - Date.now())).toBeLessThan(
      5000,
    );
    expect(second.endsAt.getTime()).toBeGreaterThan(Date.now() + 27 * day);
    expect(rows.find((r) => r.id === 'third')!.status).toBe(St.SCHEDULED);
  });

  it('keeps waiting while the active one is still running', async () => {
    const { service, rows } = setup([
      purchase({ id: 'old' }),
      purchase({
        id: 'next',
        status: St.SCHEDULED,
        startedAt: null,
        endsAt: null,
      }),
    ]);

    expect(await service.activateDueScheduled()).toBe(0);
    expect(rows.find((r) => r.id === 'next')!.status).toBe(St.SCHEDULED);
  });

  it('using up the last hours starts the next scheduled one', async () => {
    const { service, rows } = setup([
      purchase({ id: 'old', remainingHours: 2 }),
      purchase({
        id: 'next',
        status: St.SCHEDULED,
        startedAt: null,
        endsAt: null,
      }),
    ]);

    await service.deductHours(
      { subscriptionPurchaseId: 'old', hours: 2 } as any,
      'staff',
    );

    expect(rows.find((r) => r.id === 'old')!.status).toBe(St.DEPLETED);
    expect(rows.find((r) => r.id === 'next')!.status).toBe(St.ACTIVE);
  });

  it('scanning a scheduled QR activates it immediately and says so', async () => {
    const { service, rows } = setup([
      purchase({ id: 'old' }),
      purchase({
        id: 'next',
        status: St.SCHEDULED,
        startedAt: null,
        endsAt: null,
        qrTokenHash: 'h(SP:tok-next)',
      }),
    ]);

    const res = await service.findByToken('SP:tok-next', 'staff');

    expect(res.activatedFromSchedule).toBe(true);
    expect(res.subscription.status).toBe(St.ACTIVE);
    expect(res.subscription.startedAt).toBeInstanceOf(Date);
    expect(rows.find((r) => r.id === 'next')!.status).toBe(St.ACTIVE);
  });

  it('scanning an already active QR does not report an activation', async () => {
    const { service } = setup([
      purchase({ id: 'old', qrTokenHash: 'h(SP:tok-old)' }),
    ]);

    const res = await service.findByToken('SP:tok-old', 'staff');

    expect(res.activatedFromSchedule).toBe(false);
  });
});
