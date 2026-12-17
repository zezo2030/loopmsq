import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  IsUUID,
  IsArray,
  IsIn,
  Matches,
} from 'class-validator';
import {
  CAMPAIGN_RULES,
  COUPON_AUDIENCES,
  COUPON_KINDS,
  COUPON_PRODUCT_TYPES,
} from '../../../database/entities/coupon.entity';
import type {
  CampaignRule,
  CouponAudience,
  CouponKind,
  CouponProductType,
} from '../../../database/entities/coupon.entity';

export class CreateCouponDto {
  // null/omitted = the coupon applies to every branch. Branch managers cannot
  // create global coupons; the controller pins their own branch instead.
  @IsOptional()
  @IsUUID()
  branchId?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  code: string;

  @IsEnum(['percentage', 'fixed'])
  discountType: 'percentage' | 'fixed';

  // Lower-bounded here; the upper bound for percentages (<= 100) is enforced
  // server-side in CouponsService against the discountType.
  @IsNumber()
  @Min(0)
  discountValue: number;

  // Optional caps. null/undefined = unlimited. Enforced atomically at redeem().
  @IsOptional()
  @IsInt()
  @Min(1)
  usageLimit?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  perUserLimit?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000000)
  maxDiscountAmount?: number;

  @IsOptional()
  @IsDateString()
  startsAt?: string;

  @IsOptional()
  @IsDateString()
  endsAt?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  // Empty/omitted = every product type / every product.
  @IsOptional()
  @IsArray()
  @IsIn(COUPON_PRODUCT_TYPES, { each: true })
  productTypes?: CouponProductType[] | null;

  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  productIds?: string[] | null;

  // Several branches; overrides branchId when non-empty (admins only).
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  branchIds?: string[] | null;

  @IsOptional()
  @IsIn(COUPON_AUDIENCES)
  audience?: CouponAudience;

  @IsOptional()
  @IsUUID()
  targetUserId?: string | null;

  // Phones for audience='phone_list'; stored hashed, never returned.
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(30, { each: true })
  phones?: string[];

  @IsOptional()
  @IsBoolean()
  autoApply?: boolean;

  @IsOptional()
  @IsIn(COUPON_KINDS)
  kind?: CouponKind;

  @IsOptional()
  @IsNumber()
  @Min(0)
  minOrderAmount?: number | null;

  // Campaign fields (kind='campaign').
  @IsOptional()
  @MaxLength(500)
  @Matches(/^(https:\/\/|\/uploads\/)\S+$/, {
    message: 'imageUrl must be an https link or an uploaded image',
  })
  imageUrl?: string | null;

  @IsOptional()
  @IsIn(CAMPAIGN_RULES)
  campaignRule?: CampaignRule | null;

  @IsOptional()
  @IsBoolean()
  openCode?: boolean;
}
