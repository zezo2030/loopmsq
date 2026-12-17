import { GUARDS_METADATA } from '@nestjs/common/constants';
import { SubscriptionPlansPublicController } from './modules/subscription-plans/subscription-plans.controller';
import { OfferProductsPublicController } from './modules/offer-products/offer-products.controller';
import { EventsPublicController } from './modules/events/events.controller';
import { TripsPublicController } from './modules/trips/trips-public.controller';

// Guests browse these without a token; a guard here brings back the 401.
describe('guest catalog endpoints', () => {
  const cases: [string, any, string][] = [
    [
      'subscription plans',
      SubscriptionPlansPublicController,
      'getBranchSubscriptionPlans',
    ],
    ['offer products', OfferProductsPublicController, 'getBranchOfferProducts'],
    ['event config', EventsPublicController, 'getConfig'],
    ['trip config', TripsPublicController, 'getTripConfig'],
  ];

  it.each(cases)('%s needs no auth guard', (_name, ctrl, method) => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ctrl)).toBeUndefined();
    expect(
      Reflect.getMetadata(GUARDS_METADATA, ctrl.prototype[method]),
    ).toBeUndefined();
  });
});
