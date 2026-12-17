import axios from 'axios';
import { createHmac } from 'crypto';
import { UnauthorizedException } from '@nestjs/common';
import { WhatsAppProvider } from './providers/whatsapp.provider';
import { WhatsAppProcessor } from './processors/whatsapp.processor';
import { NotificationsService } from './notifications.service';
import { WhatsAppWebhookController } from './whatsapp-webhook.controller';
import { AppController } from '../../app.controller';

jest.mock('axios');

function makeProvider(post: jest.Mock, saved: unknown = null) {
  (axios.create as unknown as jest.Mock).mockReturnValue({ post });
  const env: Record<string, string> = {
    WHATSAPP_ACCESS_TOKEN: 'token-123',
    WHATSAPP_PHONE_NUMBER_ID: 'phone-id-123',
  };
  return new WhatsAppProvider(
    { get: (k: string) => env[k] } as any,
    { get: jest.fn(async () => saved) } as any,
    { decrypt: (v: string) => v } as any,
  );
}

describe('WhatsAppProvider.sendTemplate', () => {
  it('sends image header, body params, copy-code and url buttons at their template index', async () => {
    const post = jest
      .fn()
      .mockResolvedValue({ data: { messages: [{ id: 'wamid.1' }] } });
    const result = await makeProvider(post).sendTemplate({
      phone: '+966 50 000 0000',
      name: 'kinetic_app_campaign',
      lang: 'ar',
      bodyParams: ['20%', 'الاشتراكات', '31 يناير 2027'],
      headerImageUrl: 'https://kinetic-app-sa.org/uploads/a.jpg',
      buttons: [
        { type: 'copy_code', index: 0, value: 'KANTIK20' },
        { type: 'url', index: 1, value: 'KANTIK20' },
      ],
    });

    expect(result).toEqual({ success: true, messageId: 'wamid.1' });
    expect(post).toHaveBeenCalledWith('/messages', {
      messaging_product: 'whatsapp',
      to: '966500000000',
      type: 'template',
      template: {
        name: 'kinetic_app_campaign',
        language: { code: 'ar' },
        components: [
          {
            type: 'header',
            parameters: [
              {
                type: 'image',
                image: { link: 'https://kinetic-app-sa.org/uploads/a.jpg' },
              },
            ],
          },
          {
            type: 'body',
            parameters: [
              { type: 'text', text: '20%' },
              { type: 'text', text: 'الاشتراكات' },
              { type: 'text', text: '31 يناير 2027' },
            ],
          },
          {
            type: 'button',
            sub_type: 'copy_code',
            index: '0',
            parameters: [{ type: 'coupon_code', coupon_code: 'KANTIK20' }],
          },
          {
            type: 'button',
            sub_type: 'url',
            index: '1',
            parameters: [{ type: 'text', text: 'KANTIK20' }],
          },
        ],
      },
    });
  });

  it('marks throttling as transient and a bad number as permanent', async () => {
    const metaError = (code: number) => ({
      response: { status: 400, data: { error: { code, message: 'x' } } },
    });
    const post = jest
      .fn()
      .mockRejectedValueOnce(metaError(130429))
      .mockRejectedValueOnce(metaError(131026));
    const provider = makeProvider(post);
    const msg = { phone: '966500000000', name: 't', lang: 'ar' };

    expect((await provider.sendTemplate(msg)).transient).toBe(true);
    const permanent = await provider.sendTemplate(msg);
    expect(permanent).toMatchObject({ success: false, transient: false });
    expect(permanent.error).toContain('131026');
  });

  it('reads template names from the saved WhatsApp settings, falling back to defaults', async () => {
    const provider = makeProvider(jest.fn(), {
      templates: { campaign: { name: 'my_campaign', lang: '' } },
    });
    const t = await provider.getTemplateSettings();
    expect(t.campaign).toEqual({ name: 'my_campaign', lang: 'ar' });
    expect(t.ticket).toEqual({ name: 'kinetic_free_ticket', lang: 'ar' });
  });
});

