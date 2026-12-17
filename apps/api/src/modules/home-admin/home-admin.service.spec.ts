import { Repository } from 'typeorm';
import { HomeAdminService } from './home-admin.service';
import { Offer } from '../../database/entities/offer.entity';
import { RedisService } from '../../utils/redis.service';
import { AdminNotificationsService } from '../admin-notifications/admin-notifications.service';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

function setup(opts: { failOnSave?: number } = {}) {
  let saves = 0;
  const save = (entity: Partial<Offer>) => {
    saves += 1;
    if (saves === opts.failOnSave)
      return Promise.reject(new Error('FK violation'));
    return Promise.resolve({ ...entity, id: `offer-${saves}` } as Offer);
  };
  const manager = { save: jest.fn(save) };
  const offerRepo = {
    create: jest.fn((data: Partial<Offer>) => ({ ...data })),
    save: jest.fn(save),
    manager: {
      transaction: jest.fn((cb: (m: typeof manager) => Promise<unknown>) =>
        cb(manager),
      ),
    },
  };
  const redis = { del: jest.fn(() => Promise.resolve()) };
  const notifications = { notify: jest.fn(() => Promise.resolve()) };
  const service = new HomeAdminService(
    {} as never,
    offerRepo as unknown as Repository<Offer>,
    {} as never,
    {} as never,
    {} as never,
    redis as unknown as RedisService,
    notifications as unknown as AdminNotificationsService,
  );
  return { service, manager, offerRepo, redis, notifications };
}

const body: Partial<Offer> = {
  title: 'Summer',
  discountType: 'percentage',
  discountValue: 10,
  imageUrl: '/uploads/offers/x.png',
};

describe('HomeAdminService.createOffer', () => {
  it('creates one identical offer per branch in branchIds, collapsing duplicates', async () => {
    const { service, manager, offerRepo, redis, notifications } = setup();

    const res = await service.createOffer({
      ...body,
      branchIds: [A, B, C, B],
    });

    expect(offerRepo.manager.transaction).toHaveBeenCalledTimes(1);
    expect(manager.save).toHaveBeenCalledTimes(3);
    expect(offerRepo.save).not.toHaveBeenCalled();
    expect(Array.isArray(res)).toBe(true);
    const rows = res as Offer[];
    expect(rows.map((r) => r.branchId)).toEqual([A, B, C]);
    for (const row of rows) {
      expect(row).toMatchObject(body);
      expect(row).not.toHaveProperty('branchIds');
    }
    expect(notifications.notify).toHaveBeenCalledTimes(3);
    expect(redis.del).toHaveBeenCalledTimes(1);
  });

  it('propagates a failed copy without notifying or clearing the cache', async () => {
    const { service, offerRepo, redis, notifications } = setup({
      failOnSave: 2,
    });

    await expect(
      service.createOffer({ ...body, branchIds: [A, B, C] }),
    ).rejects.toThrow('FK violation');

    expect(offerRepo.save).not.toHaveBeenCalled();
    expect(notifications.notify).not.toHaveBeenCalled();
    expect(redis.del).not.toHaveBeenCalled();
  });

  it('keeps branchId-only requests returning a single offer', async () => {
    const { service, manager, offerRepo, notifications } = setup();

    const res = await service.createOffer({ ...body, branchId: A });

    expect(Array.isArray(res)).toBe(false);
    expect(res).toMatchObject({ ...body, branchId: A, id: 'offer-1' });
    expect(
      manager.save.mock.calls.length + offerRepo.save.mock.calls.length,
    ).toBe(1);
    expect(notifications.notify).toHaveBeenCalledTimes(1);
  });

  it('treats branchIds: null as absent, like the DTOs do', async () => {
    const { service } = setup();

    const res = await service.createOffer({
      ...body,
      branchId: A,
      branchIds: null as unknown as string[],
    });

    expect(res).toMatchObject({ branchId: A, id: 'offer-1' });
  });

  it('rejects a request with no branch with 400', async () => {
    const { service } = setup();

    await expect(service.createOffer({ ...body })).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe('HomeAdminService.updateOffer', () => {
  it('does not pass branchIds to the repository', async () => {
    const offerRepo = { update: jest.fn(() => Promise.resolve({})) };
    const service = new HomeAdminService(
      {} as never,
      offerRepo as unknown as Repository<Offer>,
      {} as never,
      {} as never,
      {} as never,
      { del: jest.fn() } as unknown as RedisService,
      {} as AdminNotificationsService,
    );

    await service.updateOffer('offer-1', { title: 'x', branchIds: [A, B] });

    expect(offerRepo.update).toHaveBeenCalledWith('offer-1', { title: 'x' });
  });
});
