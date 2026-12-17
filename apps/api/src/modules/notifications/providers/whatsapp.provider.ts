import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';
import { RedisService } from '../../../utils/redis.service';
import { EncryptionService } from '../../../utils/encryption.util';

export type WhatsAppTemplateKey = 'campaign' | 'ticket' | 'reward';
export type WhatsAppTemplateRef = { name: string; lang: string };

export const DEFAULT_WHATSAPP_TEMPLATES: Record<
  WhatsAppTemplateKey,
  WhatsAppTemplateRef
> = {
  campaign: { name: 'kinetic_app_campaign', lang: 'ar' },
  ticket: { name: 'kinetic_free_ticket', lang: 'ar' },
  reward: { name: 'kinetic_reward_gift', lang: 'ar' },
};

/** A template button parameter; `index` is the button's position in the approved template. */
export type WhatsAppTemplateButton = {
  type: 'url' | 'copy_code';
  index: number;
  value: string;
};

export type WhatsAppTemplateMessage = {
  phone: string;
  name: string;
  lang: string;
  bodyParams?: string[];
  headerImageUrl?: string;
  buttons?: WhatsAppTemplateButton[];
};

export type WhatsAppSendResult = {
  success: boolean;
  messageId?: string;
  error?: string;
  /** Worth retrying later (network, rate limit, Meta outage). */
  transient?: boolean;
};

// Meta error codes that clear up on their own: throttling and temporary outages.
const TRANSIENT_WHATSAPP_CODES = new Set([
  1, 2, 4, 80007, 130429, 131000, 131016, 131056, 133004,
]);

@Injectable()
export class WhatsAppProvider {
  private readonly logger = new Logger(WhatsAppProvider.name);
  private http: AxiosInstance | null = null;
  private accessToken: string | undefined;
  private phoneNumberId: string | undefined;
  private lastConfigHash: string | null = null;

  constructor(
    private readonly configService: ConfigService,
    private readonly redis: RedisService,
    private readonly encryption: EncryptionService,
  ) {}

  private async resolveConfig(): Promise<{
    accessToken?: string;
    phoneNumberId?: string;
  }> {
    // Primary source: environment variables
    const envAccessToken = this.configService.get<string>(
      'WHATSAPP_ACCESS_TOKEN',
    );
    const envPhoneNumberId = this.configService.get<string>(
      'WHATSAPP_PHONE_NUMBER_ID',
    );
    if (envAccessToken && envPhoneNumberId) {
      return { accessToken: envAccessToken, phoneNumberId: envPhoneNumberId };
    }

    // Fallback: admin configuration stored in Redis
    try {
      const cfg = (await this.redis.get('config:sms')) as {
        enabled?: boolean;
        provider?: string;
        whatsappAccessToken?: string;
        whatsappPhoneNumberId?: string;
      } | null;
      if (!cfg || cfg.enabled === false || cfg.provider !== 'whatsapp') {
        return {};
      }

      let accessToken = cfg.whatsappAccessToken;
      if (accessToken) {
        try {
          accessToken = this.encryption.decrypt(accessToken);
        } catch {
          // Keep plaintext values for backward compatibility.
        }
      }

      return {
        accessToken,
        phoneNumberId: cfg.whatsappPhoneNumberId,
      };
    } catch (e) {
      this.logger.warn(
        `Failed to read WhatsApp config from Redis: ${String(e)}`,
      );
      return {};
    }
  }

  /**
   * WHATSAPP_ALLOWED_PHONES (comma separated) limits sending to those numbers.
   * The demo server holds a copy of real customers: it must only message testers.
   */
  private restrictToTestPhones(http: AxiosInstance) {
    const raw = this.configService.get<string>('WHATSAPP_ALLOWED_PHONES');
    if (!raw?.trim()) return;
    const digits = (v: unknown) => {
      const d = String(v ?? '').replace(/\D/g, '');
      return /^05\d{8}$/.test(d) ? `966${d.slice(1)}` : d;
    };
    const allowed = new Set(raw.split(',').map(digits).filter(Boolean));
    const post = http.post.bind(http);
    http.post = ((url: string, data?: { to?: unknown }, cfg?: unknown) => {
      const to = digits(data?.to);
      if (allowed.has(to)) return post(url, data, cfg as never);
      this.logger.warn(`WhatsApp to ${to.slice(0, 5)}*** blocked: not a test number`);
      return Promise.reject(new Error('WHATSAPP_NOT_ALLOWED'));
    }) as AxiosInstance['post'];
  }

