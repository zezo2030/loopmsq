import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Branches an offer's or plan's QR is accepted at (null: its own branch only,
 * ["*"]: every branch), and the headcount that makes a school trip private.
 */
export class AddQrScopeAndExclusiveTrips1710000000041
  implements MigrationInterface
{
  name = 'AddQrScopeAndExclusiveTrips1710000000041';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "offer_products" ADD COLUMN IF NOT EXISTS "qrBranchIds" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "subscription_plans" ADD COLUMN IF NOT EXISTS "qrBranchIds" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "branches" ADD COLUMN IF NOT EXISTS "schoolTripExclusiveStudents" int`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "branches" DROP COLUMN IF EXISTS "schoolTripExclusiveStudents"`,
    );
    await queryRunner.query(
      `ALTER TABLE "subscription_plans" DROP COLUMN IF EXISTS "qrBranchIds"`,
    );
    await queryRunner.query(
      `ALTER TABLE "offer_products" DROP COLUMN IF EXISTS "qrBranchIds"`,
    );
  }
}
