import { Repository } from 'typeorm';
import { SubscriptionPlansService } from './subscription-plans.service';
import {
  SubscriptionDurationType,
  SubscriptionPlan,
  SubscriptionUsageMode,
} from '../../database/entities/subscription-plan.entity';
import { AdminNotificationsService } from '../admin-notifications/admin-notifications.service';
import { CreateSubscriptionPlanDto } from './dto/create-subscription-plan.dto';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

function setup(opts: { failOnSave?: number } = {}) {
  let saves = 0;
  const save = (entity: Partial<SubscriptionPlan>) => {
    saves += 1;
    if (saves === opts.failOnSave)
      return Promise.reject(new Error('FK violation'));
    return Promise.resolve({
      ...entity,
      id: `plan-${saves}`,
    } as SubscriptionPlan);
  };
  const manager = { save: jest.fn(save) };
  const repo = {
    create: jest.fn((data: Partial<SubscriptionPlan>) => ({ ...data })),
    save: jest.fn(save),
    manager: {
      transaction: jest.fn((cb: (m: typeof manager) => Promise<unknown>) =>
        cb(manager),
      ),
    },
  };
  const notifications = { notify: jest.fn(() => Promise.resolve()) };
  const service = new SubscriptionPlansService(
    repo as unknown as Repository<SubscriptionPlan>,
    notifications as unknown as AdminNotificationsService,
  );
  return { service, manager, repo, notifications };
}

const plan = {
  title: 'Monthly Pass',
  imageUrl: '/uploads/subscription-plans/x.png',
  price: 300,
  totalHours: 20,
  usageMode: SubscriptionUsageMode.FLEXIBLE_TOTAL_HOURS,
  durationType: SubscriptionDurationType.MONTHLY,
  durationMonths: 1,
};

describe('SubscriptionPlansService.create', () => {
  it('creates one identical plan per branch in branchIds, collapsing duplicates', async () => {
    const { service, manager, repo, notifications } = setup();

    const res = await service.create({
      ...plan,
      branchIds: [A, B, C, A],
    } as CreateSubscriptionPlanDto);

    expect(repo.manager.transaction).toHaveBeenCalledTimes(1);
    expect(manager.save).toHaveBeenCalledTimes(3);
    expect(repo.save).not.toHaveBeenCalled();
    const rows = res as SubscriptionPlan[];
    expect(rows.map((r) => r.branchId)).toEqual([A, B, C]);
    for (const row of rows) {
      expect(row).toMatchObject(plan);
      expect(row).not.toHaveProperty('branchIds');
    }
    expect(notifications.notify).toHaveBeenCalledTimes(3);
  });

  it('propagates a failed copy without notifying', async () => {
    const { service, repo, notifications } = setup({ failOnSave: 2 });

    await expect(
      service.create({
        ...plan,
        branchIds: [A, B, C],
      } as CreateSubscriptionPlanDto),
    ).rejects.toThrow('FK violation');

    expect(repo.save).not.toHaveBeenCalled();
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('keeps branchId-only requests returning a single plan', async () => {
    const { service, manager, repo, notifications } = setup();

    const res = await service.create({ ...plan, branchId: A });

    expect(Array.isArray(res)).toBe(false);
    expect(res).toMatchObject({ ...plan, branchId: A, id: 'plan-1' });
    expect(manager.save.mock.calls.length + repo.save.mock.calls.length).toBe(
      1,
    );
    expect(notifications.notify).toHaveBeenCalledTimes(1);
  });
});
