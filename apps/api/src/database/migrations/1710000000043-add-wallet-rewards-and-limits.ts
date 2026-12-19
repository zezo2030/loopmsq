import { MigrationInterface, QueryRunner } from 'typeorm';

/** Wallet-credit rewards, "first N people" and gifts for new users only. */
export class AddWalletRewardsAndLimits1710000000043
  implements MigrationInterface
{
  name = 'AddWalletRewardsAndLimits1710000000043';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "reward_rules" ADD COLUMN IF NOT EXISTS "totalLimit" int, ADD COLUMN IF NOT EXISTS "giftNewUsersOnly" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "reward_grants" ADD COLUMN IF NOT EXISTS "walletAmount" decimal(10,2)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "reward_grants" DROP COLUMN IF EXISTS "walletAmount"`,
    );
    await queryRunner.query(
      `ALTER TABLE "reward_rules" DROP COLUMN IF EXISTS "totalLimit", DROP COLUMN IF EXISTS "giftNewUsersOnly"`,
    );
  }
}
