import { Process, Processor } from '@nestjs/bull';
import { ModuleRef } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import type { Job } from 'bull';
import { Repository } from 'typeorm';
import {
  WhatsAppProvider,
  type WhatsAppTemplateMessage,
} from '../providers/whatsapp.provider';
import { GiftOrdersService } from '../../gift-orders/gift-orders.service';
import { WhatsAppMessage } from '../../../database/entities/whatsapp-message.entity';

/** One template message to one phone; `logId` is its whatsapp_messages row. */
export type WhatsAppTemplateJob = WhatsAppTemplateMessage & { logId: string };

type WhatsAppSendJob =
  | { to: string; otp: string; lang: 'ar' | 'en' }
  | {
      to: string;
      type: 'gift_invite';
      giftOrderId: string;
      data: {
        senderName?: string;
        productTitle: string;
        branchName: string;
        claimUrl?: string;
        deepLinkUrl?: string;
      };
      lang: 'ar' | 'en';
    };

@Processor('notifications_whatsapp')
export class WhatsAppProcessor {
  constructor(
    private readonly whatsappProvider: WhatsAppProvider,
    // Resolved lazily (strict:false) instead of injected, so this module does
    // NOT need to import GiftOrdersModule. That import created a circular
    // module-load chain (notifications -> gift-orders -> payments/coupons/...)
    // which left NotificationsModule undefined for other importers at boot.
    private readonly moduleRef: ModuleRef,
    @InjectRepository(WhatsAppMessage)
    private readonly messageRepo: Repository<WhatsAppMessage>,
  ) {}

  private get giftOrdersService(): GiftOrdersService {
    return this.moduleRef.get(GiftOrdersService, { strict: false });
  }

  @Process('send')
  async handleSend(job: Job<WhatsAppSendJob>): Promise<void> {
    if ('otp' in job.data) {
      const { to, otp, lang } = job.data;
      await this.whatsappProvider.sendOTP(to, otp, lang);
      return;
    }

    const { to, giftOrderId, data, lang } = job.data;
    const result = await this.whatsappProvider.sendGiftInvite(
      to,
      {
        senderName: data.senderName,
        productTitle: data.productTitle,
        branchName: data.branchName,
        claimUrl: data.claimUrl || data.deepLinkUrl || '',
      },
      lang,
    );

    if (!giftOrderId) {
      return;
    }

    if (result.success) {
      await this.giftOrdersService.markGiftInviteSent(giftOrderId, {
        whatsappMessageId: result.messageId ?? null,
      });
      return;
    }

    await this.giftOrdersService.markGiftInviteFailed(
      giftOrderId,
      result.error ?? 'WHATSAPP_SEND_FAILED',
    );
  }

  @Process('template')
  async handleTemplate(job: Job<WhatsAppTemplateJob>): Promise<void> {
    const { logId, ...msg } = job.data;
    const result = await this.whatsappProvider.sendTemplate(msg);
    const attempts = job.attemptsMade + 1;

    if (result.success) {
      await this.messageRepo.update(logId, {
        status: 'sent',
        messageId: result.messageId ?? null,
        error: null,
        attempts,
      });
      return;
    }

    // Each phone is its own job, so a retry resends only this message.
    const willRetry = !!result.transient && attempts < (job.opts.attempts ?? 1);
    await this.messageRepo.update(logId, {
      status: willRetry ? 'queued' : 'failed',
      error: result.error ?? 'WHATSAPP_SEND_FAILED',
      attempts,
    });
    if (willRetry) throw new Error(result.error);
  }
}
