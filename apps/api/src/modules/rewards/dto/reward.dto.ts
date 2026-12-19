import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { IsSaudiPhone } from '../../../common/validators/is-saudi-phone.validator';
import { COUPON_PRODUCT_TYPES } from '../../../database/entities/coupon.entity';
import type { CouponProductType } from '../../../database/entities/coupon.entity';
import {
  REWARD_BENEFICIARIES,
  REWARD_TYPES,
} from '../../../database/entities/reward-rule.entity';
import type {
  RewardBeneficiary,
  RewardConditionType,
  RewardType,
} from '../../../database/entities/reward-rule.entity';

export class CreateRewardRuleDto {
  @IsString()
  @MaxLength(150)
  name: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  branchIds?: string[] | null;

  @IsIn([...COUPON_PRODUCT_TYPES, 'referral'])
  conditionProductType: RewardConditionType;

  @IsOptional()
  @IsUUID()
  conditionProductId?: string | null;

  @IsInt()
  @Min(1)
  @Max(100)
  conditionQuantity: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  minAmount?: number | null;

  @IsIn(REWARD_TYPES)
  rewardType: RewardType;

  @ValidateIf((o: CreateRewardRuleDto) => o.rewardType !== 'free')
  @IsNumber()
  @Min(0.01)
  rewardValue?: number | null;

  @IsIn(COUPON_PRODUCT_TYPES)
  rewardProductType: CouponProductType;

  @IsOptional()
  @IsUUID()
  rewardProductId?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  ticketHours?: number | null;

  @IsIn(REWARD_BENEFICIARIES)
  beneficiary: RewardBeneficiary;

  @IsInt()
  @Min(1)
  @Max(365)
  validityDays: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  perCustomerLimit?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  totalLimit?: number | null;

  @IsOptional()
  @IsBoolean()
  giftNewUsersOnly?: boolean;

  @IsOptional()
  @IsDateString()
  startsAt?: string | null;

  @IsOptional()
  @IsDateString()
  endsAt?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  imageUrl?: string | null;
}

export class UpdateRewardRuleDto extends PartialType(CreateRewardRuleDto) {}

/** What the buyer is about to pay for, checked before payment. */
export class RewardPreviewDto {
  @IsUUID()
  branchId: string;

  @IsIn(COUPON_PRODUCT_TYPES)
  productType: CouponProductType;

  @IsOptional()
  @IsUUID()
  productId?: string;

  @IsInt()
  @Min(1)
  quantity: number;

  @IsNumber()
  @Min(0)
  amount: number;

  /** The typed gift number, checked when the rule only allows new users. */
  @IsOptional()
  @IsString()
  @IsSaudiPhone()
  giftPhone?: string;
}

/** Public lookup of the rules shown on a branch or product page. */
export class RewardOffersQueryDto {
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @IsIn(COUPON_PRODUCT_TYPES)
  productType?: CouponProductType;

  @IsOptional()
  @IsUUID()
  productId?: string;
}

/** Sent with the payment intent: keep the reward or gift it to a number. */
export class RewardChoiceDto {
  @ApiProperty({ enum: ['keep', 'gift'] })
  @IsIn(['keep', 'gift'])
  choice: 'keep' | 'gift';

  @ApiPropertyOptional()
  @ValidateIf((o: RewardChoiceDto) => o.choice === 'gift')
  @IsString()
  @MaxLength(60)
  name?: string;

  @ApiPropertyOptional({ example: '0501234567' })
  @ValidateIf((o: RewardChoiceDto) => o.choice === 'gift')
  @IsString()
  @IsSaudiPhone()
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  message?: string;
}
