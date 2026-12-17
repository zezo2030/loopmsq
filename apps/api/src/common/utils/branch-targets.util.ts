import { BadRequestException } from '@nestjs/common';
import { isUUID } from 'class-validator';

/**
 * Branches a create request targets: the de-duplicated `branchIds` when given,
 * otherwise the single `branchId`.
 */
export function resolveBranchTargets(dto: {
  branchId?: string | null;
  branchIds?: unknown;
}): string[] {
  if (dto.branchIds !== undefined) {
    const ids = dto.branchIds;
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      !ids.every((id) => typeof id === 'string' && isUUID(id))
    ) {
      throw new BadRequestException(
        'branchIds must be a non-empty array of UUIDs',
      );
    }
    return [...new Set(ids as string[])];
  }
  if (!dto.branchId) throw new BadRequestException('branchId is required');
  return [dto.branchId];
}
