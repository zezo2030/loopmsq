import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class TemplateButtonDto {
  @IsIn(['url', 'copy_code'])
  type: 'url' | 'copy_code';

  @IsInt()
  @Min(0)
  index: number;

  @IsString()
  @MaxLength(200)
  value: string;
}

export class TestWhatsAppTemplateDto {
  @ApiProperty({ example: '+966500000000' })
  @IsString()
  @MaxLength(20)
  to: string;

  @ApiProperty({ example: 'kinetic_app_campaign' })
  @Matches(/^[a-z0-9_]{1,100}$/)
  name: string;

  @ApiProperty({ example: 'ar' })
  @Matches(/^[a-z]{2,3}(_[A-Z]{2})?$/)
  lang: string;

  @ApiProperty({ required: false, type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(1024, { each: true })
  bodyParams?: string[];

  @ApiProperty({ required: false })
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  headerImageUrl?: string;

  @ApiProperty({ required: false, type: [TemplateButtonDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => TemplateButtonDto)
  buttons?: TemplateButtonDto[];
}
