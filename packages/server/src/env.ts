/** Bindings, vars and secrets every Worker app on the shared D1 has. Apps extend this with their own. */
import { normalizeRelayUrl, RelayError, type ClientOptions } from '@th/core/client';
import { base64ToBytes } from '@th/core/relayEnvelope';
import { ConfigError, type AuthEnv } from './auth.js';

export interface SharedEnv extends AuthEnv {
  /** IANA zone used for "today" (future days are never written). Default America/New_York. */
  TIMEZONE?: string;
  /** Credential keys: CREDENTIALS_KEY_V1, CREDENTIALS_KEY_V2, … (see crypto.ts). */
  [credentialKey: `CREDENTIALS_KEY_V${number}`]: string | undefined;
  /**
   * Base URL of the connection relay (Cloud Run, apps/relay), e.g. https://th-relay-abc123-uk.a.run.app: a bare
   * https:// origin. tzivoshashem.com blocks requests coming from Cloudflare Workers, so when this and TH_RELAY_KEY
   * are both set, every site request goes through the relay. Either unset/empty = direct (tests, demo).
   * A Wrangler secret (pushed by the deploy-relay workflow).
   */
  TH_RELAY_URL?: string;
  /**
   * The relay's shared AES-256 key: base64 of 32 random bytes (Secret Manager `th-relay-key`). Requests are sealed
   * with it (packages/core/src/relayEnvelope.ts); it never travels. A Wrangler secret (pushed by deploy-relay).
   */
  TH_RELAY_KEY?: string;
}

/**
 * The client's `relay` option from the env: undefined unless both TH_RELAY_URL and TH_RELAY_KEY are non-empty.
 * An invalid URL (not https, has a path or query) or a key that is not base64 of 32 bytes throws ConfigError
 * ("server not fully configured"). Neither value is echoed in the message. The client imports the key once.
 */
export function relayFromEnv(env: SharedEnv): ClientOptions['relay'] {
  const url = env.TH_RELAY_URL?.trim() ?? '';
  const key = env.TH_RELAY_KEY?.trim() ?? '';
  if (!url || !key) return undefined;
  let normalized: string;
  try {
    normalized = normalizeRelayUrl(url);
  } catch (e) {
    if (e instanceof RelayError) throw new ConfigError('TH_RELAY_URL must be a bare https:// origin (no path or query)');
    throw e;
  }
  let bytes = 0;
  try {
    bytes = base64ToBytes(key).length;
  } catch {
    /* not base64 */
  }
  if (bytes !== 32) throw new ConfigError('TH_RELAY_KEY must be base64 of 32 bytes');
  return { url: normalized, key };
}
