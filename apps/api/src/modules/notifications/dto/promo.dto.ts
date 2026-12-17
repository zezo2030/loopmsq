import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  ValidateIf,
} from 'class-validator';

export type PromoTarget = 'all' | 'users' | 'branch';

/** Who a promo goes to: everyone, picked customers, or a branch's customers. */
export class PromoAudienceDto {
  @ApiPropertyOptional({ enum: ['all', 'users', 'branch'], default: 'all' })
  @IsOptional()
  @IsIn(['all', 'users', 'branch'])
  target?: PromoTarget;

  @ApiPropertyOptional({ type: [String] })
  @ValidateIf((o) => o.target === 'users')
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(1000)
  @IsUUID('all', { each: true })
  userIds?: string[];

  @ApiPropertyOptional()
  @ValidateIf((o) => o.target === 'branch')
  @IsUUID()
  branchId?: string;
}

export class PromoDto extends PromoAudienceDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 100)
  title?: string;

  @ApiProperty()
  @IsString()
  @Length(1, 1000)
  message!: string;

  @ApiPropertyOptional({ enum: ['ar', 'en'] })
  @IsOptional()
  @IsIn(['ar', 'en'])
  lang?: 'ar' | 'en';

  @ApiPropertyOptional({ type: [String], enum: ['push'] })
  @IsOptional()
  @IsArray()
  @IsIn(['push'], { each: true })
  channels?: Array<'push'>;
}
