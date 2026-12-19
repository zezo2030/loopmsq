import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../../utils/redis.service';
import { EncryptionService } from '../../utils/encryption.util';
import { UpdateSmsConfigDto } from './dto/update-sms-config.dto';
import { TestWhatsAppTemplateDto } from './dto/test-whatsapp-template.dto';
import type {
  WhatsAppTemplateKey,
  WhatsAppTemplateRef,
} from '../notifications/providers/whatsapp.provider';
import { isValidSaudiPhone } from '../../utils/phone.util';
import { UpdateOtpConfigDto } from './dto/update-otp-config.dto';
import { NotificationsService } from '../notifications/notifications.service';
import {
  DEFAULT_PRIVATE_EVENT_PRICING,
  PrivateEventPricingConfig,
} from '../events/private-event-pricing';

type SmsConfig = {
  enabled: boolean;
  provider: 'whatsapp';
  whatsappAccessToken?: string;
  whatsappPhoneNumberId?: string;
  publicContactWhatsappPhone?: string;
  templates?: Partial<
    Record<WhatsAppTemplateKey, Partial<WhatsAppTemplateRef>>
  >;
};

type OtpConfig = {
  enabled: boolean;
  length: number;
  expirySeconds: number;
  rateTtlSeconds: number;
  rateMaxAttempts: number;
};

type PrivateEventTermsConfig = PrivateEventPricingConfig & {
  terms: string[];
};

type ExpiryRemindersConfig = {
  enabled: boolean;
  subscriptionDays: number;
  ticketDays: number;
};

type AppVersionConfig = {
  enabled: boolean;
  // Master switch for the server-side middleware gate (independent of `enabled`,
  // which drives the client-side /app/version check).
  serverEnforced: boolean;
  // When true, reject native-mobile requests that carry no app-version header
  // (i.e. pre-gate customer builds that predate the version-header feature).
  blockLegacy: boolean;
  minRequiredVersionAndroid: string;
  minRequiredVersionIos: string;
  androidStoreUrl: string;
  iosStoreUrl: string;
  message: string;
};

type PublicAppVersion = {
  minRequiredVersion: string;
  storeUrl: string;
  message: string;
};

type TestGiftTemplatePayload = {
  to: string;
  senderName: string;
  productTitle: string;
  branchName: string;
  claimUrl: string;
};

@Injectable()
export class AdminConfigService {
  private readonly logger = new Logger(AdminConfigService.name);
  private readonly smsKey = 'config:sms';
  private readonly otpKey = 'config:otp';
  private readonly privateEventTermsKey = 'config:private-event-terms';
  private readonly appVersionKey = 'config:app-version';
  private readonly expiryRemindersKey = 'config:expiry-reminders';

  static readonly DEFAULT_APP_VERSION_CONFIG: AppVersionConfig = {
    enabled: false,
    serverEnforced: false,
    blockLegacy: false,
    minRequiredVersionAndroid: '0.0.0',
    minRequiredVersionIos: '0.0.0',
    androidStoreUrl: '',
    iosStoreUrl: '',
    message: '',
  };

