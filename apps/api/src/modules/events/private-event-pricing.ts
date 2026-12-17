export type PrivateEventPricingConfig = {
  maxPersons: number;
  includedPersons: number;
  extraPersonPrice: number;
  baseHallRentalPrice: number;
  depositPercentage: number;
};

export const DEFAULT_PRIVATE_EVENT_PRICING: PrivateEventPricingConfig = {
  maxPersons: 15,
  includedPersons: 10,
  extraPersonPrice: 35,
  baseHallRentalPrice: 200,
  depositPercentage: 20,
};

const money = (value: number) => Math.round(value * 100) / 100;

/** Price before coupons: hall + extra persons above the included count + add-ons. */
export function calculatePrivateEventPrice(
  persons: number,
  addOnsSubtotal: number,
  pricing: PrivateEventPricingConfig,
) {
  const extraPersons = Math.max(0, persons - pricing.includedPersons);
  const extraPersonsAmount = money(extraPersons * pricing.extraPersonPrice);
  return {
    hallRentalPrice: pricing.baseHallRentalPrice,
    extraPersons,
    extraPersonsAmount,
    addOnsSubtotal: money(addOnsSubtotal),
    grossAmount: money(
      pricing.baseHallRentalPrice + extraPersonsAmount + addOnsSubtotal,
    ),
  };
}
