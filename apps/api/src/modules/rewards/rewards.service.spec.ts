import { CouponPhone } from '../../database/entities/coupon-phone.entity';
import { Payment, PaymentStatus } from '../../database/entities/payment.entity';
import { RewardRule } from '../../database/entities/reward-rule.entity';
import { OfferProduct } from '../../database/entities/offer-product.entity';
import { hashCouponPhone } from '../coupons/coupons.service';
import { hashTicketToken } from '../ticket-batches/ticket-batches.service';
import {
  RewardContext,
  RewardsService,
  goalKey,
  rewardLabel,
  ruleApplies,
  ruleDescription,
  walletCredit,
} from './rewards.service';

const rule = (over: Partial<RewardRule> = {}): RewardRule =>
  ({
    id: 'r1',
    name: 'اشترِ 3 واحصل على واحد',
    isActive: true,
    branchIds: null,
    conditionProductType: 'ticket',
    conditionProductId: null,
    conditionQuantity: 3,
    minAmount: null,
    rewardType: 'free',
    rewardValue: null,
    rewardProductType: 'ticket',
    rewardProductId: null,
    ticketHours: 2,
    beneficiary: 'both',
    validityDays: 30,
    perCustomerLimit: null,
    startsAt: null,
    endsAt: null,
    imageUrl: '/uploads/gift.png',
    createdBy: 'admin1',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  }) as RewardRule;

const ctx = (over: Partial<RewardContext> = {}): RewardContext => ({
  branchId: 'b1',
  productType: 'ticket',
  quantity: 3,
  amount: 150,
  ...over,
});

describe('ruleApplies', () => {
  it('buy 3 get 1: rewards at 3, not at 2', () => {
    expect(ruleApplies(rule(), ctx({ quantity: 2 }))).toBe(false);
    expect(ruleApplies(rule(), ctx({ quantity: 3 }))).toBe(true);
    expect(ruleApplies(rule(), ctx({ quantity: 5 }))).toBe(true);
  });

  it('checks branch, product, minimum, schedule and active', () => {
    expect(ruleApplies(rule({ branchIds: ['b2'] }), ctx())).toBe(false);
    expect(ruleApplies(rule({ branchIds: ['b1', 'b2'] }), ctx())).toBe(true);
    expect(ruleApplies(rule(), ctx({ productType: 'offer' }))).toBe(false);
    const p = rule({ conditionProductType: 'offer', conditionProductId: 'p1' });
    expect(ruleApplies(p, ctx({ productType: 'offer', productId: 'p2' }))).toBe(
      false,
    );
    expect(ruleApplies(p, ctx({ productType: 'offer', productId: 'p1' }))).toBe(
      true,
    );
    expect(ruleApplies(rule({ minAmount: 200 }), ctx())).toBe(false);
    expect(ruleApplies(rule({ minAmount: 150 }), ctx())).toBe(true);
    const past = new Date(Date.now() - 1000);
    const future = new Date(Date.now() + 86_400_000);
    expect(ruleApplies(rule({ endsAt: past }), ctx())).toBe(false);
    expect(ruleApplies(rule({ startsAt: future }), ctx())).toBe(false);
    expect(ruleApplies(rule({ isActive: false }), ctx())).toBe(false);
  });

  it('labels the reward for the gift message', () => {
    expect(rewardLabel(rule())).toBe('تذكرة دخول مجانية');
    expect(
      rewardLabel(
        rule({
          rewardType: 'percentage',
          rewardValue: 20,
          rewardProductType: 'offer',
        }),
      ),
    ).toBe('خصم 20% على العروض');
  });
});