  static readonly DEFAULT_PRIVATE_EVENT_TERMS = [
    '\u0639\u062f\u062f \u0627\u0644\u0623\u0641\u0631\u0627\u062f \u0644\u0627 \u064a\u0632\u064a\u062f \u0639\u0646 15 \u0634\u062e\u0635\u0627\u064b.',
    '\u0627\u0644\u0625\u064a\u062c\u0627\u0631 \u0627\u0644\u0623\u0633\u0627\u0633\u064a \u0644\u0644\u0635\u0627\u0644\u0629 200 \u0631\u064a\u0627\u0644.',
    '\u0627\u0644\u0628\u064a\u062a\u0632\u0627 \u062a\u0643\u0641\u064a 3 \u0623\u0634\u062e\u0627\u0635 \u0641\u064a \u0627\u0644\u0645\u0646\u0627\u0633\u0628\u0627\u062a \u0627\u0644\u062e\u0627\u0635\u0629.',
    '\u0644\u0627 \u062a\u0648\u062c\u062f \u0648\u062c\u0628\u0629 \u0628\u0631\u062c\u0631 \u0636\u0645\u0646 \u0625\u0636\u0627\u0641\u0627\u062a \u0627\u0644\u0645\u0646\u0627\u0633\u0628\u0627\u062a \u0627\u0644\u062e\u0627\u0635\u0629.',
    '\u0644\u0627 \u064a\u0645\u0643\u0646 \u062a\u0623\u0643\u064a\u062f \u0627\u0644\u062d\u062c\u0632 \u0625\u0630\u0627 \u0643\u0627\u0646 \u0627\u0644\u0645\u0648\u0639\u062f \u0645\u062d\u062c\u0648\u0632\u0627\u064b \u0645\u0633\u0628\u0642\u0627\u064b.',
    '\u0628\u0639\u062f \u0625\u062a\u0645\u0627\u0645 \u0627\u0644\u062f\u0641\u0639 \u064a\u064f\u0624\u0643\u0651\u064e\u062f \u0627\u0644\u062d\u062c\u0632 \u0641\u0648\u0631\u0627\u064b \u062f\u0648\u0646 \u0627\u0646\u062a\u0638\u0627\u0631 \u0645\u0648\u0627\u0641\u0642\u0629 \u0625\u062f\u0627\u0631\u064a\u0629.',
  ];

  constructor(
    private readonly redis: RedisService,
    private readonly encryption: EncryptionService,
    private readonly notifications: NotificationsService,
  ) {}

  async getSmsConfig(mask = true): Promise<SmsConfig> {
    const cfg = (await this.redis.get(this.smsKey)) as SmsConfig | null;
    if (!cfg) {
      return { enabled: false, provider: 'whatsapp' };
    }
    if (!mask) return cfg;

    const masked: SmsConfig = { ...cfg };
    if (masked.whatsappAccessToken) masked.whatsappAccessToken = '****';
    return masked;
  }

  async updateSmsConfig(dto: UpdateSmsConfigDto): Promise<SmsConfig> {
    const current = ((await this.redis.get(
      this.smsKey,
    )) as SmsConfig | null) || {
      enabled: false,
      provider: 'whatsapp',
    };

    const next: SmsConfig = {
      enabled: current.enabled ?? false,
      provider: 'whatsapp',
      whatsappAccessToken: current.whatsappAccessToken,
      whatsappPhoneNumberId: current.whatsappPhoneNumberId,
      publicContactWhatsappPhone: current.publicContactWhatsappPhone,
      templates: current.templates,
    };

    if (dto.enabled !== undefined) next.enabled = dto.enabled;
    if (dto.provider) next.provider = dto.provider;
    if (dto.whatsappPhoneNumberId !== undefined) {
      next.whatsappPhoneNumberId = dto.whatsappPhoneNumberId;
    }
    if (dto.publicContactWhatsappPhone !== undefined) {
      next.publicContactWhatsappPhone = dto.publicContactWhatsappPhone;
    }
    if (dto.templates) {
      const templates = { ...(current.templates ?? {}) };
      for (const key of ['campaign', 'ticket', 'reward'] as const) {
        const t = dto.templates[key];
        if (t) templates[key] = { ...templates[key], ...t };
      }
      next.templates = templates;
    }
    if (dto.whatsappAccessToken) {
      next.whatsappAccessToken = this.encryption.encrypt(
        dto.whatsappAccessToken,
      );
    }

    await this.redis.set(this.smsKey, next);
    return this.getSmsConfig(true);
  }

  async testSms(to: string, message: string): Promise<{ success: boolean }> {
    if (!to || !message) {
      throw new BadRequestException('to and message required');
    }

    await this.notifications.enqueue({
      type: 'OTP',
      to: { phone: to },
      data: { otp: message },
      channels: ['whatsapp'],
      lang: 'ar',
    });

    return { success: true };
  }

