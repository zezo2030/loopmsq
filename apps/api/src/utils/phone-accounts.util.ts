import { IsNull, Not, Repository } from 'typeorm';
import { User } from '../database/entities/user.entity';
import { hashCouponPhone } from '../modules/coupons/coupons.service';
import { EncryptionService } from './encryption.util';

/** Phone hash per stored ciphertext, so each phone is decrypted once per process. */
const hashes = new Map<string, string | null>();

/** Account id per phone hash (hashCouponPhone). */
// shortcut: reads every user's phone per call; add a users.phoneHash column when users grow past ~100k.
export async function accountsByPhoneHash(
  users: Repository<User>,
  encryption: EncryptionService,
): Promise<Map<string, string>> {
  const rows = await users.find({
    where: { phone: Not(IsNull()) },
    select: ['id', 'phone'],
  });
  const map = new Map<string, string>();
  let decrypted = 0;
  for (const u of rows) {
    let hash = hashes.get(u.phone!);
    if (hash === undefined) {
      try {
        const plain = encryption.decrypt(u.phone!);
        hash = plain ? hashCouponPhone(plain) : null;
      } catch {
        hash = null; // unreadable row: skip
      }
      hashes.set(u.phone!, hash);
      // Decryption is slow and synchronous: let other requests run in between.
      if (++decrypted % 100 === 0) await new Promise((r) => setImmediate(r));
    }
    if (hash) map.set(hash, u.id);
  }
  return map;
}
