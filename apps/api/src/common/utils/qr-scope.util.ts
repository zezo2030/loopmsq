import { EntityManager, In } from 'typeorm';
import { Branch } from '../../database/entities/branch.entity';

/** In a scope list: the QR is accepted at every branch. */
export const QR_ALL_BRANCHES = '*';

/** A scope entry is a branch id or "*". */
export const QR_SCOPE_ENTRY =
  /^(\*|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Whether a QR may be used at the staff member's branch. The branch it was
 * bought at is always allowed; no scope means only that branch.
 */
export function qrAllowsBranch(
  scope: unknown,
  homeBranchId: string,
  staffBranchId?: string | null,
): boolean {
  if (!staffBranchId) return false;
  if (staffBranchId === homeBranchId) return true;
  return (
    Array.isArray(scope) &&
    (scope.includes(QR_ALL_BRANCHES) || scope.includes(staffBranchId))
  );
}

/** Adds the names behind each item's scope, for showing before purchase. */
export async function withQrBranches<
  T extends { branchId: string; qrBranchIds: string[] | null },
>(manager: EntityManager, items: T[]): Promise<T[]> {
  const idsOf = (i: T) =>
    !i.qrBranchIds || i.qrBranchIds.includes(QR_ALL_BRANCHES)
      ? []
      : [...new Set([i.branchId, ...i.qrBranchIds])];
  const ids = [...new Set(items.flatMap(idsOf))];
  if (!ids.length) return items;
  const branches = new Map(
    (await manager.find(Branch, { where: { id: In(ids) } })).map((b) => [
      b.id,
      { name_ar: b.name_ar, name_en: b.name_en },
    ]),
  );
  return items.map((i) =>
    Object.assign(i, {
      qrBranches: idsOf(i)
        .map((id) => branches.get(id))
        .filter(Boolean),
    }),
  );
}

/** Where the customer should go instead, for the wrong-branch message. */
export async function qrBranchLabel(
  manager: EntityManager,
  scope: unknown,
  home: Partial<Branch> | null | undefined,
): Promise<string> {
  const ids = Array.isArray(scope) ? (scope as string[]) : [];
  const others = ids.length
    ? await manager.find(Branch, { where: { id: In(ids) } })
    : [];
  const names = [home, ...others].map((b) => b?.name_ar || b?.name_en || '');
  return [...new Set(names.filter(Boolean))].join(' / ');
}