  async testGiftTemplate(
    payload: TestGiftTemplatePayload,
  ): Promise<{ success: boolean }> {
    if (
      !payload.to ||
      !payload.senderName ||
      !payload.productTitle ||
      !payload.branchName ||
      !payload.claimUrl
    ) {
      throw new BadRequestException(
        'to, senderName, productTitle, branchName, and claimUrl are required',
      );
    }

    await this.notifications.enqueue({
      type: 'GIFT_INVITE',
      to: { phone: payload.to },
      data: {
        senderName: payload.senderName,
        productTitle: payload.productTitle,
        branchName: payload.branchName,
        claimUrl: payload.claimUrl,
        deepLinkUrl: payload.claimUrl,
      },
      channels: ['whatsapp'],
      lang: 'ar',
    });

    return { success: true };
  }

  /** Queues one template message (logged as source "test") and returns its log id. */
  async testWhatsAppTemplate(
    dto: TestWhatsAppTemplateDto,
  ): Promise<{ id: string }> {
    if (!isValidSaudiPhone(dto.to)) {
      throw new BadRequestException('Invalid Saudi mobile number');
    }
    const [id] = await this.notifications.queueWhatsAppTemplates({
      source: 'test',
      template: { name: dto.name, lang: dto.lang },
      recipients: [
        {
          phone: dto.to,
          bodyParams: dto.bodyParams,
          headerImageUrl: dto.headerImageUrl,
          buttons: dto.buttons,
        },
      ],
    });
    return { id };
  }

  async getOtpConfig(): Promise<OtpConfig> {
    const cfg = (await this.redis.get(this.otpKey)) as OtpConfig | null;
    return (
      cfg || {
        enabled: true,
        length: 6,
        expirySeconds: 300,
        rateTtlSeconds: 300,
        rateMaxAttempts: 3,
      }
    );
  }

  async updateOtpConfig(dto: UpdateOtpConfigDto): Promise<OtpConfig> {
    const current = await this.getOtpConfig();
    const next: OtpConfig = { ...current };

    if (dto.enabled !== undefined) next.enabled = dto.enabled;
    if (dto.length !== undefined) next.length = dto.length;
    if (dto.expirySeconds !== undefined) next.expirySeconds = dto.expirySeconds;
    if (dto.rateTtlSeconds !== undefined) {
      next.rateTtlSeconds = dto.rateTtlSeconds;
    }
    if (dto.rateMaxAttempts !== undefined) {
      next.rateMaxAttempts = dto.rateMaxAttempts;
    }

    await this.redis.set(this.otpKey, next);
    return next;
  }

  async getPrivateEventTermsConfig(): Promise<PrivateEventTermsConfig> {
    const cfg = (await this.redis.get(
      this.privateEventTermsKey,
    )) as Partial<PrivateEventTermsConfig> | null;
    const terms = this.sanitizeTerms(cfg?.terms);
    const pricing = { ...DEFAULT_PRIVATE_EVENT_PRICING };
    for (const key of Object.keys(
      pricing,
    ) as (keyof PrivateEventPricingConfig)[]) {
      const value = Number(cfg?.[key]);
      if (cfg?.[key] != null && Number.isFinite(value)) pricing[key] = value;
    }

    return {
      ...pricing,
      terms:
        terms.length > 0
          ? terms
          : [...AdminConfigService.DEFAULT_PRIVATE_EVENT_TERMS],
    };
  }

