import { BadRequestException } from '@nestjs/common';
import { CampaignsService, generateCampaignCode } from './campaigns.service';
import { hashCouponPhone } from './coupons.service';
import { Coupon } from '../../database/entities/coupon.entity';

const ID = '22222222-2222-2222-2222-222222222222';

function setup(over: Partial<Coupon> = {}) {
  const coupon = {
    id: ID,
    code: 'KNABCDEF',
    kind: 'campaign',
    isActive: true,
    endsAt: new Date('2099-01-01T00:00:00Z'),
    discountType: 'percentage',
    discountValue: 20,
    productTypes: ['ticket', 'offer'],
    imageUrl: '/uploads/banners/x.png',
    sentAt: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    ...over,
  } as Coupon;
  const repo: any = {
    findOne: jest.fn().mockResolvedValue(coupon),
    update: jest.fn(),
    exists: jest.fn().mockResolvedValue(false),
  };
  // INSERT ... RETURNING: every hash is new unless `listed` has it.
  const listed = new Set<string>();
  const dataSource: any = {
    query: jest.fn((sql: string, params: unknown[]) => {
      if (sql.includes('INSERT INTO coupon_phones')) {
        return Promise.resolve(
          (params[1] as string[])
            .filter((h) => !listed.has(h))
            .map((phoneHash) => ({ phoneHash })),
        );
      }
      if (sql.includes('COUNT(*)::int AS n'))
        return Promise.resolve([{ n: 0 }]);
      return Promise.resolve([]);
    }),
  };
  const coupons: any = { create: jest.fn((x) => Promise.resolve(x)) };
  const notifications: any = {
    queueWhatsAppTemplates: jest.fn().mockResolvedValue([]),
    enqueue: jest.fn(),
  };
  const encryption: any = { decrypt: (v: string) => v };
  const config: any = { get: () => undefined };
  const service = new CampaignsService(
    repo,
    dataSource,
    coupons,
    notifications,
    encryption,
    config,
  );
  return { service, repo, dataSource, coupons, notifications, listed, coupon };
}

describe('CampaignsService', () => {
  it('creates a phone-list, auto-apply coupon with a generated code', async () => {
    const { service, coupons } = setup();
    await service.create({ discountType: 'percentage', discountValue: 10 });
    const arg = coupons.create.mock.calls[0][0];
    expect(arg).toMatchObject({
      kind: 'campaign',
      audience: 'phone_list',
      autoApply: true,
    });
    expect(arg.code).toMatch(/^KN[A-Z2-9]{6}$/);
    expect(generateCampaignCode()).not.toMatch(/[01IOL]/);
  });

  it('queues one template per new valid number with image, params and buttons', async () => {
    const { service, notifications, repo } = setup();
    const res = await service.send(ID, {
      audience: 'upload',
      phones: ['0501234567', '+966501234567', '12345', '٠٥٥٥٥٥٥٥٥٥'],
    });
    expect(res).toMatchObject({
      received: 4,
      valid: 2,
      invalid: 1,
      duplicates: 1,
      alreadyListed: 0,
      queued: 2,
    });
    expect(repo.update).toHaveBeenCalledWith(ID, { sentAt: expect.any(Date) });
    const call = notifications.queueWhatsAppTemplates.mock.calls[0][0];
    expect(call.source).toBe('campaign');
    expect(call.template).toBe('campaign');
    expect(call.recipients[0]).toEqual({
      phone: '+966501234567',
      referenceId: ID,
      headerImageUrl: 'https://kinetic-app-sa.org/uploads/banners/x.png',
      bodyParams: ['20%', 'التذاكر، العروض', '2099-01-01'],
      buttons: [
        { type: 'copy_code', index: 0, value: 'KNABCDEF' },
        { type: 'url', index: 1, value: 'KNABCDEF' },
      ],
    });
    expect(call.recipients[1].phone).toBe('+966555555555');
  });

  it('does not message a number already on the list again', async () => {
    const { service, notifications, listed } = setup();
    listed.add(hashCouponPhone('+966501234567'));
    const res = await service.send(ID, {
      audience: 'upload',
      phones: ['0501234567', '0512345678'],
    });
    expect(res).toMatchObject({ alreadyListed: 1, queued: 1 });
    const call = notifications.queueWhatsAppTemplates.mock.calls[0][0];
    expect(call.recipients.map((r: { phone: string }) => r.phone)).toEqual([
      '+966512345678',
    ]);
  });

  it('dry run stores and sends nothing', async () => {
    const { service, notifications, dataSource } = setup();
    await service.send(ID, {
      audience: 'upload',
      phones: ['0501234567'],
      dryRun: true,
    });
    expect(notifications.queueWhatsAppTemplates).not.toHaveBeenCalled();
    expect(
      dataSource.query.mock.calls.some(([sql]: [string]) =>
        sql.includes('INSERT'),
      ),
    ).toBe(false);
  });

  it('offer fallback sends image + copy code only', async () => {
    const { service, notifications } = setup();
    await service.send(ID, {
      audience: 'upload',
      phones: ['0501234567'],
      template: 'offer',
    });
    const call = notifications.queueWhatsAppTemplates.mock.calls[0][0];
    expect(call.template).toEqual({ name: 'offer', lang: 'ar' });
    expect(call.recipients[0].bodyParams).toBeUndefined();
    expect(call.recipients[0].buttons).toEqual([
      { type: 'copy_code', index: 0, value: 'KNABCDEF' },
    ]);
  });

  it('refuses to send without an image', async () => {
    const { service } = setup({ imageUrl: null });
    await expect(
      service.send(ID, { audience: 'upload', phones: ['0501234567'] }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('linkPhone notifies once per newly linked campaign', async () => {
    const { service, dataSource, notifications } = setup();
    dataSource.query.mockResolvedValueOnce([
      [{ code: 'KNABCDEF', discountType: 'fixed', discountValue: '50.00' }],
      1,
    ]);
    expect(await service.linkPhone('u1', '0501234567')).toBe(1);
    expect(dataSource.query.mock.calls[0][1]).toEqual([
      'u1',
      hashCouponPhone('+966501234567'),
    ]);
    expect(notifications.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'CAMPAIGN_DISCOUNT',
        to: { userId: 'u1' },
        data: { code: 'KNABCDEF', discount: '50 ريال' },
      }),
    );
    // Batch tickets held for this number move to the account (same phone hash as OTP sign-in).
    expect(dataSource.query.mock.calls[1][0]).toContain(
      'ticket_batch_recipients',
    );
    expect(dataSource.query.mock.calls[1][1]).toEqual([
      'u1',
      hashCouponPhone('+966501234567'),
    ]);
    dataSource.query.mockRejectedValueOnce(new Error('db down'));
    expect(await service.linkPhone('u1', '0501234567')).toBe(0);
  });
});
