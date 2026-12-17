import { OmitType } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { CreateCouponDto } from './create-coupon.dto';

/** A campaign is a coupon whose code the server generates and whose audience is its phone list. */
export class CreateCampaignDto extends OmitType(CreateCouponDto, [
  'code',
  'kind',
  'audience',
  'autoApply',
  'targetUserId',
  'phones',
  'branchId',
] as const) {}

export const CAMPAIGN_AUDIENCE_SOURCES = [
  'upload',
  'branch_customers',
] as const;
export const CAMPAIGN_TEMPLATES = ['campaign', 'offer'] as const;

export class SendCampaignDto {
  // upload = the phones below; branch_customers = customers of the campaign's
  // branches who have no app installed (no registered device).
  @IsIn(CAMPAIGN_AUDIENCE_SOURCES)
  audience: (typeof CAMPAIGN_AUDIENCE_SOURCES)[number];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50000)
  @IsString({ each: true })
  @MaxLength(30, { each: true })
  phones?: string[];

  // campaign = kinetic_app_campaign (from WhatsApp settings); offer = the
  // older approved template, image + copy-code only.
  @IsOptional()
  @IsIn(CAMPAIGN_TEMPLATES)
  template?: (typeof CAMPAIGN_TEMPLATES)[number];

  // Count and validate only; nothing is stored or sent.
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}
