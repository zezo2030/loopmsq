import type { EventPackage } from '../../database/entities/event-package.entity';
import {
  calculatePrivateEventPrice,
  DEFAULT_PRIVATE_EVENT_PRICING,
} from '../events/private-event-pricing';
import { invitationPage } from '../events/invitation-page';
import { isPackageBookable, packagePricing } from './event-package.util';

// Decimals come back from Postgres as strings.
const pkg = {
  id: 'p',
  name: 'بكج',
  basePrice: '500.00',
  includedPersons: 10,
  pricePerPerson: '10.00',
  maxPersons: 20,
  branchId: 'a',
  isActive: true,
  startsAt: null,
  endsAt: null,
} as unknown as EventPackage;

describe('event packages', () => {
  it('500 for 10 children, 10 for each one more, add-ons on top', () => {
    const pricing = packagePricing(pkg, DEFAULT_PRIVATE_EVENT_PRICING);
    const total = (n: number) =>
      calculatePrivateEventPrice(n, 50, pricing).grossAmount;
    expect([total(8), total(10), total(13)]).toEqual([550, 550, 580]);
    expect(pricing.maxPersons).toBe(20);
  });

  it('without its own limit never falls below the included children', () => {
    const big = { ...pkg, maxPersons: null, includedPersons: 25 };
    expect(
      packagePricing(big, DEFAULT_PRIVATE_EVENT_PRICING).maxPersons,
    ).toBe(25);
  });

  it('is offered at its branch, or everywhere without one', () => {
    const now = new Date();
    expect(isPackageBookable(pkg, { branchId: 'a', now })).toBe(true);
    expect(isPackageBookable(pkg, { branchId: 'b', now })).toBe(false);
    const all = { ...pkg, branchId: null };
    expect(isPackageBookable(all, { branchId: 'b', now })).toBe(true);
    const ended = { ...pkg, endsAt: new Date(now.getTime() - 1) };
    expect(isPackageBookable(ended, { branchId: 'a', now })).toBe(false);
  });
});

describe('invitationPage', () => {
  const view = {
    hostName: '<script>x</script>',
    message: '"hi" & welcome',
    type: 'birthday',
    startTime: new Date('2027-03-01T13:00:00Z'),
    durationHours: 2,
    cancelled: false,
    branchName: 'كانتيك الرياض',
    location: 'شارع',
    latitude: null,
    longitude: null,
  };

  it('escapes what the customer typed and links the map', () => {
    const html = invitationPage(view);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&quot;hi&quot; &amp; welcome');
    expect(html).toContain('google.com/maps');
  });

  it('a cancelled event tells the guests', () => {
    const html = invitationPage({ ...view, cancelled: true });
    expect(html).toContain('تم إلغاء هذه المناسبة');
    expect(html).not.toContain('google.com/maps');
  });
});
