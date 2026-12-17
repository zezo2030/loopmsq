import { InjectQueue, Process, Processor } from '@nestjs/bull';
import { Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Job, Queue } from 'bull';
import { In, Repository } from 'typeorm';
import { DeviceToken } from '../../../database/entities/device-token.entity';
import { NotificationSendLog } from '../../../database/entities/notification-send-log.entity';
import { PushProvider, PushSendResult } from '../providers/push.provider';

export type PushJob = {
  tokens: string[];
  title: string;
  body: string;
  data?: Record<string, string>;
  /** notification_send_logs row to record the outcome on. */
  logId?: string;
  attempt?: number;
};

export const PUSH_MAX_ATTEMPTS = 3;

@Processor('notifications_push')
export class PushProcessor {
  private readonly logger = new Logger(PushProcessor.name);

  constructor(
    private readonly push: PushProvider,
    @InjectRepository(DeviceToken)
    private readonly tokenRepo: Repository<DeviceToken>,
    @InjectRepository(NotificationSendLog)
    private readonly logRepo: Repository<NotificationSendLog>,
    @InjectQueue('notifications_push') private readonly pushQueue: Queue,
  ) {}

  @Process('send')
  async handleSend(job: Job<PushJob>): Promise<void> {
    const { tokens, title, body, data, logId } = job.data;
    const attempt = job.data.attempt ?? 1;
    const result = await this.push.sendToTokens(tokens, title, body, data);

    // Drop tokens of uninstalled apps so broadcasts keep shrinking instead of
    // failing against the same dead devices forever.
    if (result.invalidTokens.length) {
      try {
        await this.tokenRepo.delete({ token: In(result.invalidTokens) });
        this.logger.log(
          `[PUSH] Removed ${result.invalidTokens.length} dead device tokens`,
        );
      } catch (e) {
        this.logger.warn(
          `[PUSH] Failed to remove dead device tokens: ${(e as Error)?.message}`,
        );
      }
    }

    // Resend only the tokens that failed transiently, never the whole list.
    let retrying = false;
    if (result.retryTokens.length && attempt < PUSH_MAX_ATTEMPTS) {
      try {
        await this.pushQueue.add(
          'send',
          { ...job.data, tokens: result.retryTokens, attempt: attempt + 1 },
          {
            attempts: 1,
            delay: 5000 * 2 ** attempt,
            removeOnComplete: true,
          },
        );
        retrying = true;
      } catch (e) {
        this.logger.warn(
          `[PUSH] Could not schedule retry: ${(e as Error)?.message}`,
        );
      }
    }

    if (logId) await this.recordResult(logId, result, retrying);
  }

  private async recordResult(
    logId: string,
    r: PushSendResult,
    retrying: boolean,
  ): Promise<void> {
    // Tokens queued for retry are not failures yet; the retry job counts them.
    const failed = r.failureCount - (retrying ? r.retryTokens.length : 0);
    try {
      // SET expressions read the pre-update row, so the CASE sees old + delta.
      await this.logRepo.query(
        `UPDATE "notification_send_logs" SET
           "successCount" = "successCount" + $1,
           "failureCount" = "failureCount" + $2,
           "lastError" = COALESCE($3, "lastError"),
           "status" = CASE
             WHEN $4 THEN 'retrying'
             WHEN "failureCount" + $2 = 0 AND "successCount" + $1 > 0 THEN 'sent'
             WHEN "successCount" + $1 = 0 THEN 'failed'
             ELSE 'partial' END,
           "updatedAt" = now()
         WHERE "id" = $5`,
        [r.successCount, failed, r.lastError ?? null, retrying, logId],
      );
    } catch (e) {
      this.logger.warn(
        `[PUSH] Failed to record send log ${logId}: ${(e as Error)?.message}`,
      );
    }
  }
}
