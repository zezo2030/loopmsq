import {
  Controller,
  Get,
  Headers,
  HttpCode,
  Logger,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import { createHmac, timingSafeEqual } from 'crypto';
import type { Request, Response } from 'express';
import {
  NotificationsService,
  type WhatsAppStatusUpdate,
} from './notifications.service';

type WhatsAppWebhookPayload = {
  entry?: { changes?: { value?: { statuses?: WhatsAppStatusUpdate[] } }[] }[];
};

/**
 * Meta WhatsApp webhook: delivery/read statuses for template messages.
 * Needs WHATSAPP_WEBHOOK_VERIFY_TOKEN (subscription handshake) and
 * WHATSAPP_APP_SECRET (payload signature) on the server.
 */
@ApiExcludeController()
@Controller('webhooks/whatsapp')
export class WhatsAppWebhookController {
  private readonly logger = new Logger(WhatsAppWebhookController.name);

  constructor(
    private readonly config: ConfigService,
    private readonly notifications: NotificationsService,
  ) {}

  @Get()
  verify(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
    @Res() res: Response,
  ) {
    const expected = this.config.get<string>('WHATSAPP_WEBHOOK_VERIFY_TOKEN');
    if (expected && mode === 'subscribe' && token === expected) {
      return res
        .status(200)
        .type('text/plain')
        .send(String(challenge ?? ''));
    }
    return res.sendStatus(403);
  }

  @Post()
  @HttpCode(200)
  async receive(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256') signature?: string,
  ) {
    const secret = this.config.get<string>('WHATSAPP_APP_SECRET');
    if (!secret || !req.rawBody || !signature) {
      throw new UnauthorizedException();
    }
    const expected = Buffer.from(
      'sha256=' +
        createHmac('sha256', secret).update(req.rawBody).digest('hex'),
    );
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new UnauthorizedException();
    }

    const payload = req.body as WhatsAppWebhookPayload | undefined;
    const statuses = (payload?.entry ?? [])
      .flatMap((e) => e?.changes ?? [])
      .flatMap((c) => c?.value?.statuses ?? []);
    try {
      await this.notifications.applyWhatsAppStatuses(statuses);
    } catch (e) {
      // Still answer 200: Meta would otherwise retry the same batch for days.
      this.logger.error(`WhatsApp status update failed: ${String(e)}`);
    }
    return { received: true };
  }
}
