# Deploying the web app to Cloudflare

The app is one Cloudflare Worker (`worker/src/index.ts`, config in `wrangler.toml`) that serves the web UI
(`web/dist`, Workers static assets) and a small JSON API. Everything sits behind one parent password.

What runs where:

| Step | Where |
|---|---|
| Print sheets (`/print/<child>|all`) | Worker → tzivoshashem.com, HTML rendered in the Worker, printed by your browser |
| Find corners, read the QR, read checkboxes | **In the phone's browser** (photos never leave the phone) |
| Read handwritten numbers | Worker → Claude API (only small crops of the number boxes) |
| "Official sheet" fallback | Worker → Claude API (the whole photo) |
| Plan / apply writes | Worker → tzivoshashem.com (writes about 250 ms apart, then medals are recomputed and the week is re-fetched to verify) |

## 0. Prerequisites

- A Cloudflare account. The free plan works for light use. A Worker invocation on the free plan can make
  at most 50 outgoing requests. Applying a sheet makes about one request per change plus four. A sheet with
  more than about 45 changes therefore needs the paid Workers plan, or several smaller syncs: scan mid-week.
- `pnpm install` done in this repo (wrangler is a dev dependency, so use `npx wrangler …`).

## 1. Log in to Cloudflare

```sh
npx wrangler login
# or, non-interactive / CI:
export CLOUDFLARE_API_TOKEN=…   # token with "Edit Cloudflare Workers" permissions (incl. Workers KV Storage)
```

## 2. Create the KV namespace for sheet layouts

Printed layouts are stored by `layoutHash` so the scanner knows where every box is.

```sh
npx wrangler kv namespace create LAYOUTS
```

Copy the printed `id` into `wrangler.toml`, replacing the placeholder:

```toml
[[kv_namespaces]]
binding = "LAYOUTS"
id = "<the id from the command above>"
```

Also set `TIMEZONE` under `[vars]` to your family's time zone (for example `America/New_York` or
`Asia/Jerusalem`). The app never writes days after "today" in that zone.

## 3. Secrets

```sh
npx wrangler secret put TH_USER            # tzivoshashem.com parent username
npx wrangler secret put TH_PASS            # tzivoshashem.com password
npx wrangler secret put ANTHROPIC_API_KEY  # Claude API key (console.anthropic.com → API keys)
npx wrangler secret put APP_PASSWORD       # the password you'll type to open the app — make it long
# optional: a separate cookie-signing secret (otherwise derived from APP_PASSWORD)
npx wrangler secret put SESSION_SECRET
```

Changing `APP_PASSWORD` (or `SESSION_SECRET`) signs everyone out.

Optional var: `ANTHROPIC_MODEL` (default `claude-sonnet-5-5`).

## 4. Build and deploy

```sh
pnpm web:build && npx wrangler deploy
# same thing: pnpm worker:deploy
```

Wrangler prints the URL (`https://tzivoshashem-paper.<your-subdomain>.workers.dev`). Open it on your phone, sign in,
and add it to the home screen.

To check that the bundle builds without deploying: `pnpm worker:check`. It runs
`wrangler deploy --dry-run --outdir dist/worker`.

## 5. Recommended: put Cloudflare Access in front

The app password is a single shared secret. For a stronger gate, add **Cloudflare Zero Trust → Access →
Applications → Self-hosted**. Point it at the Worker's hostname and allow only your family's email addresses
(one-time PIN or Google login). Keep `APP_PASSWORD` as a second layer.

If you use a custom domain, you can also turn off the `workers.dev` route (`workers_dev = false` in
`wrangler.toml`) so the app is only reachable through Access.

## Local development

- **UI only, no secrets, no network:** `pnpm web:build && npx tsx web/demo-server.ts`. Then open
  http://localhost:8788 (password `demo`). This runs the real Worker code with a fake tzivoshashem.com built
  from the redacted samples and a fake number reader. Writes are not persisted, so every write shows as
  "unverified".
- **Real Worker locally:** create `.dev.vars` (gitignored) with `TH_USER=…`, `TH_PASS=…`,
  `ANTHROPIC_API_KEY=…` and `APP_PASSWORD=…`, then run `pnpm worker:dev`. Wrangler simulates KV locally.

## Known risk: tzivoshashem.com is itself behind Cloudflare

The site's bot protection might challenge or block requests that come from Cloudflare Workers. Worker egress
IPs are shared, and the requests don't come from a browser. Signs of this:

- "Could not sign in to tzivoshashem.com (Login failed (HTTP 403))", or HTTP 503 or 429
- mission pages that come back as a challenge page ("session expired?" errors right after a successful sign-in)

If this happens, the browser half of the app (printing via the CLI's PDFs, scanning) still works, but the
Worker can't reach the site. Fall back to the CLI on a home computer, which talks to the site from your own
IP:

```sh
th print all -o out/            # PDFs + layouts/<hash>.json
th scan photo.jpg               # dry run: shows the plan + --report out/report.html
th scan photo.jpg --yes         # write
th scan-official photo.jpg --child <id> --yes
```

Don't try to get around the site's protection. This is a small nonprofit's server, and the app already
writes slowly and only sends what changed.

## Security notes

- All routes, including the static UI, need the app session cookie (`HttpOnly; Secure; SameSite=Strict`,
  HMAC-signed, 30 days). The password is compared in constant time, and a wrong password gets a delay.
  POSTs from other origins are refused.
- Every response is `Cache-Control: no-store`. The Worker never logs credentials, cookies or mission HTML.
- The Worker only touches children returned by your own account's `getChildren` (see
  `reference/docs/SECURITY_NOTES.md` #1).
- `/api/apply` re-plans against the live site and refuses (409) if the plan differs from the one you
  reviewed.