describe('WhatsAppProcessor template jobs', () => {
  function setup(result: object) {
    const provider = { sendTemplate: jest.fn().mockResolvedValue(result) };
    const repo = { update: jest.fn() };
    const processor = new WhatsAppProcessor(
      provider as any,
      {} as any,
      repo as any,
    );
    const job = (attemptsMade: number) =>
      ({
        data: { logId: 'log-1', phone: '966500000000', name: 't', lang: 'ar' },
        attemptsMade,
        opts: { attempts: 3 },
      }) as any;
    return { processor, repo, job, provider };
  }

  it('records sent with the Meta message id', async () => {
    const { processor, repo, job, provider } = setup({
      success: true,
      messageId: 'wamid.9',
    });
    await processor.handleTemplate(job(0));
    expect(provider.sendTemplate).toHaveBeenCalledWith({
      phone: '966500000000',
      name: 't',
      lang: 'ar',
    });
    expect(repo.update).toHaveBeenCalledWith('log-1', {
      status: 'sent',
      messageId: 'wamid.9',
      error: null,
      attempts: 1,
    });
  });

  it('throws on a transient failure so Bull retries only this message', async () => {
    const { processor, repo, job } = setup({
      success: false,
      transient: true,
      error: 'rate',
    });
    await expect(processor.handleTemplate(job(0))).rejects.toThrow('rate');
    expect(repo.update).toHaveBeenCalledWith('log-1', {
      status: 'queued',
      error: 'rate',
      attempts: 1,
    });
  });

  it('fails without retry on a permanent error or the last attempt', async () => {
    const permanent = setup({ success: false, transient: false, error: 'bad' });
    await expect(
      permanent.processor.handleTemplate(permanent.job(0)),
    ).resolves.toBeUndefined();
    expect(permanent.repo.update).toHaveBeenCalledWith('log-1', {
      status: 'failed',
      error: 'bad',
      attempts: 1,
    });

    const last = setup({ success: false, transient: true, error: 'rate' });
    await expect(last.processor.handleTemplate(last.job(2))).resolves.toBe(
      undefined,
    );
    expect(last.repo.update).toHaveBeenCalledWith(
      'log-1',
      expect.objectContaining({ status: 'failed', attempts: 3 }),
    );
  });
});

describe('NotificationsService WhatsApp templates', () => {
  function setup() {
    const whatsappQueue = { addBulk: jest.fn() };
    const messageRepo = {
      insert: jest.fn(async (rows: unknown[]) => ({
        identifiers: rows.map((_, i) => ({ id: `id-${i}` })),
      })),
      update: jest.fn(),
      query: jest.fn(),
    };
    const provider = {
      getTemplateSettings: jest.fn(async () => ({
        campaign: { name: 'kinetic_app_campaign', lang: 'ar' },
      })),
    };
    const service = new NotificationsService(
      {} as any,
      {} as any,
      {} as any,
      whatsappQueue as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      provider as any,
      messageRepo as any,
    );
    return { service, whatsappQueue, messageRepo };
  }

  it('logs and queues one job per recipient with the configured template', async () => {
    const { service, whatsappQueue, messageRepo } = setup();
    const ids = await service.queueWhatsAppTemplates({
      source: 'campaign',
      template: 'campaign',
      recipients: [
        { phone: '0500000001', referenceId: 'c-1', bodyParams: ['a'] },
        { phone: '+966500000002', referenceId: 'c-1' },
      ],
    });

    expect(ids).toEqual(['id-0', 'id-1']);
    const rows = messageRepo.insert.mock.calls[0][0];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      source: 'campaign',
      referenceId: 'c-1',
      templateName: 'kinetic_app_campaign',
      lang: 'ar',
    });
    expect(rows[0].phoneHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain('500000001');

    const jobs = whatsappQueue.addBulk.mock.calls[0][0];
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      name: 'template',
      data: {
        logId: 'id-0',
        phone: '+966500000001',
        name: 'kinetic_app_campaign',
        bodyParams: ['a'],
      },
      opts: { attempts: 3 },
    });
    expect(jobs[1].data).toMatchObject({
      logId: 'id-1',
      phone: '+966500000002',
    });
  });

  it('applies webhook statuses: failed with its error, delivered only forwards', async () => {
    const { service, messageRepo } = setup();
    await service.applyWhatsAppStatuses([
      {
        id: 'w1',
        status: 'failed',
        errors: [{ code: 131026, title: 'Undeliverable' }],
      },
      { id: 'w2', status: 'delivered' },
      { id: 'w3', status: 'unknown' },
    ]);
    expect(messageRepo.update).toHaveBeenCalledWith(
      { messageId: 'w1' },
      { status: 'failed', error: '(131026) Undeliverable' },
    );
    expect(messageRepo.query).toHaveBeenCalledTimes(1);
    expect(messageRepo.query.mock.calls[0][1]).toEqual([
      'w2',
      'delivered',
      ['queued', 'sent', 'delivered', 'read'],
      3,
    ]);
  });
});