  private async loadConfig(): Promise<void> {
    try {
      const { accessToken, phoneNumberId } = await this.resolveConfig();

      const hash = [accessToken || '', phoneNumberId || ''].join('|');
      if (this.lastConfigHash !== hash) {
        this.lastConfigHash = hash;
        if (accessToken && phoneNumberId) {
          this.http = axios.create({
            baseURL: `https://graph.facebook.com/v18.0/${phoneNumberId}`,
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            timeout: 15000,
          });
          this.restrictToTestPhones(this.http);
          this.accessToken = accessToken;
          this.phoneNumberId = phoneNumberId;
          this.logger.log('WhatsApp provider configured successfully');
        } else {
          this.http = null;
          this.accessToken = undefined;
          this.phoneNumberId = undefined;
          this.logger.warn(
            'WhatsApp not configured - missing required environment variables',
          );
        }
      }
    } catch (e) {
      this.logger.warn(`Failed to load WhatsApp config: ${String(e)}`);
    }
  }

  private getTemplateName(): string {
    return (
      this.configService.get<string>('WHATSAPP_OTP_TEMPLATE_NAME') ||
      'ver_number'
    );
  }

  private getGiftTemplateName(): string {
    return (
      this.configService.get<string>('WHATSAPP_GIFT_TEMPLATE_NAME') ||
      'send_giff'
    );
  }

  private getForcedTemplateLanguage(): string | null {
    const forced = this.configService.get<string>('WHATSAPP_OTP_LANGUAGE');
    if (!forced) return null;
    const normalized = forced.trim();
    return normalized.length > 0 ? normalized : null;
  }

  private getGiftTemplateLanguageCandidates(lang: 'ar' | 'en'): string[] {
    const forced = this.configService.get<string>('WHATSAPP_GIFT_LANGUAGE');
    const normalized = forced?.trim();
    if (normalized) {
      // Meta locale codes: `en_US` alone used to mean a single candidate and no retries.
      if (normalized === 'en') {
        return ['en_US', 'en', 'en_GB'];
      }
      if (/^en_/i.test(normalized)) {
        return Array.from(new Set([normalized, 'en_US', 'en', 'en_GB']));
      }
      if (normalized === 'ar') {
        return ['ar', 'ar_SA', 'ar_EG'];
      }
      if (/^ar_/i.test(normalized)) {
        return Array.from(new Set([normalized, 'ar', 'ar_SA', 'ar_EG']));
      }
      return [normalized];
    }

    return this.getLanguageCandidates(lang);
  }

  private getLanguageCandidates(lang: 'ar' | 'en'): string[] {
    const forced = this.getForcedTemplateLanguage();
    if (forced) {
      // Force a specific template language from env (recommended for single-language templates).
      return [forced];
    }

    const preferred =
      lang === 'ar' ? ['ar', 'ar_SA', 'ar_EG'] : ['en_US', 'en', 'en_GB'];
    // Cross-language fallback if preferred language translation is unavailable.
    const fallback =
      lang === 'ar' ? ['en_US', 'en', 'en_GB'] : ['ar', 'ar_SA', 'ar_EG'];
    return Array.from(new Set([...preferred, ...fallback]));
  }

