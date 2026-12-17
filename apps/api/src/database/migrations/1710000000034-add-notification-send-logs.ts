import { MigrationInterface, QueryRunner } from 'typeorm';

/** Admin push sends with their per-send success/failure counts. */
export class AddNotificationSendLogs1710000000034
  implements MigrationInterface
{
  name = 'AddNotificationSendLogs1710000000034';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "notification_send_logs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "title" varchar(255) NOT NULL,
        "body" text NOT NULL,
        "target" varchar(20) NOT NULL,
        "branchId" uuid,
        "userIds" uuid[],
        "recipientCount" integer NOT NULL DEFAULT 0,
        "deviceCount" integer NOT NULL DEFAULT 0,
        "successCount" integer NOT NULL DEFAULT 0,
        "failureCount" integer NOT NULL DEFAULT 0,
        "status" varchar(20) NOT NULL DEFAULT 'queued',
        "lastError" varchar(500),
        "createdBy" uuid,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_notification_send_logs" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_notification_send_logs_createdAt" ON "notification_send_logs" ("createdAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "notification_send_logs"`);
  }
}
