import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';

export class UpdateExpiryRemindersDto {
  @ApiPropertyOptional({ description: 'Send reminders before expiry' })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ description: 'Days before a subscription ends' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  subscriptionDays?: number;

  @ApiPropertyOptional({ description: 'Days before a ticket expires' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  ticketDays?: number;
}
