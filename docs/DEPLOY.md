# Deploying the web app to Cloudflare

The app is one Cloudflare Worker (`worker/src/index.ts`, config in `wrangler.toml`). It serves the web UI
(`web/dist`, Workers static assets) and a JSON API. Anyone can sign up with a magic link.

What runs where:

| Step | Where |
|---|---|
| Sign-in (magic link) | Worker + Better Auth, accounts and sessions in D1, emails through Resend |
| Print sheets (`/print/<child>\|all`) | Worker → tzivoshashem.com with **that user's** credentials. The HTML is rendered in the Worker and printed by the browser |
| Find corners, read the QR, read checkboxes | **In the phone's browser** (photos never leave the phone) |
| Read handwritten numbers | Worker → Claude API (only small crops of the number boxes) |
| "Official sheet" fallback | Worker → Claude API (the downscaled photo) |
| Plan / apply writes | Worker → tzivoshashem.com (writes about 250 ms apart, then medals are recomputed and the week is re-fetched to verify) |

What is stored (D1): the account email, sessions, the user's tzivoshashem.com password (AES-256-GCM encrypted),
daily AI-call counters and rate-limit counters. Printed sheet layouts (mission names and box positions, no child
data) go in KV. Mission data, children and photos are **not** stored.

## Deploying with GitHub Actions (recommended)

Pushes to `main` run `.github/workflows/deploy.yml`: install, type-check, tests, `wrangler deploy --dry-run`, then
`wrangler d1 migrations apply DB --remote` and `wrangler deploy`. Generated secrets are created on the first
deploy and never leave Cloudflare.

### One-time setup

1. **Cloudflare resources** (from a computer with `pnpm install` done; `npx wrangler login` first):

   ```sh
   npx wrangler d1 create tzivoshashem          # → database_id
   npx wrangler kv namespace create LAYOUTS     # → id
   ```

   Paste both ids into `wrangler.toml` (`[[d1_databases]] database_id` and `[[kv_namespaces]] id`). Also set
   these `[vars]` there:

   - `BETTER_AUTH_URL`: the app's public URL, `https://missions.torahlearningtools.com`. It must match the
     custom domain in `routes`. Magic links point here, and requests from other origins are refused.
   - `EMAIL_FROM`: `Mission Sheets <admin@mail.torahlearningtools.com>`. In Resend (step 2), add and verify
     the domain `mail.torahlearningtools.com` (not the apex), so the email DNS records stay off the main domain.
   - `EMAIL_REPLY_TO`: `admin@torahlearningtools.com`. Replies to sign-in emails go here. The apex domain's
     mail is hosted on Zoho, so its MX/SPF/DKIM records belong to Zoho; Resend's records live only under
     `mail.torahlearningtools.com`, so the two don't overlap. Don't enable Cloudflare Email Routing on the apex:
     it would replace Zoho's MX records.

   The app is served on the Custom Domain `missions.torahlearningtools.com` (`routes` in `wrangler.toml`;
   `workers_dev = false`). The zone `torahlearningtools.com` must be on the same Cloudflare account; the first
   deploy creates the DNS record and certificate for the subdomain. Don't add a DNS record for it by hand.
   - `TIMEZONE`: "today" for the rule that future days are never written.
   - `AI_DAILY_USER_LIMIT` and `AI_DAILY_GLOBAL_LIMIT`: see *Cost controls* below.

   Commit `wrangler.toml`.

2. **Resend (email)**: create an account at resend.com, then **Domains → Add domain**. Add the DNS records
   it shows (SPF/DKIM, and optionally DMARC) at your DNS host, and wait until the domain shows *Verified*. Then go
   to **API keys → Create** with *Sending access* for that domain only.

3. **Anthropic**: in console.anthropic.com, create an API key in a dedicated workspace and set a **spend limit**
   on that workspace (Settings → Limits). For example $10/month: the app's own daily caps are the first line of
   defence, and the workspace limit is the hard stop.

4. **GitHub secrets** (repo → Settings → Secrets and variables → Actions):

   | Secret | Value |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | A Cloudflare API token with **Account · Workers Scripts: Edit**, **Account · D1: Edit**, **Account · Workers KV Storage: Edit** and **Account · Account Settings: Read**, plus **Zone · Workers Routes: Edit** on `torahlearningtools.com` (for the Custom Domain) |
   | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → Workers & Pages → Account ID |
   | `ANTHROPIC_API_KEY` | from step 3 |
   | `RESEND_API_KEY` | from step 2 |

5. Push to `main`. The first deploy creates `CREDENTIALS_KEY_V1` (32 random bytes, `openssl rand -base64 32`) and
   `BETTER_AUTH_SECRET`, writes them straight to Cloudflare, and copies `ANTHROPIC_API_KEY` / `RESEND_API_KEY`
   from GitHub secrets on every deploy. Cloudflare secrets are write-only: nobody, including you, can read
   a generated key back.

### Rotating the credentials key

Run the **"Rotate credentials key"** workflow (Actions tab → Run workflow). It adds `CREDENTIALS_KEY_V<n+1>`. The
Worker always encrypts with the highest version. An older row still decrypts with its own version and is
re-encrypted with the newest key the next time it is used (the Worker logs
`credentials: re-encrypted a row from key vN to vM`).

To see which versions are still in use:

```sh
npx wrangler d1 execute DB --remote --command "SELECT key_version, count(*) AS users FROM th_credential GROUP BY key_version"
```

When an old version has 0 users, delete its secret: `npx wrangler secret delete CREDENTIALS_KEY_V1`. If you delete
a key that rows still use, nothing crashes: those users are asked to enter their Tzivos Hashem password again.
If a key may have leaked, rotate, then delete the old secret right away. Users whose rows still used it will
reconnect, and no one can decrypt a stolen database dump without the deleted key.

