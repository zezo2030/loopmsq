import type { EventPackage } from '../../database/entities/event-package.entity';
import {
  calculatePrivateEventPrice,
  type PrivateEventPricingConfig,
} from '../events/private-event-pricing';

/** What a booking keeps of its package, so later edits don't change it. */
export type EventPackageSnapshot = {
  id: string;
  name: string;
  basePrice: number;
  includedPersons: number;
  pricePerPerson: number;
  items: string[];
};

export const snapshotPackage = (p: EventPackage): EventPackageSnapshot => ({
  id: p.id,
  name: p.name,
  basePrice: Number(p.basePrice),
  includedPersons: Number(p.includedPersons),
  pricePerPerson: Number(p.pricePerPerson),
  items: p.items ?? [],
});

/** The package replaces the hall price, its headcount and the extra price. */
export const packagePricing = (
  p: EventPackage,
  config: PrivateEventPricingConfig,
): PrivateEventPricingConfig => ({
  ...config,
  baseHallRentalPrice: Number(p.basePrice),
  includedPersons: Number(p.includedPersons),
  extraPersonPrice: Number(p.pricePerPerson),
  maxPersons:
    p.maxPersons || Math.max(config.maxPersons, Number(p.includedPersons)),
});

export const packagePrice = (p: EventPackage, persons: number) =>
  calculatePrivateEventPrice(
    persons,
    0,
    packagePricing(p, {} as PrivateEventPricingConfig),
  ).grossAmount;

export const isPackageBookable = (
  p: EventPackage,
  { branchId, now }: { branchId?: string; now: Date },
) =>
  p.isActive &&
  (!p.branchId || !branchId || p.branchId === branchId) &&
  (!p.startsAt || p.startsAt <= now) &&
  (!p.endsAt || p.endsAt >= now);
