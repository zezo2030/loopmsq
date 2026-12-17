import { OmitType, PartialType } from '@nestjs/swagger';
import { CreateSubscriptionPlanDto } from './create-subscription-plan.dto';

// Edits stay per branch: branchIds only applies to create
export class UpdateSubscriptionPlanDto extends PartialType(
  OmitType(CreateSubscriptionPlanDto, ['branchIds'] as const),
) {}