  async sendOTP(
    to: string,
    otp: string,
    lang: 'ar' | 'en' = 'ar',
  ): Promise<void> {
    await this.loadConfig();

    if (!this.http || !this.phoneNumberId) {
      this.logger.warn('WhatsApp not configured, skipping OTP send');
      return;
    }

    // Clean phone number by removing the leading + and any whitespace.
    const cleanPhone = to.replace(/^\+/, '').replace(/\s/g, '');
    const templateName = this.getTemplateName();
    const languageCandidates = this.getLanguageCandidates(lang);

    for (const languageCode of languageCandidates) {
      try {
        await this.http.post('/messages', {
          messaging_product: 'whatsapp',
          to: cleanPhone,
          type: 'template',
          template: {
            name: templateName,
            language: {
              code: languageCode,
            },
            components: [
              {
                type: 'body',
                parameters: [
                  {
                    type: 'text',
                    text: otp,
                  },
                ],
              },
              {
                type: 'button',
                sub_type: 'url',
                index: '0',
                parameters: [
                  {
                    type: 'text',
                    text: otp,
                  },
                ],
              },
            ],
          },
        });

        this.logger.log(
          `WhatsApp OTP sent to ${to} using template "${templateName}" and language "${languageCode}"`,
        );
        return;
      } catch (e: any) {
        const errorMessage = e.response?.data?.error?.message || String(e);
        const errorCode = e.response?.data?.error?.code;
        const isRetryable =
          errorCode === 132001 || // missing translation
          errorCode === 132005 || // template not found
          errorCode === 132015; // template paused

        if (
          isRetryable &&
          languageCandidates.indexOf(languageCode) <
            languageCandidates.length - 1
        ) {
          this.logger.warn(
            `Template "${templateName}" is not available for language "${languageCode}". Trying fallback language...`,
          );
          continue;
        }

        this.logger.error(
          `WhatsApp send failed: ${errorMessage} (Code: ${errorCode}) - tried languages: [${languageCandidates.join(', ')}]`,
        );
        return;
      }
    }

    this.logger.error(
      `WhatsApp send failed: template "${templateName}" exhausted all language candidates [${languageCandidates.join(', ')}] for preferred language "${lang}"`,
    );
    // Do not throw to avoid breaking auth flow when WhatsApp fails.
  }

  async sendGiftInvite(
    to: string,
    payload: {
      senderName?: string;
      productTitle: string;
      branchName: string;
      claimUrl: string;
    },
    lang: 'ar' | 'en' = 'ar',
  ): Promise<{ success: boolean; messageId?: string; error?: string }> {
    await this.loadConfig();

    if (!this.http || !this.phoneNumberId) {
      this.logger.warn('WhatsApp not configured, skipping gift invite send');
      return { success: false, error: 'WHATSAPP_NOT_CONFIGURED' };
    }

    const cleanPhone = to.replace(/^\+/, '').replace(/\s/g, '');
    const templateName = this.getGiftTemplateName();
    const languageCandidates = this.getGiftTemplateLanguageCandidates(lang);
    const fallbackSenderName =
      lang === 'ar'
        ? '\u0623\u062d\u062f \u0623\u062d\u0628\u0627\u0626\u0643'
        : 'A loved one';

    for (const languageCode of languageCandidates) {
      const templatePayload = {
        messaging_product: 'whatsapp',
        to: cleanPhone,
        type: 'template',
        template: {
          name: templateName,
          language: { code: languageCode },
          components: [
            {
              type: 'body',
              parameters: [
                {
                  type: 'text',
                  text: payload.senderName || fallbackSenderName,
                },
                { type: 'text', text: payload.productTitle },
                { type: 'text', text: payload.branchName },
                { type: 'text', text: payload.claimUrl },
              ],
            },
          ],
        },
      };
      try {
        const response = await this.http.post('/messages', templatePayload);

        const messageId = response.data?.messages?.[0]?.id;
        this.logger.log(
          `WhatsApp gift invite sent to ${to} using template "${templateName}" and language "${languageCode}"`,
        );
        return { success: true, messageId };
      } catch (e: any) {
        const errorMessage = e.response?.data?.error?.message || String(e);
        const errorCode = e.response?.data?.error?.code;
        const errorDetails = e.response?.data?.error?.error_data?.details;
        const isRetryable =
          errorCode === 132001 || // missing translation
          errorCode === 132005 || // template not found
          errorCode === 132015 || // template paused
          errorCode === 132012; // parameter format does not match template (try next locale / structure)

        this.logger.warn(
          `Gift template "${templateName}" send failed for language "${languageCode}" (code ${errorCode})${errorDetails ? ` details: ${errorDetails}` : ''}. Payload components: ${JSON.stringify({ languageCode, components: templatePayload.template.components })}`,
        );

        if (
          isRetryable &&
          languageCandidates.indexOf(languageCode) <
            languageCandidates.length - 1
        ) {
          this.logger.warn(`Trying fallback language...`);
          continue;
        }

        this.logger.error(
          `WhatsApp gift invite failed: ${errorMessage} (Code: ${errorCode})${errorDetails ? ` details: ${errorDetails}` : ''} - tried languages: [${languageCandidates.join(', ')}]`,
        );
        return { success: false, error: errorMessage };
      }
    }

    return {
      success: false,
      error: `Template "${templateName}" exhausted all language candidates`,
    };
  }

