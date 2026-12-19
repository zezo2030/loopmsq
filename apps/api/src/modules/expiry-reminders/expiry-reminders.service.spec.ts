import { ExpiryRemindersService } from './expiry-reminders.service';

function setup(enabled: boolean) {
  const row = {
    id: 'x1',
    userId: 'u1',
    title: 'باقة',
    endsAt: new Date('2027-01-05T22:00:00Z'),
  };
  const query = jest.fn(async (sql: string) =>
    sql.includes('subscription_purchases') ? [[row], 1] : [[], 0],
  );
  const enqueue = jest.fn();
  const service = new ExpiryRemindersService(
    { query } as any,
    {
      getExpiryRemindersConfig: async () => ({
        enabled,
        subscriptionDays: 5,
        ticketDays: 2,
      }),
    } as any,
    { enqueue } as any,
  );
  return { service, query, enqueue };
}

describe('expiry reminders', () => {
  it('does nothing while turned off', async () => {
    const { service, query } = setup(false);
    expect(await service.run()).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });

  it('uses the configured windows and tells the owner the Riyadh date', async () => {
    const { service, query, enqueue } = setup(true);
    expect(await service.run()).toBe(1);
    const days = (query.mock.calls as any[]).map(
      ([, [from, to]]) => (to - from) / 86_400_000,
    );
    expect(days).toEqual([5, 2, 2]);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        to: { userId: 'u1' },
        data: expect.objectContaining({
          kind: 'subscription',
          subscriptionPurchaseId: 'x1',
          endsOn: '2027-01-06',
        }),
      }),
    );
  });

  it('keeps going when one kind fails', async () => {
    const { service, query } = setup(true);
    query.mockRejectedValueOnce(new Error('db'));
    expect(await service.run()).toBe(0);
    expect(query).toHaveBeenCalledTimes(3);
  });
});
