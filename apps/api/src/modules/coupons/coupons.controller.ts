import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
  Query,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CouponsService } from './coupons.service';
import { Roles, UserRole } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { User } from '../../database/entities/user.entity';
import { CreateCouponDto } from './dto/create-coupon.dto';
import { UpdateCouponDto } from './dto/update-coupon.dto';
import { AuthGuard } from '@nestjs/passport';
import { RolesGuard } from '../../common/guards/roles.guard';
import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt.guard';
import type { CouponProductType } from '../../database/entities/coupon.entity';

@ApiTags('admin/coupons')
@Controller()
export class CouponsController {
  constructor(private readonly coupons: CouponsService) {}

  /**
   * Branch managers may only touch coupons that belong to their own branch.
   * Global coupons (branchId = null) are admin-owned even though they show up
   * in every branch's listing.
   */
  private async assertCanManage(id: string, me: User) {
    if (!me?.roles?.includes(UserRole.BRANCH_MANAGER)) return;
    if (!me.branchId) throw new ForbiddenException('No branch assigned');
    const coupon = await this.coupons.findOne(id);
    if (!coupon) throw new NotFoundException('Coupon not found');
    if (coupon.branchId !== me.branchId) {
      throw new ForbiddenException(
        coupon.branchId
          ? 'Not allowed for other branches'
          : 'Coupons for all branches can only be managed by an admin',
      );
    }
  }

  // Admin CRUD
  @Get('admin/coupons')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.STAFF, UserRole.BRANCH_MANAGER)
  @ApiBearerAuth()
  list(@Query('branchId') branchId?: string, @CurrentUser() me?: User) {
    if (me?.roles?.includes(UserRole.BRANCH_MANAGER)) {
      const enforcedBranchId = me.branchId;
      if (!enforcedBranchId) throw new ForbiddenException('No branch assigned');
      return this.coupons.list({ branchId: enforcedBranchId });
    }
    return this.coupons.list(branchId ? { branchId } : undefined);
  }

  @Post('admin/coupons')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.BRANCH_MANAGER)
  @ApiBearerAuth()
  create(@Body() body: CreateCouponDto, @CurrentUser() me: User) {
    if (me?.roles?.includes(UserRole.BRANCH_MANAGER)) {
      if (!me.branchId) throw new ForbiddenException('No branch assigned');
      if (body.branchId && body.branchId !== me.branchId) {
        throw new ForbiddenException('Not allowed for other branches');
      }
      body.branchId = me.branchId;
      body.branchIds = [me.branchId];
    }
    return this.coupons.create({
      ...body,
      startsAt: body.startsAt ? new Date(body.startsAt) : null,
      endsAt: body.endsAt ? new Date(body.endsAt) : null,
    });
  }

  @Patch('admin/coupons/:id')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.BRANCH_MANAGER)
  @ApiBearerAuth()
  async update(
    @Param('id') id: string,
    @Body() body: UpdateCouponDto,
    @CurrentUser() me: User,
  ) {
    await this.assertCanManage(id, me);
    if (me?.roles?.includes(UserRole.BRANCH_MANAGER)) {
      body.branchId = me.branchId;
      body.branchIds = me.branchId ? [me.branchId] : null;
    }
    return this.coupons.update(id, {
      ...body,
      startsAt: body.startsAt ? new Date(body.startsAt) : null,
      endsAt: body.endsAt ? new Date(body.endsAt) : null,
    });
  }

  @Delete('admin/coupons/:id')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.BRANCH_MANAGER)
  @ApiBearerAuth()
  async remove(@Param('id') id: string, @CurrentUser() me: User) {
    await this.assertCanManage(id, me);
    return this.coupons.remove(id);
  }

  // Public preview. Signed-in callers also get per-user and audience checks.
  @Post('coupons/preview')
  @HttpCode(HttpStatus.OK)
  @UseGuards(OptionalJwtAuthGuard)
  preview(
    @Body()
    body: {
      code: string;
      amount: number;
      branchId?: string;
      hallId?: string | null;
      productType?: CouponProductType;
      productId?: string;
    },
    @CurrentUser() me?: User | null,
  ) {
    return this.coupons.preview(body.code, body.amount, {
      branchId: body.branchId,
      hallId: null, // No longer used
      userId: me?.id,
      productType: body.productType,
      productId: body.productId,
    });
  }

  // Best auto-apply discount for a purchase; a visitor counts as a new customer.
  @Get('coupons/applicable')
  @UseGuards(OptionalJwtAuthGuard)
  applicable(
    @Query('branchId') branchId?: string,
    @Query('productType') productType?: CouponProductType,
    @Query('productId') productId?: string,
    @Query('amount') amount?: string,
    @CurrentUser() me?: User | null,
  ) {
    const parsed = amount != null && amount !== '' ? Number(amount) : undefined;
    return this.coupons.applicable({
      branchId,
      productType,
      productId,
      userId: me?.id,
      amount: Number.isFinite(parsed) ? parsed : undefined,
    });
  }
}
