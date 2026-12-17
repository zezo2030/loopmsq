import { NotificationsService } from './notifications.service';
import { PushProcessor } from './processors/push.processor';

const U1 = '11111111-1111-1111-1111-111111111111';
const U2 = '22222222-2222-2222-2222-222222222222';
const U3 = '33333333-3333-3333-3333-333333333333';
const BRANCH = '44444444-4444-4444-4444-444444444444';

function makeService(opts: {
  userQuery: (sql: string, params?: any[]) => any;
  tokens: { userId: string | null; token: string }[];
}) {
  const pushQueue = { add: jest.fn() };
  const userRepo = { query: jest.fn(opts.userQuery) };
  const tokenRepo = {
    find: jest.fn(async ({ where }: any = {}) => {
      const ids: string[] | undefined = where?.userId?._value;
      return ids
        ? opts.tokens.filter((t) => t.userId && ids.includes(t.userId))
        : opts.tokens;
    }),
  };
  const notificationRepo = { insert: jest.fn(), query: jest.fn() };
  const sendLogRepo = {
    create: jest.fn((x) => x),
    save: jest.fn(async (x) => ({ ...x, id: 'log-1' })),
  };
  const service = new NotificationsService(
    {} as any,
    {} as any,
    pushQueue as any,
    {} as any,
    userRepo as any,
    tokenRepo as any,
    notificationRepo as any,
    sendLogRepo as any,
    {} as any,
    {} as any,
    {} as any,
  );
  return { service, pushQueue, userRepo, notificationRepo, sendLogRepo };
}

const tokens = [
  { userId: U1, token: 't1' },
  { userId: U2, token: 't2' },
  { userId: U3, token: 't3' },
  { userId: 'other', token: 't-other' },
  { userId: null, token: 't-guest' },
];

describe('promo targeting', () => {
  it('sends to 3 picked customers only and saves it in their inbox', async () => {
    const { service, pushQueue, notificationRepo, sendLogRepo } = makeService({
      userQuery: async (_sql, params) =>
        params![0].map((id: string) => ({ id })),
      tokens,
    });

    const res = await service.sendPromo(
      {
        target: 'users',
        userIds: [U1, U2, U3, U1],
        title: 'Hi',
        message: 'Sale',
      },
      'admin',
    );

    expect(res).toMatchObject({ users: 3, devices: 3, logId: 'log-1' });
    const inbox = notificationRepo.insert.mock.calls[0][0];
    expect(inbox.map((n: any) => n.userId)).toEqual([U1, U2, U3]);
    expect(inbox[0]).toMatchObject({
      title: 'Hi',
      body: 'Sale',
      type: 'PROMO',
    });
    const job = pushQueue.add.mock.calls[0][1];
    expect(job.tokens.sort()).toEqual(['t1', 't2', 't3']);
    expect(job.logId).toBe('log-1');
    expect(sendLogRepo.save.mock.calls[0][0]).toMatchObject({
      target: 'users',
      recipientCount: 3,
      deviceCount: 3,
      createdBy: 'admin',
    });
  });

  it('targets only customers who dealt with the branch', async () => {
    const { service, pushQueue, userRepo } = makeService({
      userQuery: async () => [{ userId: U2 }],
      tokens,
    });

    const res = await service.sendPromo({
      target: 'branch',
      branchId: BRANCH,
      message: 'Branch sale',
    });

    expect(userRepo.query.mock.calls[0][1]).toEqual([BRANCH]);
    expect(res).toMatchObject({ users: 1, devices: 1 });
    expect(pushQueue.add.mock.calls[0][1].tokens).toEqual(['t2']);
  });

  it('logs a failure and queues nothing when no device is registered', async () => {
    const { service, pushQueue, sendLogRepo } = makeService({
      userQuery: async () => [{ id: U1 }],
      tokens: [],
    });

    await service.sendPromo({ target: 'users', userIds: [U1], message: 'x' });

    expect(pushQueue.add).not.toHaveBeenCalled();
    expect(sendLogRepo.save.mock.calls[0][0]).toMatchObject({
      status: 'failed',
    });
  });

  it('counts the audience before sending', async () => {
    const { service } = makeService({
      userQuery: async () => [{ count: 5 }],
      tokens,
    });
    // 'all' reaches every device, including ones registered before login.
    expect(await service.countPromoAudience({ target: 'all' })).toEqual({
      users: 5,
      devices: 5,
    });
  });
});

describe('PushProcessor retries', () => {
  function makeProcessor(result: any) {
    const push = { sendToTokens: jest.fn(async () => result) };
    const tokenRepo = { delete: jest.fn() };
    const logRepo = { query: jest.fn() };
    const queue = { add: jest.fn() };
    const processor = new PushProcessor(
      push as any,
      tokenRepo as any,
      logRepo as any,
      queue as any,
    );
    return { processor, tokenRepo, logRepo, queue };
  }

  const job = (attempt?: number) =>
    ({
      data: {
        tokens: ['a', 'b', 'c', 'd'],
        title: 't',
        body: 'b',
        logId: 'log-1',
        attempt,
      },
    }) as any;

  it('resends only the transiently failed tokens and records the result', async () => {
    const { processor, tokenRepo, logRepo, queue } = makeProcessor({
      successCount: 2,
      failureCount: 2,
      invalidTokens: ['c'],
      retryTokens: ['d'],
      lastError: 'messaging/internal-error',
    });

    await processor.handleSend(job());

    expect(tokenRepo.delete).toHaveBeenCalled();
    expect(queue.add.mock.calls[0][1]).toMatchObject({
      tokens: ['d'],
      attempt: 2,
      logId: 'log-1',
    });
    // success 2, failed 1 (d is still pending), retrying=true
    expect(logRepo.query.mock.calls[0][1]).toEqual([
      2,
      1,
      'messaging/internal-error',
      true,
      'log-1',
    ]);
  });

  it('gives up after the last attempt and counts the rest as failed', async () => {
    const { processor, logRepo, queue } = makeProcessor({
      successCount: 0,
      failureCount: 1,
      invalidTokens: [],
      retryTokens: ['d'],
    });

    await processor.handleSend(job(3));

    expect(queue.add).not.toHaveBeenCalled();
    expect(logRepo.query.mock.calls[0][1]).toEqual([
      0,
      1,
      null,
      false,
      'log-1',
    ]);
  });
});
