import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { AdminConfigService } from '../admin-config/admin-config.service';
import { NotificationsService } from '../notifications/notifications.service';

type Due = { id: string; userId: string; title: string | null; endsAt: Date };

const DAY_MS = 86_400_000;

/** Key the app opens the right page with. */
const ID_KEY = {
  subscription: 'subscriptionPurchaseId',
  offerTicket: 'offerBookingId',
  ticket: 'bookingId',
} as const;

/**
 * Claims each row by marking it in the same statement that returns it, so a
 * customer is reminded once even if two instances run the job.
 * $1 now, $2 end of the reminder window.
 */
const CLAIM = {
  subscription: `
    UPDATE subscription_purchases sp
       SET metadata = COALESCE(sp.metadata, '{}'::jsonb) || '{"expiryReminded": true}'::jsonb
     WHERE sp.status = 'active' AND sp."paymentStatus" = 'completed'
       AND sp."endsAt" > $1 AND sp."endsAt" <= $2
       AND sp.metadata->>'expiryReminded' IS NULL
    RETURNING sp.id, sp."userId", sp."planSnapshot"->>'title' AS title, sp."endsAt"`,
  offerTicket: `
    UPDATE offer_tickets ot
       SET metadata = ot.metadata || '{"expiryReminded": true}'::jsonb
     WHERE ot.status = 'valid' AND ot.metadata->>'validUntil' IS NOT NULL
       AND (ot.metadata->>'validUntil')::timestamptz > $1::timestamptz
       AND (ot.metadata->>'validUntil')::timestamptz <= $2::timestamptz
       AND ot.metadata->>'expiryReminded' IS NULL
       AND NOT EXISTS (SELECT 1 FROM ticket_batch_recipients r
                        WHERE r."offerTicketId" = ot.id AND r."userId" IS NULL)
    RETURNING ot."offerBookingId" AS id, ot."userId", ot.metadata->>'offerTitle' AS title,
              (ot.metadata->>'validUntil')::timestamptz AS "endsAt"`,
  // Free hall tickets (batches and gifted rewards) keep their last day on the booking.
  ticket: `
    UPDATE bookings b
       SET metadata = (b.metadata::jsonb || '{"expiryReminded": true}'::jsonb)::json
     WHERE b.metadata->>'expiresAt' IS NOT NULL
       AND (b.metadata->>'expiresAt')::timestamptz > $1::timestamptz
       AND (b.metadata->>'expiresAt')::timestamptz <= $2::timestamptz
       AND b.metadata->>'expiryReminded' IS NULL
       AND EXISTS (SELECT 1 FROM tickets t WHERE t."bookingId" = b.id AND t.status = 'valid')
       AND NOT EXISTS (SELECT 1 FROM ticket_batch_recipients r
                        WHERE r."bookingId" = b.id AND r."userId" IS NULL)
       AND NOT EXISTS (SELECT 1 FROM reward_grants g
                        WHERE g."bookingId" = b.id AND g."qrTokenHash" IS NOT NULL
                          AND g."recipientUserId" IS NULL)
    RETURNING b.id, b."userId", NULL AS title,
              (b.metadata->>'expiresAt')::timestamptz AS "endsAt"`,
};

@Injectable()
export class ExpiryRemindersService {
  private readonly logger = new Logger(ExpiryRemindersService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: AdminConfigService,
    private readonly notifications: NotificationsService,
  ) {}

  @Cron('0 10 * * *', { timeZone: 'Asia/Riyadh' })
  async run(): Promise<number> {
    const cfg = await this.config.getExpiryRemindersConfig();
    if (!cfg.enabled) return 0;
    let sent = 0;
    for (const [kind, days] of [
      ['subscription', cfg.subscriptionDays],
      ['offerTicket', cfg.ticketDays],
      ['ticket', cfg.ticketDays],
    ] as const) {
      try {
        const now = new Date();
        const res: unknown = await this.dataSource.query(CLAIM[kind], [
          now,
          new Date(now.getTime() + days * DAY_MS),
        ]);
        // UPDATE ... RETURNING comes back as [rows, affected] from the pg driver.
        for (const row of (res as [Due[], number])[0]) {
          if (await this.remind(kind, row)) sent++;
        }
      } catch (e) {
        this.logger.error(`Expiry reminders (${kind}) failed: ${String(e)}`);
      }
    }
    if (sent) this.logger.log(`Expiry reminders sent: ${sent}`);
    return sent;
  }

  private async remind(kind: keyof typeof CLAIM, row: Due): Promise<boolean> {
    try {
      await this.notifications.enqueue({
        type: 'EXPIRY_REMINDER',
        to: { userId: row.userId },
        data: {
          kind: kind === 'subscription' ? 'subscription' : 'ticket',
          [ID_KEY[kind]]: row.id,
          title: row.title,
          endsOn: new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Riyadh',
          }).format(new Date(row.endsAt)),
        },
        channels: ['push'],
      });
      return true;
    } catch (e) {
      this.logger.warn(`Expiry reminder for ${row.id} failed: ${String(e)}`);
      return false;
    }
  }
}
