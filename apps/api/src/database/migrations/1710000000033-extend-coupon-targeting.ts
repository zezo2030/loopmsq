import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Coupon targeting: product scope, multi-branch, audience, auto-apply, kind and
 * minimum order, plus the hashed phone list for audience='phone_list'.
 */
export class ExtendCouponTargeting1710000000033 implements MigrationInterface {
  name = 'ExtendCouponTargeting1710000000033';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "coupons"
        ADD COLUMN IF NOT EXISTS "productTypes" text[],
        ADD COLUMN IF NOT EXISTS "productIds" uuid[],
        ADD COLUMN IF NOT EXISTS "branchIds" uuid[],
        ADD COLUMN IF NOT EXISTS "audience" varchar(20) NOT NULL DEFAULT 'all',
        ADD COLUMN IF NOT EXISTS "targetUserId" uuid,
        ADD COLUMN IF NOT EXISTS "autoApply" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "kind" varchar(20) NOT NULL DEFAULT 'regular',
        ADD COLUMN IF NOT EXISTS "minOrderAmount" numeric(10,2)
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "coupon_phones" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "couponId" uuid NOT NULL,
        "phoneHash" varchar(64) NOT NULL,
        CONSTRAINT "PK_coupon_phones" PRIMARY KEY ("id"),
        CONSTRAINT "FK_coupon_phones_coupon" FOREIGN KEY ("couponId")
          REFERENCES "coupons"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_coupon_phones_coupon_hash" ON "coupon_phones" ("couponId", "phoneHash")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "coupon_phones"`);
    await queryRunner.query(`
      ALTER TABLE "coupons"
        DROP COLUMN IF EXISTS "minOrderAmount",
        DROP COLUMN IF EXISTS "kind",
        DROP COLUMN IF EXISTS "autoApply",
        DROP COLUMN IF EXISTS "targetUserId",
        DROP COLUMN IF EXISTS "audience",
        DROP COLUMN IF EXISTS "branchIds",
        DROP COLUMN IF EXISTS "productIds",
        DROP COLUMN IF EXISTS "productTypes"
    `);
  }
}
