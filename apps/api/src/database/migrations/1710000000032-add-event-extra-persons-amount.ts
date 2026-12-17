import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddEventExtraPersonsAmount1710000000032
  implements MigrationInterface
{
  name = 'AddEventExtraPersonsAmount1710000000032';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "event_requests"
      ADD COLUMN IF NOT EXISTS "extraPersonsAmount" numeric(10,2)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "event_requests" DROP COLUMN IF EXISTS "extraPersonsAmount"
    `);
  }
}
