import { BadRequestException } from '@nestjs/common';
import { CouponsService, hashCouponPhone } from './coupons.service';
import { Coupon } from '../../database/entities/coupon.entity';
import { CouponRedemption } from '../../database/entities/coupon-redemption.entity';
import { CouponPhone } from '../../database/entities/coupon-phone.entity';
import { User } from '../../database/entities/user.entity';

const USER = '11111111-1111-1111-1111-111111111111';
const BRANCH_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const BRANCH_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const BRANCH_C = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const PLAN = 'pppppppp-pppp-pppp-pppp-pppppppppppp';

function makeCoupon(over: Partial<Coupon> = {}): Coupon {
  return {
    id: 'coupon-1',
    code: 'SAVE',
    branchId: null,
    branchIds: null,
    discountType: 'percentage',
    discountValue: 10,
    maxDiscountAmount: null,
    usageLimit: null,
    perUserLimit: null,
    usageCount: 0,
    startsAt: null,
    endsAt: null,
    isActive: true,
    productTypes: null,
    productIds: null,
    audience: 'all',
    targetUserId: null,
    autoApply: false,
    kind: 'regular',
    minOrderAmount: null,
    ...over,
  } as Coupon;
}

function setup(coupons: Coupon[]) {
  const redemptionRepo = {
    count: jest.fn().mockResolvedValue(0),
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((x) => x),
    save: jest.fn((x) => Promise.resolve(x)),
  };
  const userRepo = { findOne: jest.fn().mockResolvedValue(null) };
  const phoneRepo = { count: jest.fn().mockResolvedValue(0) };
  const txCouponRepo = {
    findOne: jest.fn(({ where }) =>
      Promise.resolve(coupons.find((c) => c.code === where.code) ?? null),
    ),
    save: jest.fn((x) => Promise.resolve(x)),
  };
  const manager: any = {
    getRepository: jest.fn((entity) => {
      if (entity === CouponRedemption) return redemptionRepo;
      if (entity === User) return userRepo;
      if (entity === CouponPhone) return phoneRepo;
      if (entity === Coupon) return txCouponRepo;
      throw new Error('unexpected repo');
    }),
    // hasCompletedPayment: no completed payment unless a test overrides it.
    query: jest.fn().mockResolvedValue([]),
    delete: jest.fn(),
    insert: jest.fn(),
  };
  const repo: any = {
    findOne: jest.fn(({ where }) =>
      Promise.resolve(coupons.find((c) => c.code === where.code) ?? null),
    ),
    find: jest.fn(() => Promise.resolve(coupons.filter((c) => c.autoApply))),
    create: jest.fn((x) => ({ ...x })),
    save: jest.fn((x) => Promise.resolve({ id: 'new-id', ...x })),
    update: jest.fn(),
  };
  const dataSource: any = {
    manager,
    transaction: jest.fn((fn) => fn(manager)),
  };
  const notify = { notify: jest.fn() };
  // Stored phones look like 'enc:<phone>'; anything else is a legacy plain value.
  const encryption: any = {
    decrypt: (v: string) => (v.startsWith('enc:') ? v.slice(4) : ''),
  };
  const service = new CouponsService(repo, dataSource, notify as any, encryption);
  return { service, repo, manager, redemptionRepo, userRepo, phoneRepo };
}

