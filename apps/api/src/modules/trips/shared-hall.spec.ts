import { BadRequestException } from '@nestjs/common';
import { TripsService } from './trips.service';

const consent = (students: number, accepted: unknown, limit?: number) =>
  (TripsService.prototype as any).sharedHallConsent.call(
    Object.create(TripsService.prototype),
    { schoolTripExclusiveStudents: limit ?? null },
    students,
    accepted,
  );

describe('shared hall consent', () => {
  it('refuses a smaller trip that did not agree', () => {
    expect(() => consent(99, false)).toThrow(BadRequestException);
  });

  it('records the agreement below the limit only', () => {
    expect(consent(99, true)).toEqual({
      exclusiveStudents: 100,
      sharedHallAccepted: true,
    });
    expect(consent(100, false)).toEqual({ exclusiveStudents: 100 });
    expect(consent(60, false, 60)).toEqual({ exclusiveStudents: 60 });
  });

  it('lets apps that predate the rule through, without an agreement', () => {
    expect(consent(40, undefined)).toEqual({ exclusiveStudents: 100 });
  });
});