describe('wallet rewards, referral goals and "first N"', () => {
  it('credits a percentage of what was paid, or a fixed amount', () => {
    const pct = { rewardType: 'wallet_percentage', rewardValue: 10 } as const;
    expect(walletCredit(pct, 155.55)).toBe(15.56);
    expect(walletCredit(pct, 0)).toBe(0);
    expect(
      walletCredit({ rewardType: 'wallet_fixed', rewardValue: 25 }, 0),
    ).toBe(25);
  });

  it('gives each goal its own stable uuid', () => {
    const k = goalKey('r1', 'u1', 1);
    expect(k).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(goalKey('r1', 'u1', 1)).toBe(k);
    expect(goalKey('r1', 'u1', 2)).not.toBe(k);
  });

  it('describes them', () => {
    expect(
      ruleDescription(
        rule({
          conditionProductType: 'referral',
          conditionQuantity: 5,
          rewardType: 'wallet_fixed',
          rewardValue: 50,
          totalLimit: 100,
        }),
      ),
    ).toBe(
      'ادعُ 5 من العملاء الجدد، وبعد أول عملية شراء لكل منهم تحصل على رصيد 50 ر.س في محفظتك (لأول 100 شخص)',
    );
  });
});

describe('RewardsService', () => {
  const payment = (metadata: any = null) =>
    ({
      id: 'pay1',
      status: PaymentStatus.COMPLETED,
      amount: 150,
      bookingId: 'bk1',
      metadata,
    }) as unknown as Payment;

  function setup(opts: {
    rules?: RewardRule[];
    granted?: number;
    payment?: Payment;
    existing?: boolean;
    people?: number;
    goal?: { count: number };
    offer?: Partial<OfferProduct>;
    users?: { id: string; phone: string }[];
  }) {
    const saved: any[] = [];
    const rules = { find: jest.fn().mockResolvedValue(opts.rules ?? [rule()]) };
    const grants = {
      count: jest.fn().mockResolvedValue(opts.granted ?? 0),
      exists: jest.fn().mockResolvedValue(!!opts.existing),
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => {
        x.id ??= 'g1';
        return x;
      }),
      delete: jest.fn(),
      update: jest.fn(),
    };
    const m = {
      create: jest.fn((_e, x) => x),
      save: jest.fn(async (x) => {
        saved.push(x);
        return { ...x, id: 'c1' };
      }),
      insert: jest.fn(),
      query: jest.fn(async (sql: string) =>
        sql.includes('COUNT(DISTINCT') ? [{ n: opts.people ?? 0 }] : [],
      ),
    };
    const wallet = {
      creditWallet: jest.fn(),
      getWalletBalance: jest.fn().mockResolvedValue({ balance: 15 }),
    };
    const dataSource = {
      getRepository: jest.fn((e) =>
        e === Payment
          ? { findOne: jest.fn().mockResolvedValue(opts.payment ?? payment()) }
          : e === OfferProduct
            ? { findOne: jest.fn().mockResolvedValue(opts.offer ?? null) }
            : {
                findOne: jest.fn().mockResolvedValue({ name: 'سارة' }),
                find: jest.fn().mockResolvedValue(opts.users ?? []),
              },
      ),
      query: jest.fn(async (sql: string) => {
        if (sql.includes('referral_attributions'))
          return Array.from({ length: opts.goal?.count ?? 0 }, () => ({
            createdAt: new Date(),
            amount: 100,
          }));
        if (sql.includes('referral_earnings'))
          return opts.goal ? [{ referrerId: 'inviter' }] : [];
        if (sql.includes('COUNT(DISTINCT')) return [{ n: opts.people ?? 0 }];
        return sql.includes('FROM bookings')
          ? [{ userId: 'u1', branchId: 'b1', quantity: 3 }]
          : [];
      }),
      transaction: jest.fn((cb) => cb(m)),
    };
    const bookings = {
      createFreeTicketForAdmin: jest
        .fn()
        .mockResolvedValue({ booking: { id: 'fb1' }, tickets: [{ id: 't1' }] }),
    };
    const notifications = {
      queueWhatsAppTemplates: jest.fn().mockResolvedValue(['wa1']),
      enqueue: jest.fn(),
    };
    const config = { get: jest.fn() };
    const service = new RewardsService(
      rules as any,
      grants as any,
      dataSource as any,
      bookings as any,
      notifications as any,
      { decrypt: (v: string) => v } as any,
      config as any,
      wallet as any,
    );
    return { service, grants, m, saved, bookings, notifications, wallet };
  }

  it('keep + free ticket: issues a ticket that expires with the reward', async () => {
    const { service, bookings, grants } = setup({});
    const g = await service.grantForPayment('pay1');
    expect(g).toMatchObject({ choice: 'keep', bookingId: 'fb1', userId: 'u1' });
    const [admin, dto, opts] = bookings.createFreeTicketForAdmin.mock.calls[0];
    expect(admin).toBe('admin1');
    expect(dto).toMatchObject({ userId: 'u1', branchId: 'b1', persons: 1 });
    expect(opts.metadata.expiresAt).toBe(g!.expiresAt.toISOString());
    const days = (g!.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(30);
    expect(grants.save).toHaveBeenCalledTimes(2);
  });

  it('keep + discount: personal one-use reward coupon', async () => {
    const { service, saved, notifications } = setup({
      rules: [
        rule({
          rewardType: 'percentage',
          rewardValue: 50,
          rewardProductType: 'offer',
          rewardProductId: 'op1',
        }),
      ],
    });
    const g = await service.grantForPayment('pay1');
    expect(g?.couponId).toBe('c1');
    expect(saved[0]).toMatchObject({
      kind: 'reward',
      audience: 'user',
      targetUserId: 'u1',
      usageLimit: 1,
      perUserLimit: 1,
      discountType: 'percentage',
      discountValue: 50,
      productTypes: ['offer'],
      productIds: ['op1'],
      autoApply: true,
    });
    expect(notifications.queueWhatsAppTemplates).not.toHaveBeenCalled();
  });

  it('gift: coupon tied to the recipient number and a WhatsApp message', async () => {
    const { service, saved, m, notifications, grants } = setup({
      rules: [
        rule({
          rewardType: 'percentage',
          rewardValue: 20,
          rewardProductType: 'offer',
        }),
      ],
      payment: payment({
        reward: {
          choice: 'gift',
          name: 'نورة',
          phone: '0551234567',
          message: 'كل عام\nوأنت بخير',
        },
      }),
    });
    const g = await service.grantForPayment('pay1');
    expect(g).toMatchObject({
      choice: 'gift',
      recipientPhoneHash: hashCouponPhone('+966551234567'),
      message: 'كل عام وأنت بخير',
    });
    expect(saved[0]).toMatchObject({
      audience: 'phone_list',
      targetUserId: null,
      discountValue: 20,
      productTypes: ['offer'],
    });
    expect(m.insert).toHaveBeenCalledWith(CouponPhone, {
      couponId: 'c1',
      phoneHash: hashCouponPhone('+966551234567'),
    });
    const sent = notifications.queueWhatsAppTemplates.mock.calls[0][0];
    expect(sent).toMatchObject({ source: 'reward', template: 'reward' });
    expect(sent.recipients[0]).toMatchObject({
      phone: '+966551234567',
      headerImageUrl: 'https://kinetic-app-sa.org/uploads/gift.png',
    });
    expect(sent.recipients[0].bodyParams.slice(0, 3)).toEqual([
      'سارة',
      'خصم 20% على العروض',
      'كل عام وأنت بخير',
    ]);
    expect(grants.update).toHaveBeenCalledWith('g1', {
      whatsappMessageId: 'wa1',
    });
  });

  const giftPayment = () =>
    payment({ reward: { choice: 'gift', name: 'نورة', phone: '0551234567' } });

  it('gifted free ticket: a real ticket whose QR heads the WhatsApp message', async () => {
    const { service, bookings, notifications, saved } = setup({
      payment: giftPayment(),
    });
    const g = await service.grantForPayment('pay1');
    // Not registered: the admin holds it, and nobody is told it is theirs.
    const [, dto, opts] = bookings.createFreeTicketForAdmin.mock.calls[0];
    expect(dto.userId).toBe('admin1');
    expect(opts.notify).toBe(false);
    expect(saved).toHaveLength(0);
    expect(g).toMatchObject({ bookingId: 'fb1', ticketId: 't1' });
    const url: string =
      notifications.queueWhatsAppTemplates.mock.calls[0][0].recipients[0]
        .headerImageUrl;
    const token = /\/t\/([\w-]{20,64})\/qr\.png$/.exec(url)![1];
    expect(g!.qrTokenHash).toBe(hashTicketToken(token));
  });

  it('gifted free ticket goes straight to a registered number', async () => {
    const { service, bookings } = setup({
      payment: giftPayment(),
      users: [{ id: 'u9', phone: '0551234567' }],
    });
    const g = await service.grantForPayment('pay1');
    const [, dto, opts] = bookings.createFreeTicketForAdmin.mock.calls[0];
    expect(dto.userId).toBe('u9');
    expect(opts.notify).toBe(true);
    expect(g!.recipientUserId).toBe('u9');
  });

  it('"buy 3 tickets" counts tickets bought as a ticket-based offer', async () => {
    const buy = (offerCategory: string, quantity: number, paid = 1) =>
      setup({
        offer: {
          offerCategory,
          ticketConfig: { paidTicketCount: paid },
        } as Partial<OfferProduct>,
      }).service.preview('u1', {
        branchId: 'b1',
        productType: 'offer',
        productId: 'op1',
        quantity,
        amount: 150,
      });
    expect((await buy('ticket_based', 3)).reward).not.toBeNull();
    expect((await buy('ticket_based', 1, 3)).reward).not.toBeNull();
    expect((await buy('ticket_based', 2)).reward).toBeNull();
    expect((await buy('hour_based', 3)).reward).toBeNull();
  });

  it('a self-only rule keeps the reward even when a gift was asked', async () => {
    const { service, notifications } = setup({
      rules: [rule({ beneficiary: 'self' })],
      payment: payment({ reward: { choice: 'gift', phone: '0551234567' } }),
    });
    const g = await service.grantForPayment('pay1');
    expect(g?.choice).toBe('keep');
    expect(notifications.queueWhatsAppTemplates).not.toHaveBeenCalled();
  });

  const walletRule = (over: Partial<RewardRule> = {}) =>
    rule({
      rewardType: 'wallet_percentage',
      rewardValue: 10,
      beneficiary: 'self',
      ...over,
    });

  it('wallet reward: credits 10% of the payment once, as a reward', async () => {
    const { service, wallet, bookings, saved } = setup({
      rules: [walletRule()],
    });
    const g = await service.grantForPayment('pay1');
    expect(wallet.creditWallet).toHaveBeenCalledWith(
      'u1',
      15,
      expect.objectContaining({ reference: 'reward:pay1', method: 'reward' }),
    );
    expect(g).toMatchObject({ choice: 'keep', walletAmount: 15 });
    expect(bookings.createFreeTicketForAdmin).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
  });

  it('"first N people": nothing once N others have it, rechecked under a lock', async () => {
    const full = setup({ rules: [walletRule({ totalLimit: 2 })], people: 2 });
    expect(await full.service.grantForPayment('pay1')).toBeNull();
    expect(full.wallet.creditWallet).not.toHaveBeenCalled();

    const last = setup({ rules: [walletRule({ totalLimit: 2 })], people: 1 });
    // Another payment takes the last place between the check and the claim.
    last.m.query.mockImplementation(async (sql: string) =>
      sql.includes('COUNT(DISTINCT') ? [{ n: 2 }] : [],
    );
    expect(await last.service.grantForPayment('pay1')).toBeNull();
    expect(last.m.query.mock.calls[0][0]).toContain('FOR UPDATE');
    expect(last.wallet.creditWallet).not.toHaveBeenCalled();
  });

  it('gift to new users only: a registered number gets nothing', async () => {
    const only = (beneficiary: 'gift' | 'both', users: any[]) =>
      setup({
        rules: [rule({ giftNewUsersOnly: true, beneficiary })],
        payment: giftPayment(),
        users,
      });
    const known = [{ id: 'u9', phone: '0551234567' }];
    expect(
      await only('gift', known).service.grantForPayment('pay1'),
    ).toBeNull();
    expect(
      await only('both', known).service.grantForPayment('pay1'),
    ).toMatchObject({ choice: 'keep' });
    expect(
      await only('gift', []).service.grantForPayment('pay1'),
    ).toMatchObject({
      choice: 'gift',
    });
  });

  it('referral goal: pays the inviter at the Nth new customer, not before', async () => {
    const goal = walletRule({
      conditionProductType: 'referral',
      conditionQuantity: 3,
      rewardType: 'wallet_fixed',
      rewardValue: 50,
      createdAt: new Date(Date.now() - 1000),
    });
    const run = async (count: number, granted = 0, over = {}) => {
      const x = setup({
        rules: [{ ...goal, ...over } as RewardRule],
        goal: { count },
        granted,
      });
      // The friend's own purchase matches no rule.
      jest.spyOn(x.service, 'findRule').mockResolvedValue(null);
      await x.service.grantForPayment('pay1');
      return x.wallet.creditWallet.mock.calls;
    };
    expect(await run(2)).toHaveLength(0);
    expect(await run(3)).toEqual([
      [
        'inviter',
        50,
        expect.objectContaining({
          reference: `reward:${goalKey('r1', 'inviter', 1)}`,
        }),
      ],
    ]);
    expect(await run(3, 1)).toHaveLength(0);
    expect(await run(6, 1)).toHaveLength(1);
    expect(await run(6, 1, { perCustomerLimit: 1 })).toHaveLength(0);
    expect(await run(3, 0, { minAmount: 200 })).toHaveLength(0);
  });

  it('per-customer limit stops further rewards', async () => {
    const { service, bookings } = setup({
      rules: [rule({ perCustomerLimit: 2 })],
      granted: 2,
    });
    expect(await service.grantForPayment('pay1')).toBeNull();
    expect(bookings.createFreeTicketForAdmin).not.toHaveBeenCalled();
  });

  it('below the count, or already granted for the payment, gives nothing', async () => {
    const few = setup({ rules: [rule({ conditionQuantity: 4 })] });
    expect(await few.service.grantForPayment('pay1')).toBeNull();
    const again = setup({ existing: true });
    expect(await again.service.grantForPayment('pay1')).toBeNull();
    expect(again.bookings.createFreeTicketForAdmin).not.toHaveBeenCalled();
  });

  it('a failed issue releases the claim so a later confirm retries', async () => {
    const { service, bookings, grants } = setup({});
    bookings.createFreeTicketForAdmin.mockRejectedValue(new Error('boom'));
    expect(await service.grantForPayment('pay1')).toBeNull();
    expect(grants.delete).toHaveBeenCalledWith('g1');
  });

  it('preview returns the reward the purchase would earn', async () => {
    const { service } = setup({});
    const res = await service.preview('u1', {
      branchId: 'b1',
      productType: 'ticket',
      quantity: 3,
      amount: 150,
    });
    expect(res.reward).toMatchObject({
      ruleId: 'r1',
      label: 'تذكرة دخول مجانية',
      beneficiary: 'both',
    });
    const none = await service.preview('u1', {
      branchId: 'b1',
      productType: 'ticket',
      quantity: 2,
      amount: 100,
    });
    expect(none.reward).toBeNull();
  });

  it('offers lists the live rules for a branch and product, described', async () => {
    const { service } = setup({
      rules: [
        rule(),
        rule({ id: 'r2', branchIds: ['b2'] }),
        rule({ id: 'r3', endsAt: new Date(Date.now() - 1000) }),
        rule({ id: 'r4', conditionProductId: 'p9' }),
      ],
    });
    const res = await service.offers({ branchId: 'b1', productId: 'p1' });
    expect(res.map((r) => r.id)).toEqual(['r1']);
    expect(res[0].description).toBe(
      'اشترِ 3 من التذاكر واحصل على تذكرة دخول مجانية',
    );
  });
});
