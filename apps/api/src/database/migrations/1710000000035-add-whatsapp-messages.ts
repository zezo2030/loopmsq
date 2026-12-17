import { MigrationInterface, QueryRunner } from 'typeorm';

/** Per-message status log for WhatsApp template sends. */
export class AddWhatsAppMessages1710000000035 implements MigrationInterface {
  name = 'AddWhatsAppMessages1710000000035';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "whatsapp_messages" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "source" varchar(20) NOT NULL,
        "referenceId" varchar(100),
        "phoneHash" varchar(64) NOT NULL,
        "phoneMasked" varchar(20),
        "templateName" varchar(100) NOT NULL,
        "lang" varchar(10) NOT NULL,
        "status" varchar(20) NOT NULL DEFAULT 'queued',
        "attempts" integer NOT NULL DEFAULT 0,
        "error" varchar(500),
        "messageId" varchar(128),
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_whatsapp_messages" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_whatsapp_messages_source_ref" ON "whatsapp_messages" ("source", "referenceId")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_whatsapp_messages_createdAt" ON "whatsapp_messages" ("createdAt")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_whatsapp_messages_messageId" ON "whatsapp_messages" ("messageId") WHERE "messageId" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "whatsapp_messages"`);
  }
}
