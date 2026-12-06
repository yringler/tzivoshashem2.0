import { describe, expect, test } from 'vitest';
import { bytesToB64, CredentialKeyError, DecryptError, loadKeyRing, MissingKeyError, openPassword, sealPassword } from './crypto.js';

const key = (): string => bytesToB64(crypto.getRandomValues(new Uint8Array(32)));

describe('credential encryption', () => {
  test('round-trip; fresh IV per encryption; ciphertext reveals nothing', async () => {
    const ring = await loadKeyRing({ CREDENTIALS_KEY_V1: key() });
    const a = await sealPassword(ring, 'user-a', 'hunter2 ✡');
    const b = await sealPassword(ring, 'user-a', 'hunter2 ✡');
    expect(a.keyVersion).toBe(1);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(atob(a.iv)).toHaveLength(12);
    expect(atob(a.ciphertext)).not.toContain('hunter2');
    expect(await openPassword(ring, 'user-a', a)).toEqual({ password: 'hunter2 ✡', stale: false });
  });

  test('AAD binds the ciphertext to its user id and key version', async () => {
    const ring = await loadKeyRing({ CREDENTIALS_KEY_V1: key(), CREDENTIALS_KEY_V2: key() });
    const sealed = await sealPassword(ring, 'user-a', 'pw');
    expect(sealed.keyVersion).toBe(2);
    await expect(openPassword(ring, 'user-b', sealed)).rejects.toBeInstanceOf(DecryptError);
    await expect(openPassword(ring, 'user-a', { ...sealed, keyVersion: 1 })).rejects.toBeInstanceOf(DecryptError);
  });

  test('tampering with ciphertext or IV is detected', async () => {
    const ring = await loadKeyRing({ CREDENTIALS_KEY_V1: key() });
    const sealed = await sealPassword(ring, 'u', 'password');
    const ct = Uint8Array.from(atob(sealed.ciphertext), (c) => c.charCodeAt(0));
    ct[0] = (ct[0] ?? 0) ^ 1;
    await expect(openPassword(ring, 'u', { ...sealed, ciphertext: bytesToB64(ct) })).rejects.toBeInstanceOf(DecryptError);
    const iv = Uint8Array.from(atob(sealed.iv), (c) => c.charCodeAt(0));
    iv[11] = (iv[11] ?? 0) ^ 0x80;
    await expect(openPassword(ring, 'u', { ...sealed, iv: bytesToB64(iv) })).rejects.toBeInstanceOf(DecryptError);
    await expect(openPassword(ring, 'u', { ...sealed, iv: 'AAAA' })).rejects.toBeInstanceOf(DecryptError);
  });

  test('rotation: add V2 → new seals use V2, V1 rows still open and are flagged stale; dropping V1 → MissingKeyError', async () => {
    const k1 = key();
    const k2 = key();
    const v1 = await loadKeyRing({ CREDENTIALS_KEY_V1: k1 });
    const old = await sealPassword(v1, 'u', 'pw');
    const both = await loadKeyRing({ CREDENTIALS_KEY_V1: k1, CREDENTIALS_KEY_V2: k2, OTHER: 'x' });
    expect(both.current.version).toBe(2);
    expect(await openPassword(both, 'u', old)).toEqual({ password: 'pw', stale: true });
    const resealed = await sealPassword(both, 'u', 'pw');
    expect(resealed.keyVersion).toBe(2);
    const onlyV2 = await loadKeyRing({ CREDENTIALS_KEY_V2: k2 });
    expect(await openPassword(onlyV2, 'u', resealed)).toEqual({ password: 'pw', stale: false });
    await expect(openPassword(onlyV2, 'u', old)).rejects.toBeInstanceOf(MissingKeyError);
  });

  test('bad key configuration is rejected', async () => {
    await expect(loadKeyRing({})).rejects.toBeInstanceOf(CredentialKeyError);
    await expect(loadKeyRing({ CREDENTIALS_KEY_V1: btoa('short') })).rejects.toBeInstanceOf(CredentialKeyError);
    await expect(loadKeyRing({ CREDENTIALS_KEY_V1: '!!!' })).rejects.toBeInstanceOf(CredentialKeyError);
  });
});
