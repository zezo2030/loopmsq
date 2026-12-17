import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateOfferProductDto } from './create-offer-product.dto';
import { UpdateOfferProductDto } from './update-offer-product.dto';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
// Same options as the global ValidationPipe in main.ts
const options = { whitelist: true, forbidNonWhitelisted: true };

const offer = {
  title: 'Family Package',
  offerCategory: 'hour_based',
  price: 100,
  hoursConfig: { durationHours: 2 },
};

const fields = async (cls: new () => object, body: object) =>
  (await validate(plainToInstance(cls, body), options)).map((e) => e.property);

describe('CreateOfferProductDto', () => {
  it('accepts branchIds without branchId', async () => {
    expect(
      await fields(CreateOfferProductDto, { ...offer, branchIds: [A, B] }),
    ).toEqual([]);
  });

  it('still accepts a single branchId', async () => {
    expect(
      await fields(CreateOfferProductDto, { ...offer, branchId: A }),
    ).toEqual([]);
  });

  it('rejects an empty branchIds array', async () => {
    expect(
      await fields(CreateOfferProductDto, { ...offer, branchIds: [] }),
    ).toEqual(['branchIds']);
  });

  it('rejects non-UUID branchIds', async () => {
    expect(
      await fields(CreateOfferProductDto, { ...offer, branchIds: ['nope'] }),
    ).toEqual(['branchIds']);
  });

  it('rejects a body with no branch', async () => {
    expect(await fields(CreateOfferProductDto, offer)).toEqual(['branchId']);
  });
});

describe('UpdateOfferProductDto', () => {
  it('rejects branchIds', async () => {
    expect(
      await fields(UpdateOfferProductDto, { title: 'x', branchIds: [A] }),
    ).toEqual(['branchIds']);
  });

  it('still accepts a single branchId', async () => {
    expect(
      await fields(UpdateOfferProductDto, { title: 'x', branchId: A }),
    ).toEqual([]);
  });
});