describe('WhatsAppWebhookController', () => {
  const secret = 'app-secret';
  const notifications = { applyWhatsAppStatuses: jest.fn() };
  const controller = new WhatsAppWebhookController(
    {
      get: (k: string) => (k === 'WHATSAPP_APP_SECRET' ? secret : 'verify'),
    } as any,
    notifications as any,
  );
  const body = {
    entry: [
      { changes: [{ value: { statuses: [{ id: 'w1', status: 'read' }] } }] },
    ],
  };
  const raw = Buffer.from(JSON.stringify(body));

  it('applies statuses from a correctly signed payload', async () => {
    const sig =
      'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
    await controller.receive({ body, rawBody: raw } as any, sig);
    expect(notifications.applyWhatsAppStatuses).toHaveBeenCalledWith([
      { id: 'w1', status: 'read' },
    ]);
  });

  it('rejects a bad signature', async () => {
    await expect(
      controller.receive({ body, rawBody: raw } as any, 'sha256=deadbeef'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('GET /app store redirect', () => {
  const env: Record<string, string> = {
    IOS_STORE_URL: 'https://apps.apple.com/sg/app/kinetic/id6755392463',
    ANDROID_STORE_URL:
      'https://play.google.com/store/apps/details?id=com.company.kinetic',
  };
  const controller = new AppController(
    {} as any,
    { get: (k: string) => env[k] } as any,
  );
  const res = () => {
    const r: any = {
      setHeader: jest.fn(),
      redirect: jest.fn(),
      send: jest.fn(),
    };
    r.type = jest.fn(() => r);
    return r;
  };

  it.each([
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) WhatsApp',
      env.IOS_STORE_URL,
    ],
    [
      'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 Chrome/120',
      env.ANDROID_STORE_URL,
    ],
  ])('sends %s to its store', (ua, url) => {
    const r = res();
    controller.getAppStoreRedirect(ua, r);
    expect(r.redirect).toHaveBeenCalledWith(302, url);
  });

  it('shows both stores on desktop', () => {
    const r = res();
    controller.getAppStoreRedirect('Mozilla/5.0 (Windows NT 10.0)', r);
    expect(r.redirect).not.toHaveBeenCalled();
    const html = r.send.mock.calls[0][0] as string;
    expect(html).toContain(env.IOS_STORE_URL);
    expect(html).toContain(env.ANDROID_STORE_URL);
  });

  it('/c/<code> redirects like /app and shows the code on desktop', () => {
    const r = res();
    controller.getCampaignLink('KNAB23CD', 'Mozilla/5.0 (iPhone) WhatsApp', r);
    expect(r.redirect).toHaveBeenCalledWith(302, env.IOS_STORE_URL);

    const d = res();
    controller.getCampaignLink('KNAB23CD', 'Mozilla/5.0 (Windows NT 10.0)', d);
    expect(d.send.mock.calls[0][0]).toContain('KNAB23CD');

    const bad = res();
    controller.getCampaignLink('<script>', 'Mozilla/5.0 (Windows)', bad);
    expect(bad.send.mock.calls[0][0]).not.toContain('<script>');
  });
});
