/**
 * Error → response for the kids Worker. Every non-2xx JSON body carries a contract ErrorCode (the UI switches on
 * `code`, never on the English `error`).
 */
import { AuthError, redact } from '@th/core/client';
import { WeekMismatchError } from '@th/core/sync';
import { ConfigError } from '@th/server/auth';
import { CredentialKeyError } from '@th/server/crypto';
import { EmailError } from '@th/server/email';
import { accessErrorLog, HttpError, json, siteError } from '@th/server/http';
import { BadRequest } from '@th/server/validate';
import type { ApiErrorBody, ErrorCode } from '../../shared/contract.js';

const CODES: ReadonlySet<string> = new Set<ErrorCode>([
  'signed_out',
  'not_connected',
  'reconnect',
  'th_rejected',
  'not_your_child',
  'outside_window',
  'no_missions',
  'site_unreachable',
  'site_changed',
  'busy',
  'rate_limited',
  'bad_request',
  'cross_origin',
  'server_misconfigured',
  'server_error',
]);

const isErrorCode = (v: unknown): v is ErrorCode => typeof v === 'string' && CODES.has(v);

function codeForStatus(status: number): ErrorCode {
  if (status === 401) return 'signed_out';
  if (status === 403) return 'cross_origin';
  if (status === 429) return 'rate_limited';
  if (status === 502) return 'site_unreachable';
  if (status === 503) return 'server_misconfigured';
  if (status >= 400 && status < 500) return 'bad_request';
  return 'server_error';
}

/** A coded HttpError (the shape every kids-specific failure is thrown as). */
export function kidsError(status: number, code: ErrorCode, message: string, extra: { retryAfter?: number } = {}): HttpError {
  const headers: Record<string, string> = extra.retryAfter !== undefined ? { 'Retry-After': String(extra.retryAfter) } : {};
  return new HttpError(status, message, { code, ...extra }, headers);
}

export const errorJson = (status: number, body: ApiErrorBody, headers: Record<string, string> = {}): Response => json(body, status, headers);

export function kidsErrorResponse(e: unknown, log: (m: string) => void): Response {
  if (e instanceof HttpError) {
    const code = isErrorCode(e.extra['code']) ? e.extra['code'] : codeForStatus(e.status);
    const retryAfter = typeof e.extra['retryAfter'] === 'number' ? e.extra['retryAfter'] : undefined;
    return errorJson(e.status, { error: e.message, code, ...(retryAfter !== undefined ? { retryAfter } : {}) }, e.headers);
  }
  if (e instanceof BadRequest) return errorJson(400, { error: e.message, code: 'bad_request' });
  const msg = redact(e instanceof Error ? e.message : String(e));
  if (e instanceof AuthError || e instanceof TypeError) {
    // TypeError is what fetch throws when the official site cannot be reached.
    if (e instanceof TypeError) log(`site unreachable / type error: ${msg.slice(0, 200)}`);
    const line = accessErrorLog(e);
    if (line) log(line);
    // siteError maps blocks and relay failures to their own status/code (502 site_unreachable, 503 server_misconfigured).
    const mapped = siteError(e);
    if (mapped instanceof HttpError) return kidsErrorResponse(mapped, log);
    return errorJson(502, { error: mapped.message, code: 'site_unreachable' });
  }
  if (e instanceof WeekMismatchError) {
    log(`site changed: ${msg.slice(0, 200)}`);
    return errorJson(502, { error: 'tzivoshashem.com returned a different week than asked for.', code: 'site_changed' });
  }
  if (e instanceof ConfigError || e instanceof CredentialKeyError) {
    log(`config error: ${msg}`);
    return errorJson(503, { error: 'The server is not fully configured. Please tell the app owner.', code: 'server_misconfigured' });
  }
  if (e instanceof EmailError) {
    log(`email error: ${msg}`);
    return errorJson(502, { error: 'Could not send the email. Please try again later.', code: 'server_error' });
  }
  log(`unhandled: ${msg.slice(0, 300)}`);
  return errorJson(500, { error: 'Server error', code: 'server_error' });
}
