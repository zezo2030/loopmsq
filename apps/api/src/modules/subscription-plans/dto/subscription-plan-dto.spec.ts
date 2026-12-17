import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateSubscriptionPlanDto } from './create-subscription-plan.dto';
import { UpdateSubscriptionPlanDto } from './update-subscription-plan.dto';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
// Same options as the global ValidationPipe in main.ts
const options = { whitelist: true, forbidNonWhitelisted: true };

const plan = {
  title: 'Monthly Pass',
  price: 300,
  totalHours: 20,
  usageMode: 'flexible_total_hours',
  durationType: 'monthly',
  durationMonths: 1,
};

const fields = async (cls: new () => object, body: object) =>
  (await validate(plainToInstance(cls, body), options)).map((e) => e.property);

describe('CreateSubscriptionPlanDto', () => {
  it('accepts branchIds without branchId', async () => {
    expect(
      await fields(CreateSubscriptionPlanDto, { ...plan, branchIds: [A, B] }),
    ).toEqual([]);
  });

  it('still accepts a single branchId', async () => {
    expect(
      await fields(CreateSubscriptionPlanDto, { ...plan, branchId: A }),
    ).toEqual([]);
  });

  it('rejects an empty branchIds array', async () => {
    expect(
      await fields(CreateSubscriptionPlanDto, { ...plan, branchIds: [] }),
    ).toEqual(['branchIds']);
  });

  it('rejects non-UUID branchIds', async () => {
    expect(
      await fields(CreateSubscriptionPlanDto, {
        ...plan,
        branchIds: [A, 'nope'],
      }),
    ).toEqual(['branchIds']);
  });

  it('rejects a body with no branch', async () => {
    expect(await fields(CreateSubscriptionPlanDto, plan)).toEqual(['branchId']);
  });
});

describe('UpdateSubscriptionPlanDto', () => {
  it('rejects branchIds', async () => {
    expect(
      await fields(UpdateSubscriptionPlanDto, { title: 'x', branchIds: [A] }),
    ).toEqual(['branchIds']);
  });

  it('still accepts a single branchId', async () => {
    expect(
      await fields(UpdateSubscriptionPlanDto, { title: 'x', branchId: A }),
    ).toEqual([]);
  });
});