`BETTER_AUTH_SECRET` signs session cookies. To rotate it, `npx wrangler secret put BETTER_AUTH_SECRET` with a new
value (`openssl rand -base64 32`). Everyone is signed out.

## Deploying by hand (without Actions)

```sh
npx wrangler d1 migrations apply DB --remote
openssl rand -base64 32 | tr -d '\n' | npx wrangler secret put CREDENTIALS_KEY_V1   # once
openssl rand -base64 32 | tr -d '\n' | npx wrangler secret put BETTER_AUTH_SECRET   # once
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put ANTHROPIC_API_KEY
pnpm worker:deploy        # = pnpm web:build && wrangler deploy
```

`pnpm worker:check` builds the bundle without deploying (`wrangler deploy --dry-run --outdir dist/worker`).

New migrations: add `migrations/000N_*.sql` (never edit an applied one). `scripts/auth-schema.ts` prints the SQL
Better Auth expects for this configuration. Re-run it after upgrading `better-auth`, and put any difference in a new
migration.

## Cost controls (Claude Haiku 5.5)

| Control | Value | Where |
|---|---|---|
| AI calls per user per UTC day | 20 | var `AI_DAILY_USER_LIMIT` |
| AI calls for the whole app per UTC day (kill switch; `0` turns AI off) | 300 | var `AI_DAILY_GLOBAL_LIMIT` |
| AI calls per user per 10 minutes | 10 | `LIMITS.rate.ai` in `worker/src/app.ts` |
| Crops per read-numbers call | 60 (≤ 64 KB and ≤ 600×300 px each) | `LIMITS` |
| Official-sheet photo | ≤ 1.5 MB and ≤ 2000 px long side (the UI sends ≤ 1600 px) | `LIMITS` |
| `max_tokens` | 1500 + 60 per crop (max 8000); 8000 for the official sheet | `scan/claude.ts` |
| Only accounts with a verified tzivoshashem.com login can use AI | | `/api/read-numbers`, `/api/scan-official` |

At Haiku 5.5 prices ($0.10 / $0.50 per million input / output tokens) a call costs well under a cent even at
its `max_tokens` ceiling. The global cap of 300 calls/day bounds the worst case at roughly $1–2 a day. Users who
hit a cap see a clear message and can still type numbers in by hand. The model is `DEFAULT_MODEL` in
`scan/claude.ts`; set the var `CLAUDE_MODEL` to override it.

Other limits: magic-link emails 5/hour per address and 20/hour per IP, plus Better Auth's own per-IP limiter.
Connect attempts: 10/hour per user. Saves: 30/hour per user. Site requests: 300/hour per user.

## Local development

- **Real Worker runtime, local D1:** create `.dev.vars` (gitignored):

  ```sh
  BETTER_AUTH_URL=http://localhost:8787
  BETTER_AUTH_SECRET=<openssl rand -base64 32>
  CREDENTIALS_KEY_V1=<openssl rand -base64 32>
  ANTHROPIC_API_KEY=<optional>
  ```

  Then run `npx wrangler d1 migrations apply DB --local` and `pnpm worker:dev`. Leave `RESEND_API_KEY` out: on
  localhost the magic link is printed in the wrangler console. This talks to the real tzivoshashem.com.
- **No secrets, no network:** `pnpm web:build && npx tsx web/demo-server.ts`, then open http://localhost:8788.
  This runs the real Worker code in Node with an in-memory D1 stand-in (node:sqlite plus the real migrations), a
  fake tzivoshashem.com built from the redacted samples, and a fake number reader. Sign in with any email. The
  link is printed in the terminal. Connect with the password `demo`.

## Known risk: tzivoshashem.com is itself behind Cloudflare

The site's bot protection might challenge or block requests that come from Cloudflare Workers. Worker egress
IPs are shared, and the requests don't come from a browser. Signs of this: "Could not reach tzivoshashem.com
(Login failed (HTTP 403))", or HTTP 503/429, or mission pages that come back as a challenge page. The CLI on a
home computer still works (`th print`, `th scan`, see README). Don't try to get around the site's protection.
This is a small nonprofit's server, and the app already writes slowly and only sends what changed.

## Security notes

- Accounts: Better Auth, magic link only. Links are single-use and expire after 10 minutes, and only a hash is
  stored. The emailed link opens a confirmation page, so email link scanners can't use up the token. Only the
  sign-in, verify, sign-out and get-session endpoints are exposed. Session cookies are `HttpOnly; Secure;
  SameSite=Lax` and last 30 days.
- The tzivoshashem.com username is always the account's verified email. The password is checked by logging in
  before it is saved. It is encrypted with AES-256-GCM, a random IV and AAD = user id + key version, and decrypted
  only to log in. The Worker keeps per-user site sessions in a bounded in-memory cache (20 min). It never keeps the
  password in memory and never shares a session between users. A disconnect in any isolate takes effect on the
  next request.
- Every child id is checked against the signed-in user's own `getChildren` (see
  `reference/docs/SECURITY_NOTES.md` #1).
- POSTs from other origins are refused (Origin / Sec-Fetch-Site), and Better Auth checks origins too. Every
  response is `no-store`, with `nosniff`, `X-Frame-Options: DENY`, HSTS and a strict CSP (`script-src 'self'`; the
  print page uses a nonce).
- The Worker never logs credentials, cookies, magic-link URLs (except the localhost dev logger) or mission HTML.
- `/api/apply` re-plans against the live site and refuses (409) if the plan differs from the one you reviewed.
