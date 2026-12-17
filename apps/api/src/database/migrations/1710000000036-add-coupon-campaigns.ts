import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * WhatsApp campaigns are coupons with kind='campaign': an image, an eligibility
 * rule, an open-code switch and the first send time. coupon_phones records
 * which user a listed number turned into and when (the campaign's "downloads").
 */
export class AddCouponCampaigns1710000000036 implements MigrationInterface {
  name = 'AddCouponCampaigns1710000000036';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "coupons"
        ADD COLUMN IF NOT EXISTS "imageUrl" varchar(500),
        ADD COLUMN IF NOT EXISTS "campaignRule" varchar(20),
        ADD COLUMN IF NOT EXISTS "openCode" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "sentAt" timestamp
    `);
    await queryRunner.query(`
      ALTER TABLE "coupon_phones"
        ADD COLUMN IF NOT EXISTS "userId" uuid,
        ADD COLUMN IF NOT EXISTS "linkedAt" timestamp
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_coupon_phones_phoneHash" ON "coupon_phones" ("phoneHash")`,
    );
    await queryRunner.query(
      `ALTER TABLE "whatsapp_messages" ADD COLUMN IF NOT EXISTS "phoneMasked" varchar(20)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_coupon_phones_phoneHash"`,
    );
    await queryRunner.query(`
      ALTER TABLE "coupon_phones"
        DROP COLUMN IF EXISTS "linkedAt",
        DROP COLUMN IF EXISTS "userId"
    `);
    await queryRunner.query(`
      ALTER TABLE "coupons"
        DROP COLUMN IF EXISTS "sentAt",
        DROP COLUMN IF EXISTS "openCode",
        DROP COLUMN IF EXISTS "campaignRule",
        DROP COLUMN IF EXISTS "imageUrl"
    `);
  }
}
