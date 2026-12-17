import { ForbiddenException } from '@nestjs/common';
import { OfferAdminController } from './offer.controller';
import { HomeAdminService } from './home-admin.service';
import { UserRole } from '../../common/decorators/roles.decorator';
import { User } from '../../database/entities/user.entity';

const OWN = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

describe('OfferAdminController.create', () => {
  const manager = {
    roles: [UserRole.BRANCH_MANAGER],
    branchId: OWN,
  } as unknown as User;

  function setup() {
    const svc = { createOffer: jest.fn((b: unknown) => Promise.resolve(b)) };
    const controller = new OfferAdminController(
      svc as unknown as HomeAdminService,
    );
    return { svc, controller };
  }

  it('forbids a branch manager from sending branchIds with another branch', () => {
    const { svc, controller } = setup();

    expect(() =>
      controller.create({ title: 't', branchIds: [OWN, OTHER] }, manager),
    ).toThrow(ForbiddenException);
    expect(svc.createOffer).not.toHaveBeenCalled();
  });

  it('reduces a branch manager request with only their branch to a single branchId', async () => {
    const { svc, controller } = setup();

    await controller.create({ title: 't', branchIds: [OWN] }, manager);

    expect(svc.createOffer).toHaveBeenCalledWith({ title: 't', branchId: OWN });
  });
});
