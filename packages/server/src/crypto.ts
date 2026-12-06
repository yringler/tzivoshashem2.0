/**
 * Encryption of the user's tzivoshashem.com password at rest (D1 table `th_credential`).
 *
 * AES-256-GCM via WebCrypto. Keys are Worker secrets named CREDENTIALS_KEY_V1, CREDENTIALS_KEY_V2, … (each
 * base64 of 32 random bytes). New ciphertexts use the HIGHEST version present; a row records its version and is
 * decrypted with that version's key. Rows sealed with an older version are re-sealed with the highest one the
 * next time they are used (lazy rotation). Every encryption uses a fresh random 96-bit IV. The AAD binds a
 * ciphertext to its user id and key version, so a ciphertext copied into another user's row (or relabelled with
 * another version) fails to decrypt.
 */

export class CredentialKeyError extends Error {}
export class DecryptError extends Error {}
/** The row's key version has no secret any more: the user must reconnect. */
export class MissingKeyError extends DecryptError {}

export interface Sealed {
  /** base64 */
  ciphertext: string;
  /** base64, 12 bytes */
  iv: string;
  keyVersion: number;
}

export interface KeyRing {
  /** Highest version: used for every new encryption. */
  current: { version: number; key: CryptoKey };
  byVersion: ReadonlyMap<number, CryptoKey>;
}

const KEY_NAME = /^CREDENTIALS_KEY_V(\d{1,6})$/;

const enc = new TextEncoder();
const dec = new TextDecoder();

export function bytesToB64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function b64ToBytes(s: string): Uint8Array<ArrayBuffer> {
  let bin: string;
  try {
    bin = atob(s.trim());
  } catch {
    throw new CredentialKeyError('not base64');
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function importKey(b64: string, what: string): Promise<CryptoKey> {
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = b64ToBytes(b64);
  } catch {
    throw new CredentialKeyError(`${what} is not valid base64`);
  }
  if (raw.length !== 32) throw new CredentialKeyError(`${what} must be 32 bytes (base64), got ${raw.length}`);
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** Collects every CREDENTIALS_KEY_V<n> secret from the Worker env. */
export async function loadKeyRing(env: object): Promise<KeyRing> {
  const byVersion = new Map<number, CryptoKey>();
  for (const [name, value] of Object.entries(env)) {
    const m = KEY_NAME.exec(name);
    if (!m || typeof value !== 'string' || value.trim() === '') continue;
    const version = Number(m[1]);
    if (version < 1) continue;
    byVersion.set(version, await importKey(value, name));
  }
  if (byVersion.size === 0) throw new CredentialKeyError('No CREDENTIALS_KEY_V<n> secret is configured');
  const version = Math.max(...byVersion.keys());
  const key = byVersion.get(version);
  if (!key) throw new CredentialKeyError('unreachable');
  return { current: { version, key }, byVersion };
}

const aad = (userId: string, version: number): Uint8Array<ArrayBuffer> => new Uint8Array(enc.encode(`th-credential|v${version}|${userId}`));

export async function sealPassword(ring: KeyRing, userId: string, password: string): Promise<Sealed> {
  if (!userId) throw new Error('userId required');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(userId, ring.current.version), tagLength: 128 },
    ring.current.key,
    enc.encode(password),
  );
  return { ciphertext: bytesToB64(new Uint8Array(ct)), iv: bytesToB64(iv), keyVersion: ring.current.version };
}

/**
 * Decrypt a stored password. `stale` is true when it was sealed with an older key version: the caller should re-seal
 * it with the current key (lazy rotation).
 */
export async function openPassword(ring: KeyRing, userId: string, sealed: Sealed): Promise<{ password: string; stale: boolean }> {
  const key = ring.byVersion.get(sealed.keyVersion);
  if (!key) throw new MissingKeyError(`No CREDENTIALS_KEY_V${sealed.keyVersion} secret`);
  let iv: Uint8Array<ArrayBuffer>;
  let ct: Uint8Array<ArrayBuffer>;
  try {
    iv = b64ToBytes(sealed.iv);
    ct = b64ToBytes(sealed.ciphertext);
  } catch {
    throw new DecryptError('Corrupt credential record');
  }
  if (iv.length !== 12) throw new DecryptError('Corrupt credential record');
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad(userId, sealed.keyVersion), tagLength: 128 }, key, ct);
    return { password: dec.decode(pt), stale: sealed.keyVersion !== ring.current.version };
  } catch {
    throw new DecryptError('Credential could not be decrypted');
  }
}