  /** Template names/languages from the admin WhatsApp settings, with built-in defaults. */
  async getTemplateSettings(): Promise<
    Record<WhatsAppTemplateKey, WhatsAppTemplateRef>
  > {
    let saved: Partial<
      Record<WhatsAppTemplateKey, Partial<WhatsAppTemplateRef>>
    > = {};
    try {
      const cfg = (await this.redis.get('config:sms')) as {
        templates?: typeof saved;
      } | null;
      saved = cfg?.templates ?? {};
    } catch (e) {
      this.logger.warn(`Failed to read WhatsApp templates: ${String(e)}`);
    }
    const out = {} as Record<WhatsAppTemplateKey, WhatsAppTemplateRef>;
    for (const key of Object.keys(
      DEFAULT_WHATSAPP_TEMPLATES,
    ) as WhatsAppTemplateKey[]) {
      out[key] = {
        name: saved[key]?.name?.trim() || DEFAULT_WHATSAPP_TEMPLATES[key].name,
        lang: saved[key]?.lang?.trim() || DEFAULT_WHATSAPP_TEMPLATES[key].lang,
      };
    }
    return out;
  }

  /** Sends any approved template in exactly the given language; never throws. */
  async sendTemplate(
    msg: WhatsAppTemplateMessage,
  ): Promise<WhatsAppSendResult> {
    await this.loadConfig();
    if (!this.http || !this.phoneNumberId) {
      return { success: false, error: 'WHATSAPP_NOT_CONFIGURED' };
    }

    const components: Record<string, unknown>[] = [];
    if (msg.headerImageUrl) {
      components.push({
        type: 'header',
        parameters: [{ type: 'image', image: { link: msg.headerImageUrl } }],
      });
    }
    if (msg.bodyParams?.length) {
      components.push({
        type: 'body',
        parameters: msg.bodyParams.map((text) => ({ type: 'text', text })),
      });
    }
    for (const b of msg.buttons ?? []) {
      components.push({
        type: 'button',
        sub_type: b.type,
        index: String(b.index),
        parameters: [
          b.type === 'copy_code'
            ? { type: 'coupon_code', coupon_code: b.value }
            : { type: 'text', text: b.value },
        ],
      });
    }

    try {
      const response = await this.http.post<{
        messages?: { id: string }[];
      }>('/messages', {
        messaging_product: 'whatsapp',
        to: msg.phone.replace(/\D/g, ''),
        type: 'template',
        template: {
          name: msg.name,
          language: { code: msg.lang },
          ...(components.length ? { components } : {}),
        },
      });
      return { success: true, messageId: response.data?.messages?.[0]?.id };
    } catch (caught: unknown) {
      const e = caught as {
        message?: string;
        response?: {
          status?: number;
          data?: {
            error?: {
              code?: number;
              message?: string;
              error_data?: { details?: string };
            };
          };
        };
      };
      const err = e.response?.data?.error;
      const status = e.response?.status;
      const code = err?.code;
      const details = err?.error_data?.details;
      const error = [
        code ? `(${code})` : null,
        err?.message || e?.message || String(caught),
        details,
      ]
        .filter(Boolean)
        .join(' ')
        .slice(0, 500);
      const transient =
        !e.response ||
        (status !== undefined && status >= 500) ||
        (code !== undefined && TRANSIENT_WHATSAPP_CODES.has(code));
      this.logger.warn(
        `WhatsApp template "${msg.name}" (${msg.lang}) failed: ${error}`,
      );
      return { success: false, error, transient };
    }
  }
}