  async updatePrivateEventTermsConfig(
    dto: { terms?: string[] } & Partial<PrivateEventPricingConfig>,
  ): Promise<PrivateEventTermsConfig> {
    const current = await this.getPrivateEventTermsConfig();
    const next: PrivateEventTermsConfig = { ...current };
    if (dto.terms !== undefined) {
      const terms = this.sanitizeTerms(dto.terms);
      if (terms.length === 0) {
        throw new BadRequestException(
          'At least one private event term is required',
        );
      }
      next.terms = terms;
    }
    for (const key of Object.keys(
      DEFAULT_PRIVATE_EVENT_PRICING,
    ) as (keyof PrivateEventPricingConfig)[]) {
      if (dto[key] !== undefined) next[key] = Number(dto[key]);
    }

    await this.redis.set(this.privateEventTermsKey, next);
    return next;
  }

  /** Off until an admin turns it on: it messages every customer near expiry. */
  async getExpiryRemindersConfig(): Promise<ExpiryRemindersConfig> {
    const cfg = (await this.redis.get(
      this.expiryRemindersKey,
    )) as Partial<ExpiryRemindersConfig> | null;
    return { enabled: false, subscriptionDays: 3, ticketDays: 3, ...cfg };
  }

  async updateExpiryRemindersConfig(
    dto: Partial<ExpiryRemindersConfig>,
  ): Promise<ExpiryRemindersConfig> {
    const next = await this.getExpiryRemindersConfig();
    if (dto.enabled !== undefined) next.enabled = dto.enabled;
    if (dto.subscriptionDays !== undefined)
      next.subscriptionDays = dto.subscriptionDays;
    if (dto.ticketDays !== undefined) next.ticketDays = dto.ticketDays;
    await this.redis.set(this.expiryRemindersKey, next);
    return next;
  }

  async getAppVersionConfig(): Promise<AppVersionConfig> {
    const cfg = (await this.redis.get(
      this.appVersionKey,
    )) as AppVersionConfig | null;
    return { ...AdminConfigService.DEFAULT_APP_VERSION_CONFIG, ...(cfg || {}) };
  }

  async updateAppVersionConfig(
    dto: Partial<AppVersionConfig>,
  ): Promise<AppVersionConfig> {
    const current = await this.getAppVersionConfig();
    const next: AppVersionConfig = { ...current };

    if (dto.enabled !== undefined) next.enabled = dto.enabled;
    if (dto.serverEnforced !== undefined)
      next.serverEnforced = dto.serverEnforced;
    if (dto.blockLegacy !== undefined) next.blockLegacy = dto.blockLegacy;
    if (dto.minRequiredVersionAndroid !== undefined) {
      next.minRequiredVersionAndroid = dto.minRequiredVersionAndroid;
    }
    if (dto.minRequiredVersionIos !== undefined) {
      next.minRequiredVersionIos = dto.minRequiredVersionIos;
    }
    if (dto.androidStoreUrl !== undefined) {
      next.androidStoreUrl = dto.androidStoreUrl;
    }
    if (dto.iosStoreUrl !== undefined) next.iosStoreUrl = dto.iosStoreUrl;
    if (dto.message !== undefined) next.message = dto.message;

    await this.redis.set(this.appVersionKey, next);
    return next;
  }

  // Public payload consumed by the mobile app's force-update check.
  async getPublicAppVersion(platform?: string): Promise<PublicAppVersion> {
    const cfg = await this.getAppVersionConfig();
    const isIos = String(platform || '').toLowerCase() === 'ios';

    // When the gate is disabled, report "0.0.0" so no client is ever blocked.
    const minRequiredVersion = cfg.enabled
      ? isIos
        ? cfg.minRequiredVersionIos
        : cfg.minRequiredVersionAndroid
      : '0.0.0';

    return {
      minRequiredVersion: minRequiredVersion || '0.0.0',
      storeUrl: isIos ? cfg.iosStoreUrl : cfg.androidStoreUrl,
      message: cfg.message || '',
    };
  }

  private sanitizeTerms(terms?: string[] | null): string[] {
    if (!Array.isArray(terms)) return [];

    return terms
      .map((term) => String(term ?? '').trim())
      .filter((term) => term.length > 0);
  }
}
