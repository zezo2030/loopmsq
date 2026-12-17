import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Flexible rewards ("buy X, get Y"): admin rules, one grant per paid payment,
 * and payments.metadata carrying the buyer's keep/gift choice.
 */
export class AddRewardRules1710000000039 implements MigrationInterface {
  name = 'AddRewardRules1710000000039';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "metadata" jsonb`,
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "reward_rules" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "name" varchar(150) NOT NULL,
        "isActive" boolean NOT NULL DEFAULT true,
        "branchIds" uuid[],
        "conditionProductType" varchar(20) NOT NULL,
        "conditionProductId" uuid,
        "conditionQuantity" int NOT NULL DEFAULT 1,
        "minAmount" decimal(10,2),
        "rewardType" varchar(20) NOT NULL,
        "rewardValue" decimal(10,2),
        "rewardProductType" varchar(20) NOT NULL,
        "rewardProductId" uuid,
        "ticketHours" int,
        "beneficiary" varchar(10) NOT NULL DEFAULT 'both',
        "validityDays" int NOT NULL DEFAULT 30,
        "perCustomerLimit" int,
        "startsAt" timestamp,
        "endsAt" timestamp,
        "imageUrl" varchar(500),
        "createdBy" uuid,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "reward_grants" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "ruleId" uuid NOT NULL REFERENCES "reward_rules"("id") ON DELETE CASCADE,
        "paymentId" uuid NOT NULL,
        "userId" uuid NOT NULL,
        "choice" varchar(10) NOT NULL,
        "recipientName" varchar(60),
        "recipientPhoneHash" varchar(64),
        "recipientPhoneMasked" varchar(20),
        "message" varchar(200),
        "couponId" uuid,
        "bookingId" uuid,
        "whatsappMessageId" uuid,
        "expiresAt" timestamp NOT NULL,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_reward_grants_payment" UNIQUE ("paymentId")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_reward_grants_rule_user" ON "reward_grants" ("ruleId", "userId")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_reward_grants_recipient" ON "reward_grants" ("recipientPhoneHash")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "reward_grants"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "reward_rules"`);
    await queryRunner.query(
      `ALTER TABLE "payments" DROP COLUMN IF EXISTS "metadata"`,
    );
  }
}
