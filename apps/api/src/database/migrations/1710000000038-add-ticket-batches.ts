import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Bulk free tickets from an Excel list: one batch, one recipient row per phone.
 * A recipient keeps only the hash of its public ticket token (the QR in the
 * WhatsApp message), and the phone hash used to hand the ticket to whoever
 * registers with that number later.
 */
export class AddTicketBatches1710000000038 implements MigrationInterface {
  name = 'AddTicketBatches1710000000038';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ticket_batches" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "name" varchar(150) NOT NULL,
        "branchId" uuid NOT NULL REFERENCES "branches"("id"),
        "durationHours" int NOT NULL,
        "expiresAt" timestamp,
        "status" varchar(20) NOT NULL DEFAULT 'processing',
        "total" int NOT NULL DEFAULT 0,
        "createdBy" uuid NOT NULL,
        "completedAt" timestamp,
        "createdAt" timestamp NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ticket_batch_recipients" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "batchId" uuid NOT NULL REFERENCES "ticket_batches"("id") ON DELETE CASCADE,
        "name" varchar(100),
        "phone" text NOT NULL,
        "phoneHash" varchar(64) NOT NULL,
        "phoneMasked" varchar(20) NOT NULL,
        "status" varchar(20) NOT NULL DEFAULT 'pending',
        "error" varchar(500),
        "userId" uuid,
        "linkedAt" timestamp,
        "bookingId" uuid,
        "ticketId" uuid,
        "qrTokenHash" varchar(64),
        "whatsappMessageId" uuid,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_ticket_batch_recipients_batch_phone" UNIQUE ("batchId", "phoneHash")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_ticket_batch_recipients_qr" ON "ticket_batch_recipients" ("qrTokenHash")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_ticket_batch_recipients_phoneHash" ON "ticket_batch_recipients" ("phoneHash")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "ticket_batch_recipients"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "ticket_batches"`);
  }
}
