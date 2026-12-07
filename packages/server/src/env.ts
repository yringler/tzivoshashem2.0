/** Bindings, vars and secrets every Worker app on the shared D1 has. Apps extend this with their own. */
import type { AuthEnv } from './auth.js';

export interface SharedEnv extends AuthEnv {
  /** IANA zone used for "today" (future days are never written). Default America/New_York. */
  TIMEZONE?: string;
  /** Credential keys: CREDENTIALS_KEY_V1, CREDENTIALS_KEY_V2, … (see crypto.ts). */
  [credentialKey: `CREDENTIALS_KEY_V${number}`]: string | undefined;
}
