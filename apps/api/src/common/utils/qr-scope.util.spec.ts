import { QR_SCOPE_ENTRY, qrAllowsBranch } from './qr-scope.util';

describe('QR branch scope', () => {
  it('defaults to the branch it was bought at', () => {
    expect(qrAllowsBranch(null, 'a', 'a')).toBe(true);
    expect(qrAllowsBranch(undefined, 'a', 'b')).toBe(false);
  });

  it('accepts every branch, or only the picked ones plus its own', () => {
    expect(qrAllowsBranch(['*'], 'a', 'z')).toBe(true);
    expect(qrAllowsBranch(['b'], 'a', 'b')).toBe(true);
    expect(qrAllowsBranch(['b'], 'a', 'a')).toBe(true);
    expect(qrAllowsBranch(['b'], 'a', 'c')).toBe(false);
  });

  it('refuses staff without a branch', () => {
    expect(qrAllowsBranch(['*'], 'a', null)).toBe(false);
  });

  it('only takes branch ids or "*"', () => {
    expect(QR_SCOPE_ENTRY.test('*')).toBe(true);
    expect(QR_SCOPE_ENTRY.test('44444444-4444-4444-4444-444444444444')).toBe(
      true,
    );
    expect(QR_SCOPE_ENTRY.test('all')).toBe(false);
  });
});
