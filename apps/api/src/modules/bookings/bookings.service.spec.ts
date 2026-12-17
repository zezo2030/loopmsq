import { GoneException } from '@nestjs/common';
import { BookingsService } from './bookings.service';

describe('BookingsService', () => {
  it('refuses direct bookings: hall tickets are sold as branch offers', async () => {
    const service = Object.create(BookingsService.prototype) as BookingsService;
    await expect(
      service.createBooking('user-1', {} as never),
    ).rejects.toBeInstanceOf(GoneException);
  });
});
