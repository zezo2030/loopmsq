import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MinLength,
  ValidateNested,
} from 'class-validator';

/** An approved Meta template; an empty value falls back to the built-in default. */
export class WhatsAppTemplateRefDto {
  @ApiProperty({ required: false, example: 'kinetic_app_campaign' })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9_]{0,100}$/)
  name?: string;

  @ApiProperty({ required: false, example: 'ar' })
  @IsOptional()
  @IsString()
  @Matches(/^([a-z]{2,3}(_[A-Z]{2})?)?$/)
  lang?: string;
}

export class WhatsAppTemplatesDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => WhatsAppTemplateRefDto)
  campaign?: WhatsAppTemplateRefDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => WhatsAppTemplateRefDto)
  ticket?: WhatsAppTemplateRefDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => WhatsAppTemplateRefDto)
  reward?: WhatsAppTemplateRefDto;
}

export class UpdateSmsConfigDto {
  @ApiProperty({
    description: 'Enable/disable WhatsApp OTP sending',
    required: false,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiProperty({
    description: 'Messaging provider',
    enum: ['whatsapp'],
    required: false,
  })
  @IsOptional()
  @IsIn(['whatsapp'])
  provider?: 'whatsapp';

  @ApiProperty({
    description: 'WhatsApp Cloud API access token',
    required: false,
  })
  @IsOptional()
  @IsString()
  @MinLength(10)
  whatsappAccessToken?: string;

  @ApiProperty({
    description: 'WhatsApp Business phone number ID',
    required: false,
    example: '123456789012345',
  })
  @IsOptional()
  @IsString()
  @MinLength(5)
  whatsappPhoneNumberId?: string;

  @ApiProperty({
    description:
      'Public WhatsApp number shown in the app for organizer section',
    required: false,
    example: '966500000000',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  publicContactWhatsappPhone?: string;

  @ApiProperty({
    description:
      'Template names/languages for campaign, ticket and reward sends',
    required: false,
    type: WhatsAppTemplatesDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => WhatsAppTemplatesDto)
  templates?: WhatsAppTemplatesDto;
}
