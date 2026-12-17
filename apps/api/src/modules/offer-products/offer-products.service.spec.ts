import { BadRequestException } from '@nestjs/common';
import { FindManyOptions, Repository } from 'typeorm';
import { OfferProductsService } from './offer-products.service';
import {
  OfferCategory,
  OfferProduct,
} from '../../database/entities/offer-product.entity';
import { Addon } from '../../database/entities/addon.entity';
import { AdminNotificationsService } from '../admin-notifications/admin-notifications.service';
import { CreateOfferProductDto } from './dto/create-offer-product.dto';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const GLOBAL_ADDON = '44444444-4444-4444-8444-444444444444';
const A_ONLY_ADDON = '55555555-5555-4555-8555-555555555555';

const addons = [
  { id: GLOBAL_ADDON, branchId: null, name: 'Socks', price: '5' },
  { id: A_ONLY_ADDON, branchId: A, name: 'Juice', price: '7' },
] as unknown as Addon[];

// Mirrors the repo query: the branch's own add-ons plus global ones.
function findAddons(options?: FindManyOptions<Addon>) {
  const where = options?.where;
  if (!Array.isArray(where)) return Promise.resolve(addons);
  const branchId = where[0].branchId as string;
  return Promise.resolve(
    addons.filter((a) => a.branchId === null || a.branchId === branchId),
  );
}

function setup(opts: { failOnSave?: number } = {}) {
  let saves = 0;
  const save = (entity: Partial<OfferProduct>) => {
    saves += 1;
    if (saves === opts.failOnSave)
      return Promise.reject(new Error('FK violation'));
    return Promise.resolve({ ...entity, id: `op-${saves}` } as OfferProduct);
  };
  const manager = { save: jest.fn(save) };
  const repo = {
    create: jest.fn((data: Partial<OfferProduct>) => ({ ...data })),
    save: jest.fn(save),
    manager: {
      transaction: jest.fn((cb: (m: typeof manager) => Promise<unknown>) =>
        cb(manager),
      ),
    },
  };
  const addonRepo = { find: jest.fn(findAddons) };
  const notifications = { notify: jest.fn(() => Promise.resolve()) };
  const service = new OfferProductsService(
    repo as unknown as Repository<OfferProduct>,
    addonRepo as unknown as Repository<Addon>,
    notifications as unknown as AdminNotificationsService,
  );
  return { service, manager, repo, notifications };
}

const offer = {
  title: 'Family Package',
  offerCategory: OfferCategory.HOUR_BASED,
  price: 100,
  hoursConfig: { durationHours: 2 },
  includedAddOns: [{ addonId: GLOBAL_ADDON, quantity: 2 }],
};

describe('OfferProductsService.create', () => {
  it('creates one identical offer product per branch in branchIds, collapsing duplicates', async () => {
    const { service, manager, repo, notifications } = setup();

    const res = await service.create({
      ...offer,
      branchIds: [A, B, C, C],
    } as CreateOfferProductDto);

    expect(repo.manager.transaction).toHaveBeenCalledTimes(1);
    expect(manager.save).toHaveBeenCalledTimes(3);
    expect(repo.save).not.toHaveBeenCalled();
    const rows = res as OfferProduct[];
    expect(rows.map((r) => r.branchId)).toEqual([A, B, C]);
    for (const row of rows) {
      expect(row).toMatchObject({
        title: 'Family Package',
        price: 100,
        hoursConfig: { durationHours: 2 },
        includedAddOns: [
          { addonId: GLOBAL_ADDON, name: 'Socks', price: 5, quantity: 2 },
        ],
      });
      expect(row).not.toHaveProperty('branchIds');
    }
    expect(notifications.notify).toHaveBeenCalledTimes(3);
  });

  it('propagates a failed copy without notifying', async () => {
    const { service, repo, notifications } = setup({ failOnSave: 2 });

    await expect(
      service.create({
        ...offer,
        branchIds: [A, B, C],
      } as CreateOfferProductDto),
    ).rejects.toThrow('FK violation');

    expect(repo.save).not.toHaveBeenCalled();
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it("validates each copy's add-ons against its own branch", async () => {
    const { service } = setup();

    const res = await service.create({
      ...offer,
      includedAddOns: [{ addonId: A_ONLY_ADDON, quantity: 1 }],
      branchIds: [A],
    } as CreateOfferProductDto);

    expect(res).toMatchObject([
      {
        branchId: A,
        includedAddOns: [
          { addonId: A_ONLY_ADDON, name: 'Juice', price: 7, quantity: 1 },
        ],
      },
    ]);
  });

  it('rejects the whole request when an add-on is missing in one selected branch', async () => {
    const { service, manager, repo, notifications } = setup();

    await expect(
      service.create({
        ...offer,
        includedAddOns: [{ addonId: A_ONLY_ADDON, quantity: 1 }],
        branchIds: [A, B],
      } as CreateOfferProductDto),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(repo.save).not.toHaveBeenCalled();
    // A's copy may already be saved inside the transaction; it is rolled back.
    expect(manager.save.mock.calls.length).toBeLessThanOrEqual(1);
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('keeps branchId-only requests returning a single offer product', async () => {
    const { service, manager, repo, notifications } = setup();

    const res = await service.create({
      ...offer,
      includedAddOns: [{ addonId: A_ONLY_ADDON, quantity: 1 }],
      branchId: A,
    });

    expect(Array.isArray(res)).toBe(false);
    expect(res).toMatchObject({
      branchId: A,
      id: 'op-1',
      includedAddOns: [
        { addonId: A_ONLY_ADDON, name: 'Juice', price: 7, quantity: 1 },
      ],
    });
    expect(manager.save.mock.calls.length + repo.save.mock.calls.length).toBe(
      1,
    );
    expect(notifications.notify).toHaveBeenCalledTimes(1);
  });
});
