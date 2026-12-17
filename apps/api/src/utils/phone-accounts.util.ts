import { IsNull, Not, Repository } from 'typeorm';
import { User } from '../database/entities/user.entity';
import { hashCouponPhone } from '../modules/coupons/coupons.service';
import { EncryptionService } from './encryption.util';

/** Account id per phone hash (hashCouponPhone). */
// shortcut: decrypts every user's phone per call; add a users.phoneHash column when users grow past ~100k.
export async function accountsByPhoneHash(
  users: Repository<User>,
  encryption: EncryptionService,
): Promise<Map<string, string>> {
  const rows = await users.find({
    where: { phone: Not(IsNull()) },
    select: ['id', 'phone'],
  });
  const map = new Map<string, string>();
  for (const u of rows) {
    try {
      const plain = encryption.decrypt(u.phone!);
      if (plain) map.set(hashCouponPhone(plain), u.id);
    } catch {
      // unreadable row: skip
    }
  }
  return map;
}
