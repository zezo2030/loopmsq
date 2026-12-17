import {
  calculatePrivateEventPrice,
  DEFAULT_PRIVATE_EVENT_PRICING,
} from './private-event-pricing';

describe('calculatePrivateEventPrice', () => {
  it('charges 35 per person above 10: 12 persons = 200 + 2×35 + add-ons', () => {
    const result = calculatePrivateEventPrice(
      12,
      50,
      DEFAULT_PRIVATE_EVENT_PRICING,
    );
    expect(result).toEqual({
      hallRentalPrice: 200,
      extraPersons: 2,
      extraPersonsAmount: 70,
      addOnsSubtotal: 50,
      grossAmount: 320,
    });
  });

  it('adds nothing at or below the included persons', () => {
    expect(
      calculatePrivateEventPrice(10, 0, DEFAULT_PRIVATE_EVENT_PRICING),
    ).toMatchObject({
      extraPersons: 0,
      extraPersonsAmount: 0,
      grossAmount: 200,
    });
    expect(
      calculatePrivateEventPrice(3, 0, DEFAULT_PRIVATE_EVENT_PRICING)
        .grossAmount,
    ).toBe(200);
  });

  it('uses the configured values', () => {
    const result = calculatePrivateEventPrice(8, 10.5, {
      ...DEFAULT_PRIVATE_EVENT_PRICING,
      includedPersons: 5,
      extraPersonPrice: 12.25,
      baseHallRentalPrice: 300,
    });
    expect(result.extraPersonsAmount).toBe(36.75);
    expect(result.grossAmount).toBe(347.25);
  });
});
