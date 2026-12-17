import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class TicketBatchRowDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @IsString()
  @MaxLength(30)
  phone: string;
}

export class CreateTicketBatchDto {
  @IsString()
  @MaxLength(150)
  name: string;

  @IsUUID()
  branchId: string;

  // Ticket type: an offer of the branch; without it, hall entry by the hour.
  @IsOptional()
  @IsUUID()
  offerProductId?: string;

  @ValidateIf((o: CreateTicketBatchDto) => !o.offerProductId)
  @IsInt()
  @Min(1)
  @Max(12)
  durationHours?: number;

  @IsOptional()
  @IsDateString()
  expiresAt?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => TicketBatchRowDto)
  recipients: TicketBatchRowDto[];
}
