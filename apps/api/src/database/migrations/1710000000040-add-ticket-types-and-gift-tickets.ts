import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Ticket batches can issue an offer's ticket instead of plain hall entry, and
 * a free-ticket reward gifted to a number is a real ticket with its own QR.
 */
export class AddTicketTypesAndGiftTickets1710000000040
  implements MigrationInterface
{
  name = 'AddTicketTypesAndGiftTickets1710000000040';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "ticket_batches" ADD COLUMN IF NOT EXISTS "offerProductId" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "ticket_batch_recipients" ADD COLUMN IF NOT EXISTS "offerTicketId" uuid`,
    );
    await queryRunner.query(`
      ALTER TABLE "reward_grants"
        ADD COLUMN IF NOT EXISTS "ticketId" uuid,
        ADD COLUMN IF NOT EXISTS "qrTokenHash" varchar(64),
        ADD COLUMN IF NOT EXISTS "recipientUserId" uuid
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_reward_grants_qr" ON "reward_grants" ("qrTokenHash")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_reward_grants_qr"`);
    await queryRunner.query(`
      ALTER TABLE "reward_grants"
        DROP COLUMN IF EXISTS "recipientUserId",
        DROP COLUMN IF EXISTS "qrTokenHash",
        DROP COLUMN IF EXISTS "ticketId"
    `);
    await queryRunner.query(
      `ALTER TABLE "ticket_batch_recipients" DROP COLUMN IF EXISTS "offerTicketId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ticket_batches" DROP COLUMN IF EXISTS "offerProductId"`,
    );
  }
}
