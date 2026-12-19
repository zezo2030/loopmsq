import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateEventPackageDto {
  /** Null: every branch. */
  @IsOptional()
  @IsUUID()
  branchId?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  eventType: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsNumber()
  @Min(0)
  basePrice: number;

  @IsInt()
  @Min(1)
  includedPersons: number;

  @IsNumber()
  @Min(0)
  pricePerPerson: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  items?: string[];

  @IsOptional()
  @IsNumber()
  @Min(0)
  pricePerHour?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  minPersons?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  maxPersons?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  minDuration?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  maxDuration?: number;

  @IsOptional()
  @IsDateString()
  startsAt?: string;

  @IsOptional()
  @IsDateString()
  endsAt?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
