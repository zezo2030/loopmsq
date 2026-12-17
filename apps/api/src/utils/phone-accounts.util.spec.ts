import { hashCouponPhone } from '../modules/coupons/coupons.service';
import { accountsByPhoneHash } from './phone-accounts.util';

describe('accountsByPhoneHash', () => {
  it('decrypts each stored phone once, without blocking other work', async () => {
    const rows = Array.from({ length: 250 }, (_, i) => ({
      id: `u${i}`,
      phone: `enc:+9665${String(i).padStart(8, '0')}`,
    }));
    rows.push({ id: 'bad', phone: 'broken' });
    const decrypt = jest.fn((v: string) => {
      if (v === 'broken') throw new Error('bad data');
      return v.slice(4);
    });
    const run = () =>
      accountsByPhoneHash(
        { find: () => Promise.resolve(rows) } as any,
        { decrypt } as any,
      );

    let others = 0;
    const timer = setImmediate(function tick() {
      others++;
      if (others < 2) setImmediate(tick);
    });
    const map = await run();
    clearImmediate(timer);
    expect(others).toBeGreaterThan(0);
    expect(map.size).toBe(250);
    expect(map.get(hashCouponPhone('+966500000007'))).toBe('u7');
    expect(decrypt).toHaveBeenCalledTimes(251);

    // A new number and a changed owner are picked up; nothing is decrypted again.
    rows.push({ id: 'new', phone: 'enc:+966511111111' });
    rows[7].id = 'moved';
    const again = await run();
    expect(decrypt).toHaveBeenCalledTimes(252);
    expect(again.get(hashCouponPhone('+966511111111'))).toBe('new');
    expect(again.get(hashCouponPhone('+966500000007'))).toBe('moved');
  });
});
