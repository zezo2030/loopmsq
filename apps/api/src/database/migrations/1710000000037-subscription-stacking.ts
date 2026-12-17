import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lets a plan be bought while the same holder still has an active subscription
 * in that branch: the new one waits as `scheduled` (no dates yet) and starts
 * when the active one ends, runs out, or its own QR is scanned.
 */
export class SubscriptionStacking1710000000037 implements MigrationInterface {
  name = 'SubscriptionStacking1710000000037';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TYPE "subscription_purchases_status_enum" ADD VALUE 'scheduled';
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$;
    `);
    await queryRunner.query(
      `ALTER TABLE "subscription_purchases" ALTER COLUMN "startedAt" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "subscription_plans" ADD COLUMN IF NOT EXISTS "allowStacking" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "subscription_plans" DROP COLUMN IF EXISTS "allowStacking"`,
    );
    // Enum values cannot be dropped; park leftover scheduled rows as cancelled.
    await queryRunner.query(
      `UPDATE "subscription_purchases" SET "status" = 'cancelled', "startedAt" = COALESCE("startedAt", "createdAt") WHERE "status" = 'scheduled'`,
    );
    await queryRunner.query(
      `ALTER TABLE "subscription_purchases" ALTER COLUMN "startedAt" SET NOT NULL`,
    );
  }
}
