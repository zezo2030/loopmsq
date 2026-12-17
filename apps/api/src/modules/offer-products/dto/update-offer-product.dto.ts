import { OmitType, PartialType } from '@nestjs/swagger';
import { CreateOfferProductDto } from './create-offer-product.dto';

// Edits stay per branch: branchIds only applies to create
export class UpdateOfferProductDto extends PartialType(
  OmitType(CreateOfferProductDto, ['branchIds'] as const),
) {}
