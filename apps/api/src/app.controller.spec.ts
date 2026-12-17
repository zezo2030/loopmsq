import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { AppController } from './app.controller';
import { AppService } from './app.service';

describe('AppController', () => {
  let appController: AppController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService, { provide: ConfigService, useValue: { get: () => undefined } }],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('root', () => {
    it('should return running API message', () => {
      expect(appController.getHello()).toBe('Booking Platform API is running!');
    });
  });

  it('campaign link passes the code to Play, which hands it to a fresh install', () => {
    const redirect = jest.fn();
    const res = { setHeader: jest.fn(), redirect } as any;
    appController.getCampaignLink('KNABC123', 'Mozilla (Linux; Android 14)', res);
    const url = new URL(redirect.mock.calls[0][1]);
    expect(url.searchParams.get('referrer')).toBe('campaign_code=KNABC123');
    appController.getCampaignLink('KNABC123', 'iPhone', res);
    expect(redirect.mock.calls[1][1]).not.toContain('KNABC123');
  });
});
