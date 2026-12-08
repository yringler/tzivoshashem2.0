# The tzivoshashem.com relay (Google Cloud Run)

`apps/relay` is a tiny stateless HTTP relay on Google Cloud Run (service `th-relay`, region `us-east4`). The two
Workers (`apps/sheets`, `apps/kids`) call tzivoshashem.com through it. It is optional: with no relay secrets the Workers
call the site directly, as before.

## Why it exists

tzivoshashem.com is itself behind Cloudflare. A request from a Cloudflare Worker to another Cloudflare zone always
carries a `CF-Worker` header that the Worker cannot remove, and the site's bot protection answers every such request
with **HTTP 403** (users see "Could not reach tzivoshashem.com (Login failed (HTTP 403))"). The same request from a
Google Cloud IP gets 200. So the Workers send the site calls to the relay, and the relay makes them from Google Cloud.

We have also asked the site's owners to allow-list our Workers with a WAF skip rule on `cf.worker.upstream_zone`
(our zone, `torahlearningtools.com`). If they do, the relay can be retired: see [Turning the relay off](#turning-the-relay-off).

## Architecture

```
phone ──HTTPS──▶ Worker (sheets / kids) ──HTTPS, sealed envelope──▶ th-relay (Cloud Run) ──HTTPS──▶ tzivoshashem.com
```

- The Worker builds the same request it would send to the site (method, path + query, headers, body), seals it with
  the shared key and POSTs it to `${TH_RELAY_URL}/v1/relay`.
- The relay opens it, checks it against a fixed allow-list (login, children, mission page, add/delete mission,
  medals recompute: six method + path pairs; anything else is 404 and never reaches the site), forwards only an
  allow-list of headers, and seals the site's answer (status, a few headers, every `Set-Cookie`, body) back.
- Stateless apart from a short in-memory list of recent request ids. One instance at most (`--max-instances=1`), scaled
  to zero when idle.

## Security model

The relay sees every parent's Tzivos Hashem password and session cookie in transit, so:

- **Encrypted envelope on top of HTTPS** (`packages/core/src/relayEnvelope.ts`, AES-256-GCM with a 32-byte shared key):
  - *The key never travels.* There is no key header. A request that decrypts is by definition from a Worker, and a
    request sent to the wrong place (a typo in the URL, a debugging proxy, a logged request) is unreadable.
  - *Replay protection.* Each request carries a timestamp (±2 minutes) and a unique id; the relay refuses ids it
    has already seen in that window. One instance means the list is complete.
  - *The response is sealed too.* It carries the family's admin key (in the login answer) and the site's
    `PHPSESSID` cookie, so it gets the same protection as the request.
  - *The response is bound to its request* (the request id is part of the authenticated data), so a response
    cannot be swapped onto another request.
- **Allow-list** of method + path and of forwarded headers; no open proxy.
- **No logging** of bodies, cookies, headers, query strings or the decrypted path: one line per request with
  method, `/v1/relay`, status, time and an error code.
- **Passwords only in memory, only in transit.** The relay stores nothing.
- **HTTPS** end to end (Cloud Run's `*.run.app` certificate, then tzivoshashem.com's).
- **Least privilege in GCP.** The relay runs as `th-relay-runtime`, which can read the one secret `th-relay-key` and
  nothing else. GitHub Actions deploys as `th-relay-deploy` through Workload Identity Federation (no JSON keys), and
  only from `yringler/tzivoshashem2.0` on `main`. Roles and doc links are in `scripts/setup-relay-gcp.sh`.
- **The key exists in three places only:** Secret Manager `th-relay-key`, and the Wrangler secret `TH_RELAY_KEY` of
  each Worker. The "Deploy relay" workflow generates it and moves it through pipes only. It is never in GitHub,
  never printed and never in a file.

## Cost

Cloud Run's free tier (per billing account, per month) is 2 million requests, 180,000 vCPU-seconds, 360,000
GiB-seconds and 1 GB of egress from North America. A family's session is a handful of requests of a few KB to a few
hundred KB, so expected use is a small fraction of that: **$0 in practice**. Other small items: Artifact Registry
keeps the relay images (0.5 GB free), Cloud Build has a free daily build allowance, and Secret Manager is free for up
to 6 active secret versions (rotations add versions, see below). The setup script adds a **$5/month budget alert**
(emails at 50%, 90% and 100%). A budget only alerts; it does not stop anything. The hard limits are `--max-instances=1`,
`--concurrency=80` and the Workers' own rate limits.

## Setup (once)

1. **Run the setup script** in [Cloud Shell](https://shell.cloud.google.com) as a project Owner, in a project with
   billing enabled:

   ```sh
   git clone https://github.com/yringler/tzivoshashem2.0 && cd tzivoshashem2.0
   PROJECT_ID=<your-project-id> GITHUB_REPO=yringler/tzivoshashem2.0 bash scripts/setup-relay-gcp.sh
   ```

   It is safe to re-run. It enables the APIs, creates the empty secret `th-relay-key`, the two service accounts, the
   Workload Identity Federation pool and provider, and the budget alert. It then prints four `gh variable set` lines.
2. **Set the four GitHub variables** it printed (repo → Settings → Secrets and variables → Actions → *Variables*, or
   run the printed `gh variable set` lines): `GCP_PROJECT_ID`, `GCP_WIF_PROVIDER`, `GCP_DEPLOY_SA`, `GCP_RUNTIME_SA`.
   They are not secret. The workflow reuses the existing secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
3. **Run "Deploy relay"** (Actions → Deploy relay → Run workflow, on `main`). It tests and builds the relay,
   generates the key into Secret Manager (first run only), deploys to Cloud Run, checks `/healthz`, and then puts
   `TH_RELAY_URL` and `TH_RELAY_KEY` on both Workers. From then on it runs by itself on pushes that change the relay.

That's all. There is no key to generate by hand and nothing to copy. The main Deploy workflow does not touch the relay
secrets, and Wrangler secrets survive `wrangler deploy`.

Note: each `wrangler secret put` makes a new deployment of the Worker's *current* version (same code, new secrets),
so a relay deploy restarts both Workers. Nobody is signed out.

**Check it works:** `cd apps/sheets && pnpm exec wrangler tail` (and the same in `apps/kids`), then connect or open a
week in the app. You should see normal 200s and no `Connection relay error: …` lines. In Cloud Run → `th-relay` → Logs you should see
`POST /v1/relay 200` lines (and nothing else about the request).

## Rotating the key

Actions → Deploy relay → Run workflow with **rotate_key** ticked. The workflow adds a new version of `th-relay-key`,
deploys a new relay revision (which reads `:latest`, the new key), checks it, and then puts the new key on both
Workers. Between the new revision taking traffic and the second Worker getting its key (a few seconds to about a
minute) the Workers still use the old key and their calls fail with `Connection relay error: unauthorized`. Users see a "try again" error
for that moment; nothing is lost. Rotate at a quiet time (not Friday afternoon).

Old versions stay enabled in Secret Manager; nothing uses them after a rotation. To tidy up (and stay within the 6
free active versions), disable or destroy them from Cloud Shell:

```sh
gcloud secrets versions list th-relay-key
gcloud secrets versions disable <old-version-number> --secret=th-relay-key
```

Don't disable the latest version, and don't add versions by hand: a relay instance that starts later reads `:latest`,
and the Workers only get a key from the workflow. If a key may have leaked, rotate.

## Turning the relay off

Delete the URL from both Workers. With `TH_RELAY_URL` empty they call tzivoshashem.com directly:

```sh
cd apps/sheets && pnpm exec wrangler secret delete TH_RELAY_URL
cd ../kids && pnpm exec wrangler secret delete TH_RELAY_URL
# optional: also delete TH_RELAY_KEY in both, and the Cloud Run service:
gcloud run services delete th-relay --region us-east4
```

A later run of "Deploy relay" (a push that changes `apps/relay`, or a manual run) turns it back on. To retire it for
good, also delete `.github/workflows/deploy-relay.yml`.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| "Deploy relay" fails at `google-github-actions/auth` | GitHub variables not set, or run from a branch other than `main` (the provider only accepts `main`) |
| Deploy fails with a permission error on Cloud Build / `actAs` | The Cloud Build service account lacks `roles/run.builder`; re-run the setup script (it prints which account builds) |
| Workers log `Connection relay error: unauthorized` or `bad_response` | Key mismatch: re-run "Deploy relay" (it re-pushes the key that the relay is using) |
| `Connection relay error: stale` | The clocks disagree by more than 2 minutes (should not happen on Cloudflare/Google) |
| `Connection relay error: misconfigured` | `TH_RELAY_URL` is not a bare `https://` origin or `TH_RELAY_KEY` is not base64 of 32 bytes; re-run "Deploy relay" |
| 403 again, through the relay | The site now blocks Google Cloud IPs too; turn the relay off and talk to the site owners |
