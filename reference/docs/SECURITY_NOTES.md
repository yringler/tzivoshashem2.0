# Security notes & responsible use

Observed during normal use of our own family account. **Do not probe with other families' IDs.**
If any of these matter, report them to Tzivos Hashem rather than testing further.

1. **Child `user_id` is client-supplied on every write** (`parameters=<child>,…`), and hardcoded in
   page JS. Unknown whether the server verifies the child belongs to the session's family.
   Safe self-test only: your own children with/without valid cookies.
2. **Generic RPC dispatcher via GET** — `add_functions.php?function_name=<anything>`. Name-based
   dispatch often exposes unintended functions. Don't enumerate.
3. **State-changing GETs** — CSRF-able (any page could embed an `<img src=…add_functions.php…>`
   while you're logged in). Also means writes can get prefetched/cached by proxies — always send
   `Cache-Control: no-cache` and never let a crawler/link-previewer see these URLs.
4. **`admin` key** = base64(`familyId:<sha256-looking hex>`). If derived from account data
   (not per-session), it does not expire on logout and grants access via the Print URL. It's
   embedded in HTML responses and URLs — never log or commit raw responses.
5. `PHPSESSID` cookie lacks `Secure`/`HttpOnly`/`SameSite`.

## Credential hygiene for this project
- CLI: credentials via env only (`TH_USER`, `TH_PASS`). Never commit `.env`.
- Web app: each user's site password is AES-256-GCM encrypted in D1 (keys `CREDENTIALS_KEY_V<n>`, Worker
  secrets) and decrypted only to log in; see docs/DEPLOY.md.
- Redact `admin=`, `PHPSESSID`, `password` in all logs (the client does this).
- Fixtures in `samples/` are redacted; keep it that way if you add more.
- Children's names/IDs are personal data — keep the repo private.
- Rate-limit writes; this is a small nonprofit's server.
