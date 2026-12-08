# Deploying the web app to Cloudflare

The app is one Cloudflare Worker (`apps/sheets/worker/src/index.ts`, config in `apps/sheets/wrangler.toml`). It
serves the web UI (`apps/sheets/web/dist`, Workers static assets) and a JSON API. Anyone can sign up with a magic
link. Run the `wrangler` commands below from `apps/sheets/` (that is where `wrangler.toml` is); the D1 migrations
stay in the repository root's `migrations/` (`migrations_dir = "../../migrations"`).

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

A second Worker, the kids' missions site (`apps/kids`, `tzivoshashem-kids`), can run next to it on a sibling
subdomain with the same D1 database and secrets. It is optional and off until you turn it on: see
[The kids app](#the-kids-app-my-missions) below.

## Deploying with GitHub Actions (recommended)

Pushes to `main` run `.github/workflows/deploy.yml`: install, `pnpm typecheck`, `pnpm test`, `pnpm build`,
`pnpm check` (`wrangler deploy --dry-run` for both Workers), then, in `apps/sheets`, `wrangler d1 migrations apply
DB --remote` and `wrangler deploy`, and `wrangler deploy` in `apps/kids`. Generated secrets are created on the first deploy and never leave Cloudflare
(`.github/scripts/worker-secrets.sh`).

A second workflow, `.github/workflows/deploy-relay.yml` (**Deploy relay**), deploys the tzivoshashem.com relay to Google
Cloud Run and gives both Workers its URL and key; it runs only when `apps/relay` changes. See [RELAY.md](RELAY.md).

### One-time setup

1. **Cloudflare resources** (from a computer with `pnpm install` done; `cd apps/sheets && pnpm exec wrangler login` first):

   ```sh
   cd apps/sheets
   pnpm exec wrangler d1 create tzivoshashem          # → database_id
   pnpm exec wrangler kv namespace create LAYOUTS     # → id
   ```

   Paste both ids into `apps/sheets/wrangler.toml` (`[[d1_databases]] database_id` and `[[kv_namespaces]] id`). Also set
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

   Commit `apps/sheets/wrangler.toml`.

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

To see which versions are still in use (from `apps/sheets/`):

```sh
pnpm exec wrangler d1 execute DB --remote --command "SELECT key_version, count(*) AS users FROM th_credential GROUP BY key_version"
```

When an old version has 0 users, delete its secret: `pnpm exec wrangler secret delete CREDENTIALS_KEY_V1`. If you delete
a key that rows still use, nothing crashes: those users are asked to enter their Tzivos Hashem password again.
If a key may have leaked, rotate, then delete the old secret right away. Users whose rows still used it will
reconnect, and no one can decrypt a stolen database dump without the deleted key.

`BETTER_AUTH_SECRET` signs session cookies. To rotate it, `pnpm exec wrangler secret put BETTER_AUTH_SECRET` with a new
value (`openssl rand -base64 32`). Everyone is signed out.

## Deploying by hand (without Actions)

```sh
cd apps/sheets
pnpm exec wrangler d1 migrations apply DB --remote
openssl rand -base64 32 | tr -d '\n' | pnpm exec wrangler secret put CREDENTIALS_KEY_V1   # once
openssl rand -base64 32 | tr -d '\n' | pnpm exec wrangler secret put BETTER_AUTH_SECRET   # once
pnpm exec wrangler secret put RESEND_API_KEY
pnpm exec wrangler secret put ANTHROPIC_API_KEY
pnpm run deploy           # = web/build.ts && wrangler deploy  (from the root: pnpm -F @th/sheets-app run deploy)
```

`pnpm check` (root) builds the bundle without deploying (`wrangler deploy --dry-run --outdir dist/worker` in
`apps/sheets`). Note `pnpm deploy` without `run` is a pnpm built-in, not this script.

New migrations: add `migrations/000N_*.sql` (never edit an applied one). `scripts/auth-schema.ts` prints the SQL
Better Auth expects for this configuration. Re-run it after upgrading `better-auth`, and put any difference in a new
migration.

## Cost controls (Claude Haiku 5.5)

| Control | Value | Where |
|---|---|---|
| AI calls per user per UTC day | 20 | var `AI_DAILY_USER_LIMIT` |
| AI calls for the whole app per UTC day (kill switch; `0` turns AI off) | 300 | var `AI_DAILY_GLOBAL_LIMIT` |
| AI calls per user per 10 minutes | 10 | `LIMITS.rate.ai` in `apps/sheets/worker/src/app.ts` |
| Crops per read-numbers call | 60 (≤ 64 KB and ≤ 600×300 px each) | `LIMITS` |
| Official-sheet photo | ≤ 1.5 MB and ≤ 2000 px long side (the UI sends ≤ 1600 px) | `LIMITS` |
| `max_tokens` | 1500 + 60 per crop (max 8000); 8000 for the official sheet | `packages/scan/src/claude.ts` |
| Only accounts with a verified tzivoshashem.com login can use AI | | `/api/read-numbers`, `/api/scan-official` |

At Haiku 5.5 prices ($0.10 / $0.50 per million input / output tokens) a call costs well under a cent even at
its `max_tokens` ceiling. The global cap of 300 calls/day bounds the worst case at roughly $1–2 a day. Users who
hit a cap see a clear message and can still type numbers in by hand. The model is `DEFAULT_MODEL` in
`packages/scan/src/claude.ts`; set the var `CLAUDE_MODEL` to override it.

Other limits: magic-link emails 5/hour per address and 20/hour per IP, plus Better Auth's own per-IP limiter.
Connect attempts: 10/hour per user. Saves: 30/hour per user. Site requests: 300/hour per user.

## Local development

- **Real Worker runtime, local D1:** create `apps/sheets/.dev.vars` (gitignored):

  ```sh
  BETTER_AUTH_URL=http://localhost:8787
  BETTER_AUTH_SECRET=<openssl rand -base64 32>
  CREDENTIALS_KEY_V1=<openssl rand -base64 32>
  ANTHROPIC_API_KEY=<optional>
  ```

  Then, in `apps/sheets`, run `pnpm exec wrangler d1 migrations apply DB --local --persist-to ../../.wrangler/state`
  and `pnpm dev` (from the root: `pnpm -F @th/sheets-app dev`; http://localhost:8787). The local D1 state lives in
  the root `.wrangler/state`, so other apps on the same database can share it. Leave `RESEND_API_KEY` out: on
  localhost the magic link is printed in the wrangler console. This talks to the real tzivoshashem.com.
- **No secrets, no network:** `pnpm -F @th/sheets-app demo`, then open http://localhost:8788.
  This runs the real Worker code in Node with an in-memory D1 stand-in (node:sqlite plus the real migrations), a
  fake tzivoshashem.com built from the redacted samples, and a fake number reader. Sign in with any email. The
  link is printed in the terminal. Connect with the password `demo`.

## The kids app ("My Missions")

`apps/kids` is a second Worker, `tzivoshashem-kids`: a site where children tick off their own missions. It has no
AI, no KV, no print or scan, and it never un-ticks anything. It uses **the same D1 database** (accounts, sessions,
saved Tzivos Hashem passwords) and **the same generated secrets** as the sheets Worker, so a family connects once.
Migrations are still applied only by the sheets app's deploy.

### Where it lives: a sibling subdomain

The kids app is served on `kids.torahlearningtools.com`, next to the sheets app on `missions.torahlearningtools.com`
(both Cloudflare Custom Domains via `routes` in each `wrangler.toml`, `workers_dev = false`). With
`COOKIE_DOMAIN = "torahlearningtools.com"` on **both** Workers, Better Auth sets the session cookie with
`Domain=torahlearningtools.com`, so signing in on either app signs you in on both. Empty `COOKIE_DOMAIN` means
host-only cookies (each app signs in separately); that is what `localhost` and `*.workers.dev` get (a cookie cannot
be shared across `workers.dev`, and the Worker refuses `COOKIE_DOMAIN = "workers.dev"`).

The Workers check the value at start-up: `COOKIE_DOMAIN` must be the app's own host or a parent of it (taken from
`BETTER_AUTH_URL`), otherwise every request gets `503 server_misconfigured`. Changing `COOKIE_DOMAIN` signs
everyone out once (their old cookies were host-only). A browser that kept such an old host-only cookie would send it before the
shared one (same name, older), and Better Auth reads the first, so it would stay signed out even after a good magic
link. Both Workers therefore expire host-only Better Auth cookies on sign-in, sign-out and any 401
(`expireHostOnlyAuthCookies` in `packages/server/src/auth.ts`).

### One-time setup

1. **Custom domain**: already configured: `routes = [{ pattern = "kids.torahlearningtools.com", custom_domain = true }]`
   in `apps/kids/wrangler.toml`. Wrangler creates the DNS record and certificate on the first deploy (the
   `CLOUDFLARE_API_TOKEN` already has Zone · Workers Routes: Edit on the zone).
2. **`[vars]`**: already set in both files:

   | Var | kids | sheets |
   |---|---|---|
   | `BETTER_AUTH_URL` | `https://kids.torahlearningtools.com` | `https://missions.torahlearningtools.com` |
   | `EMAIL_FROM` | `My Missions <admin@mail.torahlearningtools.com>` | `Mission Sheets <admin@mail.torahlearningtools.com>` |
   | `EMAIL_REPLY_TO` | `admin@torahlearningtools.com` | `admin@torahlearningtools.com` |
   | `COOKIE_DOMAIN` | `torahlearningtools.com` | `torahlearningtools.com` |
   | `TRUSTED_ORIGINS` | `https://missions.torahlearningtools.com` | `https://kids.torahlearningtools.com` |
   | `SHEETS_APP_URL` | `https://missions.torahlearningtools.com` | – |
   | `TIMEZONE` | fallback only; the phone sends its own date and zone | `America/New_York` |

   Both use the same D1 `database_id`.
3. **Cloudflare API token**: the existing token already covers a second Worker (Workers Scripts: Edit). If you
   restricted it to one Worker, widen it.
4. **Secrets**: nothing to do; the kids Worker deploys on every push to `main`.
   - **New installation** (nothing deployed yet): the first deploy generates `CREDENTIALS_KEY_V1` and
     `BETTER_AUTH_SECRET` once and writes the same value to both Workers. `RESEND_API_KEY` is copied to both;
     `ANTHROPIC_API_KEY` only to the sheets Worker.
   - **Existing installation** (the sheets Worker already has its generated secrets, the kids Worker has none):
     Cloudflare secrets cannot be read back, so they cannot be copied to the new Worker. *Bootstrap generated
     secrets* detects this and pairs automatically: it writes a new `CREDENTIALS_KEY_V<n+1>` and a new
     `BETTER_AUTH_SECRET` to both Workers. Effects: everyone is signed out once; a saved password sealed with an
     older key shows "Ask a parent" (reconnect) in the kids app until the sheets app re-seals it with the new key on
     its next use, or the parent re-enters the password in the kids app. Older `CREDENTIALS_KEY_V*` stay on the
     sheets Worker only; delete them as described under *Rotating the credentials key* when no rows use them.

From then on every deploy checks that both Workers have the same highest `CREDENTIALS_KEY_V*` and both have
`BETTER_AUTH_SECRET`, and fails otherwise (fix: **Actions → Pair kids app secrets**, type `PAIR`). The **Rotate
credentials key** workflow adds the next version (the highest on either Worker, plus one) to both Workers.

### By hand

```sh
cd apps/kids
pnpm exec wrangler deploy                      # after pnpm build (root) or: pnpm -F @th/kids-app build
# Shared secrets: the SAME values as the sheets Worker. If you generated those in CI you cannot read them back:
# write one new value to both Workers instead (this is what the pair workflow does), e.g.
v="$(openssl rand -base64 32 | tr -d '\n')"
for app in ../sheets .; do printf '%s' "$v" | (cd "$app" && pnpm exec wrangler secret put CREDENTIALS_KEY_V2); done
v="$(openssl rand -base64 32 | tr -d '\n')"
for app in ../sheets .; do printf '%s' "$v" | (cd "$app" && pnpm exec wrangler secret put BETTER_AUTH_SECRET); done
unset v
pnpm exec wrangler secret put RESEND_API_KEY
```

(Use the next unused `CREDENTIALS_KEY_V<n>`.) Or, from the repository root with `CLOUDFLARE_API_TOKEN` set:
`.github/scripts/worker-secrets.sh pair`.

### Limits and behaviour worth knowing

- Writes: only the current week and the two weeks before it, never a future day, never a delete or a lower
  number. If tzivoshashem.com refuses a write to a past week, the kids app shows that week read-only from then on.
- Rate limits (per user): magic links shared with the sheets app (5/hour per address, 20/hour per IP), connect
  10/hour, saves 120 requests/hour and 600 marks/day, week and children reads 400/hour. One save per child at a time.
- No data about children is stored: the Worker reads the week from tzivoshashem.com on each request.
- Shabbos and Yom Tov: the phone shows a rest screen from candle lighting to nightfall (plus 30 minutes) and sends
  nothing. This is a courtesy computed on the device from its time zone, not a server-side block.

### Local development

- **No secrets:** `pnpm -F @th/kids-app demo` → http://localhost:8789 (see README for options).
- **Real Worker runtime, shared local D1:** create `apps/kids/.dev.vars` with `BETTER_AUTH_URL=http://localhost:8790`
  and the **same** `BETTER_AUTH_SECRET` and `CREDENTIALS_KEY_V1` as `apps/sheets/.dev.vars`, then
  `pnpm -F @th/kids-app dev` (port 8790; the local D1 state in the root `.wrangler/state` is shared with
  `pnpm -F @th/sheets-app dev` on 8787). Leave `COOKIE_DOMAIN` unset. Browsers do not separate cookies by port,
  so with the same `BETTER_AUTH_SECRET` one sign-in on `localhost` covers both apps.

## Known risk: tzivoshashem.com is itself behind Cloudflare

The site's bot protection might challenge or block requests that come from Cloudflare Workers. Worker egress
IPs are shared, and the requests don't come from a browser. Signs of this: "Could not reach tzivoshashem.com
(Login failed (HTTP 403))", or HTTP 503/429, or mission pages that come back as a challenge page. The CLI on a
home computer still works (`th print`, `th scan`, see README). Don't try to get around the site's protection.
This is a small nonprofit's server, and the app already writes slowly and only sends what changed.

This does happen: the site answers every Worker request with 403. The fix is a small relay on Google Cloud Run that
the Workers call instead, set up once with `scripts/setup-relay-gcp.sh` and deployed by the **Deploy relay** workflow
(`.github/workflows/deploy-relay.yml`). See [RELAY.md](RELAY.md) for why, the security model, cost, setup, key
rotation and how to turn it off. Without it (no `TH_RELAY_URL` / `TH_RELAY_KEY` Worker secrets) the Workers call the
site directly.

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
