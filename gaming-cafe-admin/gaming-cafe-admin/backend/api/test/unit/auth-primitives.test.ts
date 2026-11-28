import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { signAccessToken, signMfaToken, verifyAccessToken, verifyMfaToken } from '../../src/lib/jwt.js';
import { base32Decode, base32Encode, totpAt, verifyTotp } from '../../src/lib/totp.js';

// RFC 6238 Appendix B (SHA-1): secret = ASCII "12345678901234567890"
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP (RFC 6238)', () => {
  it('matches the RFC test vectors (last 6 digits)', () => {
    expect(RFC_SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(totpAt(RFC_SECRET, Math.floor(59 / 30))).toBe('287082');
    expect(totpAt(RFC_SECRET, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpAt(RFC_SECRET, Math.floor(1234567890 / 30))).toBe('005924');
    expect(totpAt(RFC_SECRET, Math.floor(2000000000 / 30))).toBe('279037');
  });

  it('round-trips base32', () => {
    const buf = Buffer.from('any random bytes here!');
    expect(base32Decode(base32Encode(buf))).toEqual(buf);
  });

  it('accepts ±1 step, rejects replays and older steps', () => {
    const now = 1_700_000_000_000;
    const step = Math.floor(now / 30_000);
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step), null, now)).toEqual({ ok: true, step });
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step - 1), null, now)).toEqual({ ok: true, step: step - 1 });
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step - 2), null, now).ok).toBe(false);
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step), step, now).ok).toBe(false); // replay
    expect(verifyTotp(RFC_SECRET, 'abcdef', null, now).ok).toBe(false);
  });
});

describe('access tokens', () => {
  it('round-trips and binds audience to token type', async () => {
    const { token } = await signAccessToken({ sub: 'u1', sid: 's1', typ: 'customer', tid: 't1' });
    await expect(verifyAccessToken(token, 'customer')).resolves.toMatchObject({ sub: 'u1', sid: 's1', tid: 't1' });
    await expect(verifyAccessToken(token, 'staff')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(verifyAccessToken(token, 'platform')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('rejects tampering, foreign keys and alg=none', async () => {
    const { token } = await signAccessToken({ sub: 'u1', sid: 's1', typ: 'staff', tid: 't1', role: 'STAFF' });
    const [h, p, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p!, 'base64url').toString()), role: 'OWNER' })).toString('base64url');
    await expect(verifyAccessToken(`${h}.${forged}.${sig}`, 'staff')).rejects.toThrow();
    const otherKey = await new SignJWT({ sid: 's1', typ: 'staff' }).setProtectedHeader({ alg: 'HS256' }).setSubject('u1').setIssuer('gcs-api').setAudience('staff').setExpirationTime('5m').sign(new TextEncoder().encode('x'.repeat(40)));
    await expect(verifyAccessToken(otherKey, 'staff')).rejects.toThrow();
    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${p}.`;
    await expect(verifyAccessToken(none, 'staff')).rejects.toThrow();
  });

  it('rejects expired tokens', async () => {
    const expired = await new SignJWT({ sid: 's1', typ: 'customer' })
      .setProtectedHeader({ alg: 'HS256' }).setSubject('u1').setIssuer('gcs-api').setAudience('customer')
      .setExpirationTime(Math.floor(Date.now() / 1000) - 10)
      .sign(new TextEncoder().encode(process.env.JWT_ACCESS_SECRET!));
    await expect(verifyAccessToken(expired, 'customer')).rejects.toMatchObject({ message: 'Session expired' });
  });

  it('MFA tokens are scoped and cannot be used as access tokens', async () => {
    const mfa = await signMfaToken({ sub: 'a1', scope: 'platform', enroll: true });
    await expect(verifyMfaToken(mfa, 'platform')).resolves.toMatchObject({ sub: 'a1', enroll: true });
    await expect(verifyMfaToken(mfa, 'staff')).rejects.toThrow();
    await expect(verifyAccessToken(mfa, 'platform')).rejects.toThrow();
  });
});
