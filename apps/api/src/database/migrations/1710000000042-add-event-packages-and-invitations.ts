import { MigrationInterface, QueryRunner } from 'typeorm';

/** Bookable event packages (optionally for every branch) and invitations. */
export class AddEventPackagesAndInvitations1710000000042
  implements MigrationInterface
{
  name = 'AddEventPackagesAndInvitations1710000000042';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "event_packages" ALTER COLUMN "branchId" DROP NOT NULL, ALTER COLUMN "eventType" SET DEFAULT 'all', ADD COLUMN IF NOT EXISTS "includedPersons" int NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "event_requests" ADD COLUMN IF NOT EXISTS "packageSnapshot" jsonb, ADD COLUMN IF NOT EXISTS "invitationToken" varchar(32), ADD COLUMN IF NOT EXISTS "invitation" jsonb`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_event_requests_invitation_token" ON "event_requests" ("invitationToken")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "event_requests" DROP COLUMN IF EXISTS "packageSnapshot", DROP COLUMN IF EXISTS "invitationToken", DROP COLUMN IF EXISTS "invitation"`,
    );
    // branchId stays nullable: packages for every branch have none.
    await queryRunner.query(
      `ALTER TABLE "event_packages" DROP COLUMN IF EXISTS "includedPersons"`,
    );
  }
}