describe('CouponsService targeting', () => {
  describe('product scope', () => {
    it('rejects a subscriptions-only coupon on a ticket', async () => {
      const { service } = setup([
        makeCoupon({ productTypes: ['subscription'] }),
      ]);
      await expect(
        service.preview('SAVE', 100, { userId: USER, productType: 'ticket' }),
      ).resolves.toEqual({ valid: false, reason: 'WRONG_PRODUCT' });
      await expect(
        service.preview('SAVE', 100, {
          userId: USER,
          productType: 'subscription',
        }),
      ).resolves.toMatchObject({ valid: true, discountAmount: 10 });
    });

    it('limits to listed product ids and rejects a purchase with no product id', async () => {
      const { service } = setup([
        makeCoupon({ productTypes: ['subscription'], productIds: [PLAN] }),
      ]);
      const ok = await service.preview('SAVE', 100, {
        productType: 'subscription',
        productId: PLAN,
      });
      const other = await service.preview('SAVE', 100, {
        productType: 'subscription',
        productId: 'other-plan',
      });
      const missing = await service.preview('SAVE', 100, {
        productType: 'subscription',
      });
      expect(ok.valid).toBe(true);
      expect(other.reason).toBe('WRONG_PRODUCT');
      expect(missing.reason).toBe('WRONG_PRODUCT');
    });

    it('redeem re-checks the product and throws', async () => {
      const { service, redemptionRepo } = setup([
        makeCoupon({ productTypes: ['subscription'] }),
      ]);
      await expect(
        service.redeem({
          code: 'SAVE',
          userId: USER,
          amount: 100,
          reference: 'booking-1',
          productType: 'ticket',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(redemptionRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('branches', () => {
    it('accepts any listed branch and rejects the others', async () => {
      const { service } = setup([
        makeCoupon({ branchIds: [BRANCH_A, BRANCH_B] }),
      ]);
      expect(
        (await service.preview('SAVE', 100, { branchId: BRANCH_B })).valid,
      ).toBe(true);
      expect(
        (await service.preview('SAVE', 100, { branchId: BRANCH_C })).reason,
      ).toBe('WRONG_BRANCH');
    });

    it('still honours the single branchId of older coupons', async () => {
      const { service } = setup([makeCoupon({ branchId: BRANCH_A })]);
      expect(
        (await service.preview('SAVE', 100, { branchId: BRANCH_C })).reason,
      ).toBe('WRONG_BRANCH');
    });
  });

  it('rejects an order below minOrderAmount', async () => {
    const { service } = setup([makeCoupon({ minOrderAmount: 200 })]);
    expect((await service.preview('SAVE', 150)).reason).toBe(
      'MIN_ORDER_NOT_MET',
    );
    expect((await service.preview('SAVE', 200)).valid).toBe(true);
  });

  describe('audience new_customer', () => {
    it('rejects a user with a completed payment', async () => {
      const { service, manager } = setup([
        makeCoupon({ audience: 'new_customer' }),
      ]);
      manager.query.mockResolvedValue([{ '?column?': 1 }]);
      expect(
        (await service.preview('SAVE', 100, { userId: USER })).reason,
      ).toBe('NOT_NEW_CUSTOMER');
    });

    it('accepts a user without payments and a visitor', async () => {
      const { service, manager } = setup([
        makeCoupon({ audience: 'new_customer' }),
      ]);
      expect((await service.preview('SAVE', 100, { userId: USER })).valid).toBe(
        true,
      );
      expect((await service.preview('SAVE', 100)).valid).toBe(true);
      expect(manager.query).toHaveBeenCalledTimes(1);
      expect(manager.query.mock.calls[0][1]).toEqual([USER, '']);
    });

    it('redeem ignores the payment of the purchase being redeemed', async () => {
      const { service, manager } = setup([
        makeCoupon({ audience: 'new_customer' }),
      ]);
      await service.redeem({
        code: 'SAVE',
        userId: USER,
        amount: 100,
        reference: 'purchase-1',
        productType: 'subscription',
      });
      expect(manager.query.mock.calls[0][1]).toEqual([USER, 'purchase-1']);
    });
  });

  describe('audience phone_list', () => {
    it('accepts a listed phone in any format and rejects others', async () => {
      const { service, userRepo, phoneRepo } = setup([
        makeCoupon({ audience: 'phone_list' }),
      ]);
      userRepo.findOne.mockResolvedValue({ id: USER, phone: '0501234567' });
      phoneRepo.count.mockImplementation(({ where }) =>
        Promise.resolve(
          where.phoneHash === hashCouponPhone('+966501234567') ? 1 : 0,
        ),
      );
      expect((await service.preview('SAVE', 100, { userId: USER })).valid).toBe(
        true,
      );

      userRepo.findOne.mockResolvedValue({ id: USER, phone: '0559999999' });
      expect(
        (await service.preview('SAVE', 100, { userId: USER })).reason,
      ).toBe('NOT_ELIGIBLE');
      // A visitor cannot be matched to the list.
      expect((await service.preview('SAVE', 100)).reason).toBe('NOT_ELIGIBLE');
    });
  });

  describe('campaigns', () => {
    const listedHash = hashCouponPhone('+966501234567');
    const campaign = (over: Partial<Coupon> = {}) =>
      makeCoupon({
        kind: 'campaign',
        audience: 'phone_list',
        autoApply: true,
        sentAt: new Date('2026-12-01T00:00:00Z'),
        createdAt: new Date('2026-11-30T00:00:00Z'),
        ...over,
      } as Partial<Coupon>);

    it('matches the decrypted phone of a listed user', async () => {
      const { service, userRepo, phoneRepo } = setup([campaign()]);
      userRepo.findOne.mockResolvedValue({ id: USER, phone: 'enc:0501234567' });
      phoneRepo.count.mockImplementation(({ where }) =>
        Promise.resolve(where.phoneHash === listedHash ? 1 : 0),
      );
      expect((await service.preview('SAVE', 100, { userId: USER })).valid).toBe(
        true,
      );
      expect((await service.applicable({ userId: USER })).coupon?.code).toBe(
        'SAVE',
      );
    });

    it('open code: outsiders may type it but are not offered it', async () => {
      const { service, userRepo } = setup([campaign({ openCode: true })]);
      userRepo.findOne.mockResolvedValue({ id: USER, phone: 'enc:0559999999' });
      expect((await service.preview('SAVE', 100, { userId: USER })).valid).toBe(
        true,
      );
      expect((await service.applicable({ userId: USER })).coupon).toBeNull();
    });

    it('closed code: outsiders are refused even with the code', async () => {
      const { service, userRepo } = setup([campaign()]);
      userRepo.findOne.mockResolvedValue({ id: USER, phone: 'enc:0559999999' });
      expect(
        (await service.preview('SAVE', 100, { userId: USER })).reason,
      ).toBe('NOT_ELIGIBLE');
    });

    it('new_signup only accepts users who joined after sending', async () => {
      const { service, manager } = setup([
        campaign({ openCode: true, campaignRule: 'new_signup' }),
      ]);
      manager.query.mockResolvedValueOnce([]);
      expect(
        (await service.preview('SAVE', 100, { userId: USER })).reason,
      ).toBe('NOT_NEW_SIGNUP');
      manager.query.mockResolvedValueOnce([{ '?column?': 1 }]);
      expect((await service.preview('SAVE', 100, { userId: USER })).valid).toBe(
        true,
      );
      const [sql, params] = manager.query.mock.calls[0];
      expect(sql).toContain('coupon_phones');
      expect(params[2]).toEqual(new Date('2026-12-01T00:00:00Z'));
    });

    it('first_booking refuses a returning customer', async () => {
      const { service, manager } = setup([
        campaign({ openCode: true, campaignRule: 'first_booking' }),
      ]);
      manager.query.mockResolvedValueOnce([{ '?column?': 1 }]);
      expect(
        (await service.preview('SAVE', 100, { userId: USER })).reason,
      ).toBe('NOT_NEW_CUSTOMER');
    });
  });

  it('audience user only accepts the target user', async () => {
    const { service } = setup([
      makeCoupon({ audience: 'user', targetUserId: USER }),
    ]);
    expect((await service.preview('SAVE', 100, { userId: USER })).valid).toBe(
      true,
    );
    expect(
      (await service.preview('SAVE', 100, { userId: 'someone-else' })).reason,
    ).toBe('NOT_ELIGIBLE');
  });

  describe('applicable', () => {
    const coupons = () => [
      makeCoupon({
        id: 'w',
        code: 'WELCOME',
        autoApply: true,
        kind: 'welcome',
        audience: 'new_customer',
        discountValue: 20,
      }),
      makeCoupon({
        id: 'c',
        code: 'CAMPAIGN',
        autoApply: true,
        kind: 'campaign',
        discountType: 'fixed',
        discountValue: 5,
      }),
      makeCoupon({
        id: 't',
        code: 'TICKETS',
        autoApply: true,
        productTypes: ['ticket'],
        discountValue: 50,
      }),
      makeCoupon({ id: 'm', code: 'MANUAL', discountValue: 90 }),
    ];

    it('gives a visitor the best new-customer discount', async () => {
      const { service } = setup(coupons());
      const res = await service.applicable({
        productType: 'subscription',
        amount: 100,
      });
      expect(res.coupon?.code).toBe('WELCOME');
      expect(res.discountAmount).toBe(20);
      expect(res.finalAmount).toBe(80);
    });

    it('skips new-customer coupons for a returning user', async () => {
      const { service, manager } = setup(coupons());
      manager.query.mockResolvedValue([{ '?column?': 1 }]);
      const res = await service.applicable({
        userId: USER,
        productType: 'subscription',
        amount: 100,
      });
      expect(res.coupon?.code).toBe('CAMPAIGN');
      expect(res.discountAmount).toBe(5);
    });

    it('uses product-scoped coupons only on their product', async () => {
      const { service } = setup(coupons());
      const res = await service.applicable({
        productType: 'ticket',
        amount: 100,
      });
      expect(res.coupon?.code).toBe('TICKETS');
    });

    // The «welcome offers» page: 20% on subscriptions at two branches.
    describe('welcome offer on subscriptions at branches A and B', () => {
      const welcome = (over: Partial<Coupon> = {}) =>
        makeCoupon({
          code: 'WELCOME20',
          autoApply: true,
          kind: 'welcome',
          audience: 'new_customer',
          discountValue: 20,
          productTypes: ['subscription'],
          branchIds: [BRANCH_A, BRANCH_B],
          perUserLimit: 1,
          startsAt: new Date(Date.now() - 86400000),
          endsAt: new Date(Date.now() + 86400000),
          ...over,
        });
      const sub = { productType: 'subscription' as const, amount: 100 };

      it('shows only at its branches and only on subscriptions', async () => {
        const { service } = setup([welcome()]);
        for (const branchId of [BRANCH_A, BRANCH_B]) {
          const res = await service.applicable({ ...sub, branchId });
          expect(res.coupon?.code).toBe('WELCOME20');
          expect(res.finalAmount).toBe(80);
        }
        // Branch card badge: asked with the branch only.
        expect(
          (await service.applicable({ branchId: BRANCH_A })).coupon?.kind,
        ).toBe('welcome');
        expect(
          (await service.applicable({ ...sub, branchId: BRANCH_C })).coupon,
        ).toBeNull();
        expect(
          (await service.applicable({ branchId: BRANCH_C })).coupon,
        ).toBeNull();
        expect(
          (
            await service.applicable({
              productType: 'offer',
              amount: 100,
              branchId: BRANCH_A,
            })
          ).coupon,
        ).toBeNull();
      });

      it('applies to a new user, not to one who has paid before', async () => {
        const { service, manager } = setup([welcome()]);
        const ctx = { ...sub, branchId: BRANCH_A, userId: USER };
        expect((await service.applicable(ctx)).coupon?.code).toBe('WELCOME20');
        manager.query.mockResolvedValue([{ '?column?': 1 }]);
        expect((await service.applicable(ctx)).coupon).toBeNull();
      });

      it('respects its dates and the per-user limit', async () => {
        const ctx = { ...sub, branchId: BRANCH_A, userId: USER };
        const expired = setup([
          welcome({ endsAt: new Date(Date.now() - 1000) }),
        ]);
        expect((await expired.service.applicable(ctx)).coupon).toBeNull();
        const notYet = setup([
          welcome({ startsAt: new Date(Date.now() + 86400000) }),
        ]);
        expect((await notYet.service.applicable(ctx)).coupon).toBeNull();
        const used = setup([welcome()]);
        used.redemptionRepo.count.mockResolvedValue(1);
        expect((await used.service.applicable(ctx)).coupon).toBeNull();
      });
    });

    it('returns null when nothing applies', async () => {
      const { service } = setup([makeCoupon({ autoApply: false })]);
      expect(await service.applicable({ amount: 100 })).toEqual({
        coupon: null,
      });
    });
  });

  describe('create', () => {
    it('keeps branchId only for single-branch coupons and hashes phones', async () => {
      const { service, repo, manager } = setup([]);
      await service.create({
        code: 'MULTI',
        discountType: 'fixed',
        discountValue: 10,
        branchIds: [BRANCH_A, BRANCH_B],
        audience: 'phone_list',
        phones: ['0501234567', '+966501234567', ' '],
      });
      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          branchId: null,
          branchIds: [BRANCH_A, BRANCH_B],
        }),
      );
      expect(manager.insert).toHaveBeenCalledWith(CouponPhone, [
        { couponId: 'new-id', phoneHash: hashCouponPhone('0501234567') },
      ]);

      await service.create({
        code: 'ONE',
        discountType: 'fixed',
        discountValue: 10,
        branchIds: [BRANCH_A],
      });
      expect(repo.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ branchId: BRANCH_A, branchIds: [BRANCH_A] }),
      );
    });

    it('requires a target user for audience user', async () => {
      const { service } = setup([]);
      await expect(
        service.create({
          code: 'X',
          discountType: 'fixed',
          discountValue: 1,
          audience: 'user',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
