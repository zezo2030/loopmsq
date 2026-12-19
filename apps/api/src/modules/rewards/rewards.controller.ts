import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles, UserRole } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import {
  CreateRewardRuleDto,
  RewardOffersQueryDto,
  RewardPreviewDto,
  UpdateRewardRuleDto,
} from './dto/reward.dto';
import { RewardsService } from './rewards.service';

@ApiTags('admin/rewards')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('admin/rewards')
export class RewardsAdminController {
  constructor(private readonly service: RewardsService) {}

  @Get()
  list() {
    return this.service.list();
  }

  @Post()
  create(
    @CurrentUser() user: { id: string },
    @Body() dto: CreateRewardRuleDto,
  ) {
    return this.service.create(user.id, dto);
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRewardRuleDto,
  ) {
    return this.service.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(id);
  }

  @Get(':id/grants')
  grants(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.grantsOf(id);
  }
}

@ApiTags('rewards')
@Controller('rewards')
export class RewardsController {
  constructor(private readonly service: RewardsService) {}

  /** Public: the active rules for a branch/product, described for the app. */
  @Get('offers')
  offers(@Query() query: RewardOffersQueryDto) {
    return this.service.offers(query);
  }

  /** Before paying: the reward this purchase would earn, or null. */
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @Post('preview')
  preview(@CurrentUser() user: { id: string }, @Body() dto: RewardPreviewDto) {
    return this.service.preview(user.id, dto);
  }

  /** Referral goals with how many new customers this user has brought so far. */
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @Get('referral-goals')
  referralGoals(@CurrentUser() user: { id: string }) {
    return this.service.referralGoals(user.id);
  }

  /** The rewards wallet: kept rewards and gifts received on this number. */
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @Get('mine')
  mine(@CurrentUser() user: { id: string }) {
    return this.service.mine(user.id);
  }
}
