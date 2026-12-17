import { hashCouponPhone } from '../coupons/coupons.service';
import {
  cleanBatchRows,
  hashTicketToken,
  TicketBatchesService,
} from './ticket-batches.service';

describe('cleanBatchRows', () => {
  it('keeps valid Saudi mobiles once and counts the rest', () => {
    const r = cleanBatchRows([
      { name: 'سارة', phone: '0501234567' },
      { name: 'dup', phone: '+966 50 123 4567' },
      { name: 'bad', phone: '12345' },
      { phone: '٠٥٥٥٥٥٥٥٥٥' },
    ]);
    expect(r.invalid).toBe(1);
    expect(r.duplicates).toBe(1);
    expect([...r.byHash.values()]).toEqual([
      { name: 'سارة', phone: '+966501234567' },
      { name: null, phone: '+966555555555' },
    ]);
  });
});

describe('TicketBatchesService.process', () => {
  const batch = {
    id: 'b1',
    name: 'حملة',
    branchId: 'br1',
    branch: { name_ar: 'كانتيك الرياض' },
    durationHours: 2,
    expiresAt: new Date('2027-01-31T12:00:00Z'),
    createdBy: 'admin1',
  };
  const enc = (p: string) => `enc:${p}`;
  const pending = [
    {
      id: 'r1',
      name: 'سارة',
      phone: enc('+966501111111'),
      phoneHash: hashCouponPhone('+966501111111'),
    },
    {
      id: 'r2',
      name: null,
      phone: enc('+966502222222'),
      phoneHash: hashCouponPhone('+966502222222'),
    },
    {
      id: 'r3',
      name: 'x',
      phone: enc('+966503333333'),
      phoneHash: hashCouponPhone('+966503333333'),
    },
  ];

  function setup(over: Record<string, unknown> = {}) {
    const updates: Record<string, any> = {};
    const recipients = {
      find: jest.fn().mockResolvedValue(pending),
      update: jest.fn((id: string, v: any) => {
        updates[id] = { ...updates[id], ...v };
        return Promise.resolve();
      }),
    };
    const batches = {
      findOne: jest.fn().mockResolvedValue({ ...batch, ...over }),
      update: jest.fn().mockResolvedValue(undefined),
    };
    const users = {
      find: jest
        .fn()
        .mockResolvedValue([{ id: 'u1', phone: enc('0501111111') }]),
    };
    const bookings = {
      createFreeTicketForAdmin: jest.fn((_a: string, dto: any, _opts?: any) =>
        dto.userId === 'admin1' && dto.notes.includes('x')
          ? Promise.reject(new Error('boom'))
          : Promise.resolve({
              booking: { id: `bk-${dto.userId}` },
              tickets: [{ id: 't' }],
            }),
      ),
    };
    const notifications = {
      queueWhatsAppTemplates: jest.fn().mockResolvedValue(['msg']),
    };
    const offerBookings = {
      issueFree: jest.fn().mockResolvedValue({ id: 'ot1' }),
    };
    const encryption = {
      encrypt: enc,
      decrypt: (v: string) => v.replace(/^enc:/, ''),
    };
    const service = new TicketBatchesService(
      batches as any,
      recipients as any,
      {} as any,
      users as any,
      {} as any,
      {} as any,
      bookings as any,
      notifications as any,
      encryption as any,
      { get: () => 'https://k.test' } as any,
      offerBookings as any,
    );
    return { offerBookings, service, updates, bookings, notifications, batches };
  }

  it('issues a ticket per number, links registered ones, and sends the QR', async () => {
    const { service, updates, bookings, notifications, batches } = setup();
    await service.process('b1');

    // Registered number: booked to the user; unknown number: held by the admin.
    expect(bookings.createFreeTicketForAdmin.mock.calls[0][1].userId).toBe(
      'u1',
    );
    expect(bookings.createFreeTicketForAdmin.mock.calls[1][1].userId).toBe(
      'admin1',
    );
    expect(bookings.createFreeTicketForAdmin.mock.calls[0][2]).toEqual({
      notify: false,
      metadata: { ticketBatchId: 'b1', expiresAt: '2027-01-31T12:00:00.000Z' },
    });
    expect(updates.r1).toMatchObject({
      status: 'issued',
      userId: 'u1',
      whatsappMessageId: 'msg',
    });
    expect(updates.r2).toMatchObject({
      status: 'issued',
      userId: null,
      linkedAt: null,
    });

    const sent = notifications.queueWhatsAppTemplates.mock.calls[0][0];
    const rec = sent.recipients[0];
    const token = rec.buttons[0].value as string;
    expect(sent).toMatchObject({ source: 'ticket_batch', template: 'ticket' });
    expect(rec.phone).toBe('+966501111111');
    expect(rec.headerImageUrl).toBe(`https://k.test/t/${token}/qr.png`);
    expect(rec.bodyParams).toEqual(['سارة', 'كانتيك الرياض', '2027-01-31']);
    expect(updates.r1.qrTokenHash).toBe(hashTicketToken(token));
    expect(
      notifications.queueWhatsAppTemplates.mock.calls[1][0].recipients[0]
        .bodyParams[0],
    ).toBe('بك');

    // A failure is recorded and the batch still finishes.
    expect(updates.r3).toMatchObject({ status: 'failed' });
    expect(notifications.queueWhatsAppTemplates).toHaveBeenCalledTimes(2);
    expect(batches.update).toHaveBeenCalledWith(
      'b1',
      expect.objectContaining({ status: 'completed' }),
    );
  });

  it('issues the chosen offer as the ticket type', async () => {
    const offerProduct = { id: 'op1', title: 'ساعتان' };
    const { service, updates, bookings, offerBookings } = setup({
      offerProductId: 'op1',
      offerProduct,
    });
    await service.process('b1');
    expect(bookings.createFreeTicketForAdmin).not.toHaveBeenCalled();
    expect(offerBookings.issueFree).toHaveBeenCalledWith('u1', offerProduct, {
      metadata: { ticketBatchId: 'b1' },
      validUntil: batch.expiresAt,
    });
    expect(updates.r1).toMatchObject({
      status: 'issued',
      offerTicketId: 'ot1',
    });
  });

  it('fails the rows when the chosen offer was deleted', async () => {
    const { service, updates, bookings } = setup({
      offerProductId: 'op1',
      offerProduct: null,
    });
    await service.process('b1');
    expect(bookings.createFreeTicketForAdmin).not.toHaveBeenCalled();
    expect(updates.r1.status).toBe('failed');
  });
});
