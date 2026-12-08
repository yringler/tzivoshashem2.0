import { describe, expect, it } from 'vitest';
import {
  RelayEnvelopeError,
  RelayKeyError,
  RELAY_MAX_SKEW_MS,
  bytesToBase64,
  importRelayKey,
  openRequest,
  openResponse,
  sealRequest,
  sealResponse,
  type RelayRequest,
} from './relayEnvelope.js';

const keyB64 = (): string => bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
const req: RelayRequest = {
  method: 'POST',
  path: '/mobile/reg/ajax/auth.php',
  headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', cookie: 'PHPSESSID=abc' },
  body: 'username=a%40b.c&password=s3cret',
};

describe('relay envelope', () => {
  it('round-trips a request and its response', async () => {
    const key = await importRelayKey(keyB64());
    const { wire, requestId } = await sealRequest(key, req, 1_000_000);
    const opened = await openRequest(key, wire, 1_000_500);
    expect(opened.req).toEqual(req);
    expect(opened.requestId).toEqual(requestId);

    const body = new Uint8Array([0, 1, 2, 255, ...new TextEncoder().encode('ok')]);
    const resWire = await sealResponse(key, opened.requestId, { status: 200, headers: { 'content-type': 'text/html' }, setCookies: ['a=1; Path=/', 'b=2'], body });
    const res = await openResponse(key, requestId, resWire);
    expect(res).toEqual({ status: 200, headers: { 'content-type': 'text/html' }, setCookies: ['a=1; Path=/', 'b=2'], body });
  });

  it('does not contain the plaintext or the key on the wire', async () => {
    const k = keyB64();
    const { wire } = await sealRequest(await importRelayKey(k), req);
    const text = new TextDecoder('latin1').decode(wire);
    expect(text).not.toContain('s3cret');
    expect(text).not.toContain('auth.php');
    expect(bytesToBase64(wire)).not.toContain(k);
  });

  it('rejects a different key, tampering, truncation and junk', async () => {
    const key = await importRelayKey(keyB64());
    const other = await importRelayKey(keyB64());
    const { wire } = await sealRequest(key, req);
    await expect(openRequest(other, wire)).rejects.toMatchObject({ code: 'bad_envelope' });
    const flipped = new Uint8Array(wire);
    flipped[flipped.length - 1] = (flipped[flipped.length - 1] ?? 0) ^ 1;
    await expect(openRequest(key, flipped)).rejects.toBeInstanceOf(RelayEnvelopeError);
    await expect(openRequest(key, wire.subarray(0, 20))).rejects.toMatchObject({ code: 'bad_envelope' });
    await expect(openRequest(key, new Uint8Array([2, ...wire.subarray(1)]))).rejects.toMatchObject({ code: 'bad_envelope' });
  });

  it('rejects stale and future requests', async () => {
    const key = await importRelayKey(keyB64());
    const { wire } = await sealRequest(key, req, 1_000_000);
    await expect(openRequest(key, wire, 1_000_000 + RELAY_MAX_SKEW_MS + 1)).rejects.toMatchObject({ code: 'stale' });
    await expect(openRequest(key, wire, 1_000_000 - RELAY_MAX_SKEW_MS - 1)).rejects.toMatchObject({ code: 'stale' });
  });

  it('binds a response to its request', async () => {
    const key = await importRelayKey(keyB64());
    const a = await sealRequest(key, req);
    const b = await sealRequest(key, req);
    const resForA = await sealResponse(key, a.requestId, { status: 200, headers: {}, setCookies: [], body: new Uint8Array() });
    await expect(openResponse(key, b.requestId, resForA)).rejects.toMatchObject({ code: 'bad_envelope' });
    // A request envelope is not accepted as a response either.
    await expect(openResponse(key, a.requestId, a.wire)).rejects.toMatchObject({ code: 'bad_envelope' });
  });

  it('validates key material', async () => {
    await expect(importRelayKey('not base64!')).rejects.toBeInstanceOf(RelayKeyError);
    await expect(importRelayKey(bytesToBase64(new Uint8Array(16)))).rejects.toBeInstanceOf(RelayKeyError);
  });
});
