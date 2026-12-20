# Kids' Missions site: implementation plan

Status: plan for the first implementation pass. Product spec: `docs/KIDS_APP_DESIGN.md` (cited as "design §n").
API contract: `apps/kids/shared/contract.ts` (was `docs/kids-api-contract.ts` before the restructure).

## 0. Owner decisions (these override the design doc where they differ)

| Question (design §12) | Decision | Consequence in this plan |
|---|---|---|
| 11 Window | Current site week + the 2 before it. Writes allowed in the whole window. If the official site refuses a past-week write, show that week read-only. | `KIDS_LIMITS.weeksBack = 2`; `WeekStatus 'closed'` (§2.6) |
| 12 Un-check | **Revised 2026-12-08:** a child can untick a box by tapping it again, like on the official site. Before it is sent, a second tap just takes the tap back; after it is saved, a tap queues an untick (`checked: false`). Numbers still only go up. | Check marks carry `checked`; the planner emits `deleteDaily` / `deleteWeekly` only for a ticked box the request asks to untick (§2.5) |
| 13 Lowering a saved number | Not allowed at all (follows from 12). No parent-gated correction. | Server rejects `not_higher`; parent area links to the official site |
| 18 Shabbos screen | In the MVP, time-zone default city. | `calendar/shabbos.ts` (§3.6) |
| 20 Deployment | Separate Worker on a sibling subdomain. Same D1 and secrets as the existing app. | `apps/kids` with its own `wrangler.toml` (§1.4) |
| Cross-subdomain auth | Better Auth cookie config from an env var (`COOKIE_DOMAIN`). Unset = host-only cookies, works on one host and on localhost. | `@th/server/auth` (§2.3) |

Other defaults taken without asking (cheap to change): "I'm done!" ticks "Report Missions" (design §3.6);
sound on by default at low volume; all three language modes ship (they are CSS + label order only); Rubik for
Hebrew labels behind one CSS variable.

---

## 1. Monorepo layout

### 1.1 Target tree

Internal packages are **source-only** (no build step): each `package.json` `exports` points at `.ts` files.
esbuild, wrangler, vitest and tsx all consume TypeScript directly, and `tsc` resolves `exports` to `.ts`
targets under both `NodeNext` and `Bundler` resolution. Subpath exports let browser bundles import
`@th/core/jdn` without pulling in `node-html-parser`.

```
pnpm-workspace.yaml            packages: ["packages/*", "apps/*"]
package.json                   private root: scripts only + shared devDependencies
tsconfig.base.json             the strict options every tsconfig extends (today's root compilerOptions)
vitest.config.ts               one root run over every package and app
migrations/                    UNCHANGED location. One schema, applied only by the sheets app's deploy
reference/                     unchanged (samples are read by @th/testing)
scripts/auth-schema.ts         imports @th/server/auth
docs/

packages/
  core/      @th/core      today's core/ → src/. + NEW src/kids.ts (window, kids planner, verifier)
  print/     @th/print     today's print/ → src/
  scan/      @th/scan      today's scan/ → src/ (src/testing/synth.ts stays a subpath export)
  server/    @th/server    shared Worker code, extracted from worker/src (see 1.2)
  testing/   @th/testing   today's test/ → src/ (FakeD1, fake site, samples) + NEW stateful fake site
                           devDependency only; never imported by runtime code

apps/
  sheets/    @th/sheets-app  today's worker/ + web/ + wrangler.toml (the paper print/scan app)
    wrangler.toml            name = "tzivoshashem-paper" (unchanged), migrations_dir = "../../migrations"
    worker/src/              app.ts (routes, AI, print, plan/apply), index.ts, imageInfo.ts, validate.ts (sheet parts)
    web/                     index.html, style.css, build.ts, demo-server.ts, src/
  kids/      @th/kids-app    NEW
    wrangler.toml            name = "tzivoshashem-kids"
    shared/contract.ts       the API contract (from docs/kids-api-contract.ts)
    worker/src/              kids Worker (section 2)
    web/                     kids UI (section 3): index.html, style.css, manifest.webmanifest, build.ts, src/
    demo-server.ts           no-secrets demo (section 5)
    scripts/glossary-check.ts
  cli/       @th/cli         today's cli/ → src/  (bin "th")
```

The paper app is named `apps/sheets` rather than `apps/scan`, so it is not confused with `packages/scan` (the CV
library). Its Worker name, URL and D1/KV bindings do not change.

### 1.2 What goes into `@th/server`

Everything both Workers need, moved out of `worker/src` with no behaviour change (except the additions marked NEW):

| File | Content |
|---|---|
| `env.ts` | `SharedEnv`: `DB`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `RESEND_API_KEY`, `EMAIL_FROM`, `TIMEZONE`, `CREDENTIALS_KEY_V*`, NEW `COOKIE_DOMAIN`, NEW `TRUSTED_ORIGINS` |
| `auth.ts` | today's `auth.ts`. NEW: `crossSubDomainCookies` and `trustedOrigins` from env (§2.3); `confirmUrl`; `AUTH_ROUTES` |
| `pages.ts` | `confirmPage(params, { appName })` (title parameterised) |
| `crypto.ts`, `email.ts`, `lru.ts` | unchanged |
| `store.ts` | unchanged + NEW optional `cost` argument on `rateLimit` (counts n units in one UPSERT) |
| `http.ts` | `HttpError`, `BASE_HEADERS`, `json`, `html`, `withHeaders`, `readJson`, `originGuard` (the POST Origin / Sec-Fetch-Site check), `baseErrorResponse` (maps HttpError, BadRequest, AuthError, ConfigError, CredentialKeyError, EmailError; apps wrap it for their own errors, e.g. Anthropic in the sheets app) |
| `site.ts` | `createSiteSessions(deps)`: the per-user `TzivosHashemClient` cache, `siteFor`, `withSite`, `familyChildren`, `ownChild`, `fetchWeek`, `connect(password)`, `invalidate`, `isRejection`, `siteError`. Lifted verbatim out of `createApp`'s closure |
| `children.ts` | `summarizeChildren` (NEW fields `rankOrd`, `gender`; the sheets app ignores them) |
| `today.ts` | `todayJdnIn(tz, now)` (moved) + NEW `resolveToday(headers, env, now)` (§2.4) |
| `validate.ts` | generic validators (`obj`, `optBool`, `missionKey`, `childIdOf`, `jdnOf`, `BadRequest`). Sheet/plan validators stay in `apps/sheets` |
| `handlers.ts` | NEW: `handleAuth`, `handleConnect`, `handleMagicLinkGuard` so both apps mount identical auth and connect routes |

`@th/server` depends on `@th/core` and `better-auth`. Types: `@cloudflare/workers-types`.

### 1.3 tsconfig, vitest, scripts

- `tsconfig.base.json`: today's strict options (`strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`,
  `noFallthroughCasesInSwitch`, `skipLibCheck`, `noEmit`, target ES2023). Every other tsconfig `extends` it.
- Per package/app (each has a `typecheck` script, `tsc --noEmit -p <file>`):

  | tsconfig | module / resolution | lib / types | include |
  |---|---|---|---|
  | `packages/{core,print,scan,testing}`, `apps/cli` | NodeNext | ES2023 + DOM, `node` | `src` (tests included, as today) |
  | `packages/server` | Bundler | ES2023, `@cloudflare/workers-types` | `src`, excluding tests |
  | `apps/*/tsconfig.worker.json` | Bundler | ES2023, `@cloudflare/workers-types` | `worker/src`, `shared`, excluding tests |
  | `apps/*/tsconfig.web.json` | Bundler | ES2022 + DOM, no types | `web/src`, `shared` (kids: `jsx: react-jsx`, `jsxImportSource: preact`) |
  | `apps/kids/tsconfig.node.json` | Bundler | ES2023 + DOM, `node` + `@cloudflare/workers-types` | worker and web tests, `demo-server.ts`, `web/build.ts`, `scripts/` |

  The sheets app keeps today's coverage during the move (its tests, `build.ts` and `demo-server.ts` are not
  type-checked today). Adding a `tsconfig.node.json` there is a follow-up, not part of the move. The kids app
  type-checks everything from the start.
- Root `package.json` scripts:

  ```jsonc
  "typecheck": "pnpm -r --no-bail typecheck",
  "test":      "vitest run",
  "build":     "pnpm -r build",                     // sheets web + kids web
  "check":     "pnpm -r check",                     // wrangler deploy --dry-run for both Workers
  "th":        "tsx apps/cli/src/index.ts"          // cwd stays the repo root (.env, -o out/)
  ```

  `typecheck:all`, `web:build` and `worker:*` become aliases for one release (`pnpm -F @th/sheets-app …`) and are
  then dropped. README and DEPLOY.md are updated in the same commit as the move.
- `vitest.config.ts`: `include: ['packages/*/src/**/*.test.ts', 'apps/*/{worker,web,shared}/**/*.test.ts',
  'apps/cli/src/**/*.test.ts']`, `testTimeout: 60_000`, Node environment. Kids UI tests are pure logic, so no
  DOM environment is needed.
- Dependencies move to the package that imports them: `node-html-parser` → core; `@hebcal/core`, `qrcode`,
  `@fontsource/*`, `playwright` → print; `@anthropic-ai/sdk`, `fast-png`, `jpeg-js`, `jsqr` → scan;
  `better-auth` → server; `preact`, `@hebcal/core`, `@fontsource/rubik` → kids. Shared dev tools stay at the
  root: `typescript`, `vitest`, `tsx`, `esbuild`, `wrangler`, `@cloudflare/workers-types`, `@types/node`.

### 1.4 Wrangler

`apps/sheets/wrangler.toml` = today's file with paths adjusted (`main = "worker/src/index.ts"`,
`[assets] directory = "web/dist"`, `migrations_dir = "../../migrations"`) plus two new vars: `COOKIE_DOMAIN`
and `TRUSTED_ORIGINS` (both empty by default).

`apps/kids/wrangler.toml`:

```toml
name = "tzivoshashem-kids"
main = "worker/src/index.ts"
compatibility_date = "2026-11-25"
compatibility_flags = ["nodejs_compat"]          # Better Auth (AsyncLocalStorage)

[assets]
directory = "web/dist"
binding = "ASSETS"
run_worker_first = true

[[d1_databases]]                                  # SAME database as the sheets app
binding = "DB"
database_name = "tzivoshashem"
database_id = "00000000-0000-0000-0000-000000000000"
migrations_dir = "../../migrations"               # for local --local applies only; CI applies via the sheets app

[vars]
BETTER_AUTH_URL = "https://kids.example.org"
EMAIL_FROM = "My Missions <signin@example.org>"
TIMEZONE = "America/New_York"                     # fallback only; see §2.4
COOKIE_DOMAIN = ""                                # e.g. "example.org" once both apps are on one custom domain
TRUSTED_ORIGINS = ""                              # e.g. "https://sheets.example.org"
SHEETS_APP_URL = ""                               # parent-area links to connect/disconnect/delete
# Secrets: BETTER_AUTH_SECRET, CREDENTIALS_KEY_V*, RESEND_API_KEY (no ANTHROPIC_API_KEY, no KV).
```

Local dev with both apps sharing one local D1: each app's `dev` script runs
`wrangler dev --persist-to ../../.wrangler/state` (sheets on 8787, kids on 8790).

### 1.5 GitHub Actions

`deploy.yml`:

- **test job**: `pnpm install --frozen-lockfile` → `pnpm -F @th/print exec playwright install --with-deps chromium`
  → `pnpm typecheck` → `pnpm test` → `pnpm build` → `pnpm check`.
- **deploy job**: install → `pnpm build` → migrations (`pnpm -F @th/sheets-app exec wrangler d1 migrations apply DB
  --remote`, the only place they are applied) → deploy sheets → deploy kids → pair secrets → sync provider
  secrets (`RESEND_API_KEY` to both, `ANTHROPIC_API_KEY` to sheets only).

**Secrets problem.** Today `CREDENTIALS_KEY_V1` and `BETTER_AUTH_SECRET` are generated inside Cloudflare and
cannot be read back, so they cannot be copied to a second Worker. New rule: a generated secret is always
written to **both** Workers in the same step, from one in-memory value that is never printed.

- Bootstrap step: list secret names on both Workers. If a name is missing on both, generate it and put it to
  both. If it is present on one and missing on the other, fail with "run the Pair kids app secrets workflow".
- New `pair-kids-secrets.yml` (manual, input `PAIR`), run once when the kids app is first deployed against an
  existing installation:
  1. Add `CREDENTIALS_KEY_V<max+1>` to both Workers. Older versions stay on the sheets Worker only. A row
     sealed with an older version gives `reconnect` in the kids app until the sheets app re-seals it on use
     or the parent re-enters the password in the kids app; either way it is re-sealed with the shared key.
  2. Put a new `BETTER_AUTH_SECRET` to both. Everyone is signed out once. Documented in DEPLOY.md.
- `rotate-credentials-key.yml`: max version computed across both Workers; the new key is put to both.
- Later option: Cloudflare Secrets Store (account-level secrets bound to both Workers) instead of pairing.

### 1.6 Steps for the move (tests green after every step)

Run `pnpm install && pnpm typecheck && pnpm test` after each step and commit each step separately. Imports are
rewritten mechanically: `'../core/x.js'` / `'../../core/x.js'` → `'@th/core/x'`, and so on.

0. Baseline: `pnpm install`, `pnpm typecheck:all`, `pnpm test`. Record the test count; it must match after step 9.
1. Add `pnpm-workspace.yaml` and `tsconfig.base.json`. The root tsconfig extends the base. No moves yet.
2. `git mv core packages/core/src`. Add `packages/core/package.json` (`exports: {".": "./src/index.ts",
   "./*": "./src/*.ts"}`) and its tsconfig. The root gets the dependency `"@th/core": "workspace:*"`. Rewrite
   imports in print/scan/cli/worker/web/test.
3. `git mv test packages/testing/src`. Fix `samples.ts` (`../../../reference/samples/`) and `d1.ts`
   (`MIGRATIONS_DIR` → `../../../migrations/`). Rewrite imports.
4. `print` → `packages/print/src`; 5. `scan` → `packages/scan/src` (the `testing/synth` subpath stays).
6. Create `packages/server`: move `auth, crypto, email, lru, store, pages` and `crypto.test.ts`; extract
   `http.ts`, `site.ts`, `children.ts`, `today.ts`, `validate.ts` (generic part) and `env.ts` out of
   `worker/src/app.ts`. `app.ts` imports them. **No behaviour change**: `worker/src/app.test.ts` passes unchanged
   apart from import paths.
7. `worker/`, `web/`, `wrangler.toml` → `apps/sheets/`. Fix `web/build.ts` and `demo-server.ts` paths and the
   wrangler paths. Run `pnpm -F @th/sheets-app check`. Bundle size should not change (±1 KB).
8. `cli` → `apps/cli/src`. Root `th` script; `bin` moves to `apps/cli/package.json`. Fix the samples path in
   `commands/print.ts`.
9. Move dependencies to their packages (1.3), remove the root `include`/`exclude` tsconfig, and add the root
   scripts. Update CI (1.5) and README/DEPLOY.md. Move `docs/kids-api-contract.ts` →
   `apps/kids/shared/contract.ts`, and scaffold `apps/kids` (package.json, tsconfigs, wrangler.toml, an empty
   Worker returning 404, an empty web build) so the build agents start from a green tree.
10. Additions to shared code needed by the kids app, each with tests: `rateLimit` cost; `COOKIE_DOMAIN` /
    `TRUSTED_ORIGINS` in `createAuth` (the sheets app's delete-account cookie clearing also sends `Domain=`
    when set); `resolveToday`; `summarizeChildren` extra fields; `@th/core/kids` (§2.5); stateful fake site
    (§5).

Steps 0–9 are one agent (the restructure). Step 10 can be done by the restructure agent or by the kids Worker
agent first thing.

---

## 2. Kids Worker (`apps/kids/worker/src`)

### 2.1 Files

```
index.ts         export default { fetch } using createKidsApp(defaultDeps)
app.ts           createKidsApp(deps): origin guard → auth routes → /auth/confirm → static assets (CSP) → session → routes
routes.ts        handlers: me, connect (shared), children, week, marks
toKidsWeek.ts    MissionWeek + today + status → contract KidsWeek (writable flags, placement, role, active)
marks.ts         flush pipeline (2.5)
validate.ts      untrusted MarksRequest → core KidsMarkInput[] (strict, no casts)
locks.ts         per-isolate "one flush per child" lock + closed-week memory (TtlLru)
limits.ts        KIDS_RATE buckets
app.test.ts      HTTP-level tests with FakeD1 + fake site
marks.test.ts    pipeline tests with the stateful fake site
```

`Deps` = `{ newClient, now, emailSender?, log, demo?: boolean }`. There are no AI deps.

### 2.2 Routes

| Route | Auth | Notes |
|---|---|---|
| `GET /*` (static) | none | `ASSETS`, `withHeaders` + kids CSP (below). SPA fallback: unknown non-API paths → `/index.html` |
| `/api/auth/*` (allow-list) | Better Auth | shared `handleAuth` (same 4 routes, same magic-link rate limits) |
| `GET /auth/confirm` | none | shared `confirmPage({ appName: 'My Missions' })` |
| `GET /api/me` | session | `MeResponse` |
| `POST /api/th/connect` | session | shared `handleConnect`; `connect` bucket (10/h) |
| `GET /api/children` | session | `ChildrenResponse`; `kidsRead` bucket |
| `GET /api/week/:childId?week=` | session | `WeekResponse`; `ownChild` → window check → fetch → `toKidsWeek` |
| `POST /api/marks` | session | `MarksResponse` (2.5) |

There is deliberately no disconnect, account deletion, removal, AI, print or layout route. Parent-area links
send the parent to the sheets app for those.

Headers are the same as the sheets app (`no-store`, `nosniff`, `X-Frame-Options: DENY`, HSTS). The CSP is
`default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self' https://stats.torahlearningtools.com;
connect-src 'self' https://stats.torahlearningtools.com; font-src 'self'; manifest-src 'self'; object-src 'none';
frame-ancestors 'none'; base-uri 'none'; form-action 'self'` (the stats host is the page-view counter loaded by
`web/stats.js`: Counterscale, no cookies, off inside the Android and family apps). Inline SVG elements need nothing extra. `Permissions-Policy` turns off camera,
microphone and geolocation.

### 2.3 Auth reuse and cross-subdomain cookies

- Same `createAuth` from `@th/server`. Per request: `baseURL = BETTER_AUTH_URL` (the kids origin).
- `COOKIE_DOMAIN` set → `advanced.crossSubDomainCookies = { enabled: true, domain: COOKIE_DOMAIN }`.
  `createAuth` throws `ConfigError` unless the `baseURL` host equals the domain or ends with `.${domain}`, and it
  refuses `workers.dev` / `pages.dev` (public suffixes). Unset → host-only cookies, exactly as today (one host,
  localhost and demo all work).
- `trustedOrigins = [baseURL, ...TRUSTED_ORIGINS.split(',')]` (trimmed, `https://` origins only, except
  localhost).
- The session cookie name and `BETTER_AUTH_SECRET` are the same in both apps, so a session made on one
  subdomain is valid on the other. Each Worker still refuses cross-origin POSTs to itself (`originGuard`); the
  UIs only ever call their own origin.
- Magic links from the kids app point at the kids `/auth/confirm`. `confirmPage` already accepts only
  relative `callbackURL`s.
- Tests: `Set-Cookie` has `Domain=example.org` when `COOKIE_DOMAIN=example.org` and the base URL is
  `https://kids.example.org`; no `Domain` when it is unset; a session cookie issued by an auth instance with the
  sheets origin is accepted by the kids app (same secret and DB); misconfigured domain → 503
  `server_misconfigured`.

### 2.4 "Today" per user (replaces the global `TIMEZONE` here)

`resolveToday(req.headers, env, now)` in `@th/server/today.ts`:

1. `tz` = `X-Client-TZ` if `Intl.DateTimeFormat` accepts it (cached validity per isolate), else none.
2. `clientJdn` = `X-Client-Date` if it is `YYYY-MM-DD` and a real date.
3. `utcJdn` = JDN of `now`'s UTC date. Real civil dates on Earth are in `[utcJdn − 1, utcJdn + 1]`.
4. If `tz` is set: `tzJdn = todayJdnIn(tz, now)`. If `clientJdn === tzJdn` → `{todayJdn: tzJdn, source: 'client'}`;
   otherwise the device clock is wrong → `{tzJdn, 'timezone'}`.
5. Else if `clientJdn` is within `[utcJdn − 1, utcJdn + 1]` → `{clientJdn, 'client'}`.
6. Else → `todayJdnIn(env.TIMEZONE || 'America/New_York', now)`, `'server_default'`.

A client can therefore move "today" by at most one day from the true date somewhere on Earth. On top of that,
the live page is the final authority: `future` cells have no task id and cannot be written whatever today is.
The sheets app keeps `TIMEZONE` for now. Moving it to `resolveToday` (its web UI sending the same headers) is a
small follow-up.

### 2.5 `POST /api/marks`: validate → throttled writes → one medals call → re-fetch verify

Pure logic lives in **`packages/core/src/kids.ts`** (tested without HTTP):

```ts
export const KIDS_WEEKS_BACK = 2;
export interface KidsWindow { startJdn: Jdn; endJdn: Jdn; currentWeekStartJdn: Jdn; weekStartJdns: readonly [Jdn, Jdn, Jdn] }
export function kidsWindow(todayJdn: Jdn): KidsWindow;
export function isWeekInWindow(weekStartJdn: Jdn, w: KidsWindow): boolean;
/** The only ops the kids planner can produce. A type-level guarantee that no delete exists. */
export type KidsOp = WriteOp; // deletes only for unticked boxes; setNumber only raises
export type KidsMarkInput = /* structurally the contract's Mark, minus clientMarkId; index used to correlate */;
export type KidsVerdict = { i: number; status: 'write'; op: KidsOp } | { i: number; status: 'already' } | { i: number; status: 'rejected'; reason: KidsRejectReason };
export function planKidsMarks(live: MissionWeek, marks: KidsMarkInput[], opts: { todayJdn: Jdn; window: KidsWindow }): KidsVerdict[];
export function verifyKidsMarks(after: MissionWeek, written: { i: number; op: KidsOp }[]): Set<number /* verified i */>;
export function cellWritable(...)/itemWritable(...): boolean;  // shared with toKidsWeek, so flags and enforcement never drift
export function isReportMission(m: Mission): boolean;          // section "Report Your Missions Daily" or name "Report Missions" (normalised)
```

`planKidsMarks` rules, per mark, in order:

1. Live control lookup **by `taskId`**: a daily cell with that `taskId` whose `jdn === dayJdn`, or a weekly
   mission with that `taskId`. Not found → `not_found`. Kind differs → `kind_mismatch`. (`missionKey` is only a
   cross-check and is logged as a diagnostic if it differs.)
2. A duplicate target in the same request → `duplicate`.
3. Daily: `dayJdn` outside `[window.startJdn, todayJdn]` → `outside_window`; `jdn > today` or `future` →
   `future`; `unavailable` → `unavailable`.
4. Weekly: `disabled || mechunachId !== null` → `read_only`; `activeRange` not `isRangeActive(range,
   weekStartJdn, today)` → `inactive`.
5. Check marks: already checked → `already`; otherwise `addDaily` / `addWeekly`. **`jdn`, `mechunachId` and
   `childId` come from the live page**, never from the request.
6. Number marks: value not an integer in 1..999 → `invalid_value`; `value <= (live ?? 0)` → `already` if
   equal, `not_higher` if lower; otherwise `setNumber`.

Worker pipeline (`marks.ts`):

1. `originGuard`, session, verified email.
2. Body ≤ 16 KB; `validate.ts` parses it: `childId`, `weekStartJdn` (a Friday), 1..30 marks, `clientMarkId`
   regex, known `kind`. Any violation → 400 `bad_request` (whole request).
3. Rate limits: `kidsFlush` (1 unit) and `kidsMarks` (`cost = marks.length`). 429 `rate_limited` + `Retry-After`.
4. Per-isolate lock `userId:childId`; busy → 409 `busy`, `retryAfter: 2`. Released in `finally`. This is not
   cross-isolate; that is acceptable because writes are idempotent (a tick or untick sets a state; numbers only rise).
5. `ownChild` (404 `not_your_child`). `resolveToday` → `kidsWindow`. Week not in window → 403
   `outside_window`.
6. Closed-week memory hit (`userId:childId:weekStart`) → every mark `rejected week_closed`, and the response
   carries the freshly fetched week.
7. `fetchWeek(childId, weekStartJdn)` (the core helper, which throws `WeekMismatchError` → 502
   `site_changed`; a parse error → 502 `site_changed`).
8. `planKidsMarks`. Writes: `applyPlan`-style loop over the planned `KidsOp`s (a local `applyOps(client, ops)`).
   A delete is only ever planned for a box the request unticks (`checked: false`) and the live page shows ticked.
   The client is constructed with `writeDelayMs: 250`, as in the sheets app.
9. If at least one write succeeded: `updateMedalsRanks(childId)` once (errors are swallowed → no award).
10. If anything was written: re-fetch the week and `verifyKidsMarks` → `saved` / `unverified`. Write errors →
    `failed`. If nothing was written, the validation fetch is the returned week.
11. **Closed-week detection**: week is a past week (`weekStartJdn < currentWeekStartJdn`), ≥ 1 write
    attempted, and **zero** writes saved → remember it as closed (TtlLru, 6 h, 2 000 entries) and return
    `week.status = 'closed'`. A current-week failure never closes a week.
12. Awards: `medal = !!res.medal`; if `res.rank` is truthy, refresh children (bypass the 5-minute cache) and
    return the new rank name/ord.
13. Response: `results` (request order), `week` (via `toKidsWeek`), `today`, `awards`.

Subrequest budget per flush: ≤ 1 login + 2 page fetches + 30 writes + 1 medals + 1 children ≈ 35, inside the
free plan's 50. Wall time ≤ about 9 s for 30 marks.

**What can be removed, in layers** (revised 2026-12-08: boxes can be unticked; numbers are still additive):

1. The contract expresses a removal only as `checked: false` on a check mark; a missing `checked` means tick.
2. The planner rebuilds every delete from the live page, and only for a ticked, writable box (same window, future,
   read-only, inactive and closed-week rules as a tick).
3. Numbers must be strictly higher than the live value, and never 0.
4. A test asserts the kids Worker sources contain no raw `delete_functions` call and no `allowRemovals`.
5. HTTP tests assert tick-only flows never reach `/delete_functions.php`, and no request ever sends `add_mark`
   with value 0.

### 2.6 `GET /api/week/:childId` and `GET /api/children`

- `week` query: a 7-digit JDN (other formats → 400). It is normalised with `weekStartFriday`; it must be in
  `window.weekStartJdns`, otherwise 403 `outside_window`. Omitted → the current week.
- `toKidsWeek(week, today, window, closed)`:
  - `writable` on box/number cells: `cellWritable` = in window, not future, and the week is open.
  - On weekly items: `itemWritable` = not read-only, active, and the week is open.
  - `placement`: read-only → `pesukim`; `jdn === weekStart + 1` → `shabbos`; else `week`.
  - `role: 'report'` from `isReportMission`.
  - `pictureUrl` is dropped (never shown, never loaded).
- An empty `missions` list → 200 with `items: []` (the UI shows "no missions"). A throw from the page → 502
  `site_changed`.
- Children: `summarizeChildren` → `KidChild` (no last name, school, city or grade), the site's order, plus
  `today` and `window`.

### 2.7 Rate limits (`limits.ts`, `app_rate_limit` table; keys end in `:<userId>`, so account deletion clears them)

| Bucket | Rule | Counts |
|---|---|---|
| `kidsRead` | 400 / hour | children + week reads (each week read is one official-site page fetch) |
| `kidsFlush` | 120 / hour | POST /api/marks requests |
| `kidsMarks` | 600 / day | marks submitted (cost = batch size), design §8.3 |
| `connect` | 10 / hour | shared with the sheets app's bucket name, so attempts in both apps count together |
| magic links | 5/h per email, 20/h per IP | shared buckets, as today |

### 2.8 Worker tests (minimum)

Ownership (another family's child → 404, and no site call for it); window (3-weeks-back week → 403; a daily
mark on a day before `startJdn` → `outside_window`); future day → `future`; additive (lower → `not_higher`,
0 → 400, no delete call ever); `already`; `not_found` after the week changes; read-only and inactive items;
duplicate; > 30 marks → 400; full flush on the stateful fake site → `saved` + the fresh week shows the marks;
fake site returning `false` for a past week → `failed` + `status: 'closed'`, and the next flush rejects with
`week_closed`; medals called exactly once per flush with writes and never without; rank award re-reads
children; `resolveToday` table tests; rate limit 429; busy lock; cookie domain tests (2.3); CSP header on
`index.html`.

---

## 3. Kids frontend (`apps/kids/web`)

### 3.1 Framework: Preact (+ hooks), JSX through the existing esbuild setup

The sheets UI is vanilla TS with an `h()` helper, and it redraws by clearing and rebuilding DOM. The kids UI
has far more live state: about 30–60 tiles, each with a 5-state machine, a debounced queue, a server response
that redraws the whole week without disturbing tiles still in flight, animations that must not restart on
redraw, sheets/dialogs, and three tabs. Doing that by hand means writing a keyed diff.

Preact 10 is about 4.5 KB gzipped, needs no `eval` (fits the strict CSP), works with the same esbuild
bundler (`jsx: 'automatic', jsxImportSource: 'preact'`), and has good strict TS types. No router library, no
state library: one small store module (`subscribe`/`getState`/`setState` + a `useStore(selector)` hook).
Svelte was rejected: it adds a compiler plugin to the build, and the team already writes TSX-like code. Bundle
budget: `app.js` ≤ 130 KB gzipped, including `@hebcal/core`. The build prints the size and fails above budget.

### 3.2 Layout

```
apps/kids/web/
  index.html              <html dir="rtl" lang="he"> shell, <div id="app">, /app.js, /style.css, manifest link
  manifest.webmanifest    name, short_name, display: standalone, theme/background colours, icons (SVG)
  style.css               logical properties only; CSS variables for palette, child tint, --font-he-label
  build.ts                esbuild → web/dist (app.js, style.css, index.html, manifest, fonts/), size budget
  src/
    main.tsx              boot: prefs → /api/me → screen; error boundary → "resting"
    api.ts                typed fetch over KidsEndpoints; adds CLIENT_DATE/TZ headers; ApiError{status, code, retryAfter}; keepalive option
    clock.ts              now() (uses MeResponse.demo.nowIso offset when present), localIsoDate(), deviceTz()
    prefs.ts              localStorage: lastChildId, child colours, mute, langMode (versioned key "kids:v1:prefs")
    store/
      store.ts            tiny store + useStore hook
      app.ts              screen state machine (signIn | inbox | connect | picker | day | week | parent | askParent | resting | shabbos)
      weeks.ts            per child+week cache of KidsWeek; load policy (current first, older on demand, refetch if tab returns after > 3 min)
      queue.ts            persistent mark queue (pure core + storage adapter), see 3.5
      flusher.ts          flush scheduler per child; triggers; backoff; reconcile
    model/                PURE, unit-tested
      dayItems.ts         KidsWeek + dayJdn → sections → tiles (daily cells for that day; Shabbos-placed weekly items on the Shabbos day)
      weekItems.ts        Week tab: star strip (mandatory daily, 7 dots, count toward 5), weekly items by section, active only, pesukim row
      ribbon.ts           continuous day strip over the window: chips, week dividers, progress per day, future locked
      tileState.ts        server cell + queue entry → 'empty' | 'held' | 'saving' | 'saved' | 'failed' | 'locked'
      pesukim.ts          "Learn: Possuk <name>-<part>" parser; fallback plain list
    content/
      glossary.ts         entries + normalise() + lookupItem()/lookupSection() (3.4)
      strings.ts          every UI string as { he, en } (no string literals in components)
    icons/
      icons.ts            IconName union + SVG bodies (3.5)
      Icon.tsx            <svg viewBox="0 0 64 64" class={`icon icon--${state}`}> + body; mirror class for directional icons
    calendar/
      hebrew.ts           Hebrew weekday names/letters, Hebrew date in letters (HDate + gematriya), English date
      shabbos.ts          lock computation (3.7)
      cities.ts           IANA tz → representative city (lat, lon, elevation, tzid, il)
    feedback/
      sound.ts            Web Audio pop / chime / done phrase; mute; haptics (navigator.vibrate)
    ui/
      components/         Header, SyncCloud, DayRibbon, SectionHeader, Tile, Counter, NumberPadSheet, HelpBubble,
                          DoneButton, Celebration, StarStrip, WeekSwitcher, BottomTabs, Label (two lines, lang/dir), Avatar
      screens/            SignIn, CheckInbox, Connect, Picker, Day, Week, ShabbosLock, AskParent, Resting,
                          ParentGate, ParentArea, ClosedWeekRibbon (component)
```

Tests next to the code (`*.test.ts`): `model/*`, `content/glossary`, `icons/icons`, `store/queue`,
`store/flusher` (with a fake api and fake timers), `calendar/*`, and `clock`.

### 3.3 RTL and bilingual

- `langMode`: `he-en` (default, `dir=rtl`), `en-he` (`dir=ltr`), `he` (`dir=rtl`, English lines hidden). Set on
  `<html>` (`dir`, `lang`, `data-lang-mode`). The parent sets it in the parent area.
- `<Label he en />` always renders two block lines, each with its own `lang` and `dir`. Order and size come from
  CSS (`[data-lang-mode=en-he] .label { flex-direction: column-reverse }`). We never write a mixed-language
  sentence.
- Site text (fallback names, descriptions, parsha, child names) is rendered in `<bdi dir="auto">`.
- Logical CSS only (`margin-inline-start`, `inset-inline-end`, `text-align: start`). A unit test checks
  `style.css` with a regex for `left|right` in layout properties.
- Directional icons (`prev`, `next`, `take-back`) get `.icon--mirror` (`transform: scaleX(-1)` under
  `[dir=rtl]`).
- Western digits everywhere in counters and the number pad. Hebrew letters only in dates.
- Fonts are self-hosted: Rubik 400/700, Hebrew + Latin subsets (`@fontsource/rubik`), copied by `build.ts` like
  the sheets app's Noto fonts. `--font-he-label: 'Rubik'` is the one variable to switch to Frank Ruhl Libre
  (later).

### 3.4 Glossary module (`content/glossary.ts`)

```ts
export interface GlossaryEntry { names: string[]; campaign?: string; he: string; en: string; icon: IconName }
export interface SectionEntry { names: string[]; he: string; en: string; icon: IconName; accent: SectionAccent; hidden?: true }
export function normalise(s: string): string;   // NFKC, lower-case, strip nikud/teamim U+0591–U+05C7, punctuation (incl. geresh/gershayim, *), collapse spaces
export function lookupItem(name: string, campaign: string | null): ItemLabel;
export function lookupSection(name: string): SectionLabel;
export type ItemLabel = { kind: 'glossary'; he: string; en: string; icon: IconName } | { kind: 'fallback'; text: string; dir: 'rtl' | 'ltr'; icon: IconName };
```

- Match order: exact normalised name + campaign → exact name → prefix match for known families
  (`Learn: Possuk`, `והלכת בדרכיו -`). The `key` is never used.
- Fallback: the site name as a single line, `dir` from its first strong character, icon from `CAMPAIGN_ICONS`
  (design §7.3) or `mission-generic`. Nothing is ever hidden for lack of an entry.
- Seed: every item and section in design §7.3 (about 55 items, 13 sections), with the design's Hebrew/English
  labels. The "Report Your Missions Daily" section is `hidden` (it is the done button).
- `glossary.test.ts`: every fillable item and every section of the sample week resolves to `kind: 'glossary'`;
  `normalise` cases (nikud, gershayim, trailing `*`); unknown name → fallback with the campaign icon.
- `scripts/glossary-check.ts`: `--sample` (default) or `--live` (uses `TH_USER`/`TH_PASS`, CLI-style client,
  read-only). Prints unmatched names/sections for every child and the three weeks.

### 3.5 Icon module (`icons/icons.ts`)

- `export type IconName = 'washing-cup' | 'pushka' | …` (literal union) and
  `export const ICONS: Record<MvpIconName, string>` holds the inner SVG markup for a 64×64 viewBox. An
  `ICON_ALIASES: Record<Exclude<IconName, MvpIconName>, MvpIconName>` maps every name the design lists but the
  MVP does not draw yet onto the nearest drawn icon (for example `tehillim` → `harp`, `shul-sun` → `shul`), so the
  glossary uses final names from day one. `resolveIcon(name)` returns a drawn icon; unknown → `mission-generic`.
- Authoring conventions (enforced by `icons.test.ts`):
  - ink strokes use `stroke="currentColor"`, 3 px, round caps/joins (set on the wrapper `<svg>`);
  - each filled shape carries `class="f"` and its fill colour;
  - no `<script>`, `on*=`, `href`, `<image>`, `<foreignObject>`, `style=` or text elements;
  - every body parses as XML;
  - every `IconName` resolves.
- States from one drawing via CSS: `.icon--empty .f { fill-opacity: .25 }`, `.icon--done` (full colour),
  `.icon--locked { opacity: .45 } .icon--locked .f { fill: none }`.
- Rendered with `dangerouslySetInnerHTML` from these **compile-time constants only** (never from site data). The
  test above is the guard.
- MVP set (hand-authored, real drawings, starting from the five reference icons in design §7.2):
  - **Sections**: `sunrise`, `siddur`, `bedtime`, `pesukim`, `calendar-week`, `challah`, `new-moon`, `shul`,
    `shabbos-table`, `menorah`, `megaphone`, `medal-scroll`, `section-generic`, `report`.
  - **Common items**: `sunrise-heart`, `washing-cup`, `shirt`, `tzitzis`, `sefer`, `harp`, `pushka`,
    `siddur-sun`, `pencil-notebook`, `shema`, `two-seforim`, `play-screen`, `candles`, `torah-scroll`,
    `music-notes`, `clock`, `coins`, `dreidel`, `apple-bubble`, `broom`.
  - **Campaign fallbacks**: `checklist`, `three-seforim`, `heart-link`, `calendar-star`, `apple`, `footsteps`,
    `mission-generic`.
  - **Actions/states**: `tick`, `take-back`, `cloud-ok`, `cloud-sending`, `cloud-waiting`, `cloud-off`,
    `try-again`, `lock-small`, `star-must`, `star-big`, `medal`, `rank-chevrons`, `plus`, `minus`, `backspace`,
    `ok`, `prev`, `next`, `today-sun`, `week-star`, `help`, `sound-on`, `sound-off`, `grown-up`,
    `switch-child`, `resting`.

  That is about 67 drawings. The rest of design §7.3 (~25) are aliases until drawn.

### 3.6 Offline queue, take-back window, flushing (`store/queue.ts`, `store/flusher.ts`)

Queue entry: `{ clientMarkId, userId, childId, weekStartJdn, mark: Mark, state: 'held' | 'queued' | 'sending'
| 'failed', heldUntil, attempts, queuedAt }`. It is stored in `localStorage["kids:v1:queue"]` as
`{ userId, entries }`. It contains only ids and values: no names, no mission text.

- **Tap (check)**: create an entry in state `held` with `heldUntil = now + 5 s`. The tile shows "just tapped
  ↶". Tapping again while `held` deletes the entry, so nothing is ever sent.
- **Counter**: one entry per `(childId, taskId, dayJdn)`. Each tap replaces the value and resets `heldUntil`.
  "−" works freely down to the saved value (the server value), never below. If the result equals the saved
  value, the entry is deleted.
- **Number pad**: an entry is created only on ✓ with a value greater than the saved value. Empty/0/not higher →
  the sheet closes and nothing is queued.
- `held → queued` when `heldUntil` passes. Every mutation is persisted at once, so a closed tab keeps held marks;
  on the next start, expired held entries count as queued.
- **Flush triggers** (per child, one in flight, at most 30 marks and one week per request; several weeks →
  sequential requests): 5 s after the last tap; leaving the day or tab; switching child; "I'm done!" (skips
  hold); `visibilitychange → hidden` / `pagehide` (skips hold, `fetch(..., { keepalive: true })`); `online`;
  app start; after the Shabbos lock ends. **Paused while the Shabbos lock is on.**
- **Responses**: `saved` / `already` → remove the entry, tile saved (`already` without celebration).
  `rejected` → remove, tile back to empty (`not_found` also triggers a week reload). `failed` / `unverified` →
  `attempts++`; the first time it is re-queued for the next flush automatically, after that it stays `failed`
  (tile "!" + try again, tap = re-queue). `week.status === 'closed'` → the closed ribbon shows, the week's
  entries are dropped, and the week is remembered as closed for the session. The week is always redrawn from
  `response.week`.
- **Errors**: network error before a response → entries back to `queued`, cloud off, retry on `online` or
  with backoff (5 s → 60 s). A network error after sending (unknown outcome) → re-fetch the week and
  reconcile: marks the week shows as done are `saved`, the rest go back to `queued`. 401 → keep everything,
  "ask a parent" screen, resume after sign-in (last child/day kept in `sessionStorage`). 409
  `not_connected`/`reconnect` → same, leading to the connect screen. 429/`busy` → wait `retryAfter`.
  `outside_window` / `not_your_child` → drop silently.
- **Window/account hygiene**: at start and before each flush, entries whose day or week is outside the window
  (computed from the last `today` the server reported) are dropped silently. If `/api/me.userId` differs from
  the queue's `userId`, the queue is discarded. Parent "Sign out" clears all `kids:*` storage.
- Sync cloud = derived state: `off` (`navigator.onLine` false or last request failed on the network),
  `sending` (in flight), `waiting` (held/queued entries), `ok`.

### 3.7 Screens (MVP)

| Screen | Notes |
|---|---|
| SignIn / CheckInbox | Better Auth magic link (`callbackURL: '/'`); child hint line; disclaimer |
| Connect | password only, username = email (read-only); same copy as the sheets app; skipped when `me.connected` |
| Picker | avatars in the site's order with the last child moved first and marked; colour by position (8 colours), remembered; rank chevron + name; skipped with one child; a child whose week has `items: []` or a `no_missions` error is greyed. Lock icon → parent gate |
| Day | header (child tint, avatar → picker, cloud, mute, ?); parsha label; continuous ribbon (window, future locked + "not yet" bounce, "that's all" end marker, arrows + swipe, progress rings); tiles grouped by section with section header icon; counters; Shabbos-placed weekly items on the Shabbos day; "Fill in yesterday?" banner; "I'm done!" button = the report cell for that day (a flush + the report mark + the celebration card; it also works without a report item); the closed-week ribbon makes everything read-only |
| Week | 3-position switcher following the Day tab's week; star strip (tap a row → sheet with 7 day buttons for that mission); weekly items (`placement: 'week'`, `active` only) grouped by section; number items open the pad; pesukim as one collapsed row → plain read-only list (the badge shelf comes later) |
| NumberPadSheet | on-screen pad, ≤ 3 digits, quota bar + star, soft caps (minutes > 300, counts > 100 → "That many?") |
| Counter | − / + with tally dots; soft cap above 20 |
| HelpBubble | the full site description in `dir=auto`, with a large icon |
| Celebrations | tile pop/tick; section done (once per section per day); day done card with tally; medal card; rank card (new rank name); `prefers-reduced-motion` → still versions |
| ShabbosLock | still screen, no sound/animation/network; Shabbos or Yom Tov text |
| AskParent / Resting / NoInternet card | per design §3.8 |
| ParentGate | hold the lock 2 s → type a number given in words (random 11–99, words in the current language); 3 wrong → 60 s lockout; closes on leave or after 2 min idle |
| ParentArea | sign out (clears device storage); language mode; sound default; links: tzivoshashem.com (corrections), sheets app (connect/disconnect/delete) when configured; last error details; the "unofficial helper" note and a Shabbos-screen disclaimer |

**Shabbos/Yom Tov lock (`calendar/shabbos.ts`).** Pure function
`lockState(now: Date, city: City): { locked: false } | { locked: true; kind: 'shabbos' | 'yomtov'; until: Date }`
using `@hebcal/core` (`HDate`, `HebrewCalendar` with `il` from the city, `Zmanim` for sunset and nightfall).
The lock runs from candle lighting (sunset − 18 min) on Friday or erev Yom Tov until nightfall (tzeis, 8.5°) at
the end, chaining Yom Tov into Shabbos and the second day in the diaspora. With the default city it is padded
30 min at each end. `cities.ts` maps about 90 IANA zones (and zone families such as `America/Indiana/*`) to
representative cities; an unknown zone falls back to its standard (non-DST) UTC offset as the longitude, a
northern or southern mid-latitude by the zone's DST season, and a wider 90 min pad. Checked at start, every 60 s,
and on `visibilitychange`. While locked the app makes no network requests: boot, week loads, reconciles and
flushes wait until the lock lifts (under the demo server only `/api/me` runs, to learn the demo clock). Tests use fixed dates: a Friday 18:00 in New York, Yom Tov running into Shabbos, the second
day of Yom Tov in New York versus Jerusalem, and Motzei Shabbos unlocked.

---

## 4. MVP scope (this pass) vs later

**In this pass**

- Restructure into the workspace (§1.6), CI for both Workers, secrets pairing workflow, DEPLOY.md section.
- Kids Worker: every contract endpoint, the server rules in §2.5–2.7, `resolveToday`, cookie-domain config, tests.
- `@th/core/kids` pure rules + tests; stateful fake site; kids demo server.
- UI: every screen in §3.7, all four item kinds, ribbon over the three-week window, Week tab with star strip,
  take-back window, persistent queue, sync cloud, I'm done + celebrations, generic medal/rank cards, the parent
  gate and area, error/offline/expired/resting screens, the closed week ribbon, the Shabbos/Yom Tov lock with
  the zone's default city, all three language modes, Rubik self-hosted, synthesized sounds + haptics + mute,
  manifest (SVG icon).
- Glossary seeded for every item and section in the sample week, plus name/campaign fallback.
- About 67 hand-authored icons (§3.5) + aliases + `mission-generic` fallback.

**Later**

- Parent-set Shabbos city and finer zmanim; `apple-touch-icon` PNGs and a service worker for an offline start.
- The rest of the icon set (about 25 aliased names) and a review of the drawings and Hebrew wording by an
  educator.
- "My Pesukim" badge shelf with stars; named medals; a rank ladder view.
- "Read to me" recorded audio; child-chosen colour/emblem; per-child picture code.
- Optional parent review queue before sending.
- Glossary updates without a deploy; parents reporting an unlabeled item.
- Isolate cache of the verified week so that the next flush skips its validation fetch (design §8.3,
  optional).
- Cross-isolate flush lock (D1 lease row) if `busy` collisions show up in logs.
- Sheets app: use `resolveToday`; a `tsconfig.node.json` for its tests and scripts.
- Cloudflare Secrets Store instead of pairing; dark theme; seasonal headers.

---

## 5. Demo / dev mode without secrets (`apps/kids/demo-server.ts`)

Same pattern as `web/demo-server.ts` (moving to `apps/sheets/web/demo-server.ts`): the real kids Worker app in
Node, `FakeD1` + the real migrations, the console email sender, a fixed clock, and a fake tzivoshashem.com that
intercepts only `tzivoshashem.com` in `globalThis.fetch`.

```
pnpm -F @th/kids-app demo        # = build web + tsx demo-server.ts → http://localhost:8789
  --now=2026-12-06T17:00:00Z     # fake clock for server AND client (MeResponse.demo.nowIso); default as shown
  --closed-past-weeks            # the site refuses writes to past weeks → exercises the closed-week path
  --latency=400                  # ms per fake site request (shows saving states)
  --fail-rate=0.1                # random write failures (shows "try again")
```

Sign in with any email (the link is printed in the terminal), then connect with the password `demo`. The three
sample children all work.

**Stateful fake site** (`packages/testing/src/statefulFakeSite.ts`, wrapping `createFakeSite`; also used by the
kids Worker tests):

- State: `Map<childId, Map<"taskId:jdn", true | number>>`. `add_daily_task_mark2`, `add_task_mark` and
  `add_mark` update it and return `1`, or `false` when `closedPastWeeks` is set and the `jdn` is before the
  current week. Delete functions are recorded and **throw in tests** (a kids test must never reach them).
- `getMissionPage` builds the HTML for the requested `d=` week from the sample:
  1. `shiftWeekHtml(sampleHtml, deltaDays)` rewrites every JDN in `span.dMarkID` ids, `input.textInput` ids,
     `input.box-check` values, `li[data]` ranges, the `#previous` href and the header `data-date`.
  2. `materialiseDays(html, todayJdn)` turns `future` cells on days ≤ today into box cells (reusing the row's
     taskId), and cells after today into future cells.
  3. `applyState(html, state)` sets `:1` on mark ids, `checked` on box-checks and `value` on number inputs.
  All three are implemented with `node-html-parser`, so the output goes through the real parser. Unit tests
  check that `parseMissionPage(shifted)` gives the expected `weekStartJdn` and that marks round-trip.
- `updateMedalsRanks` returns `{ medal: { subject_id: 1 } }` on every 10th call with writes and `{}` otherwise,
  so the medal card can be seen. `rankEvery` is an option for the rank card.
- `getChildren` = the sample's 3 children.

The UI's demo awareness is limited to using `MeResponse.demo.nowIso` as its clock (Shabbos lock testing:
`--now=2026-12-11T22:00:00Z`). There is no other demo branch in UI code.

---

## 6. Work split for the build agents

| Agent | Owns | Starts from |
|---|---|---|
| Restructure | §1 steps 0–10 | today's tree; done when `pnpm typecheck && pnpm test && pnpm build && pnpm check` pass and the kids skeleton exists |
| Kids Worker | `apps/kids/worker`, `packages/core/src/kids.ts`, the stateful fake site, `demo-server.ts`, `wrangler.toml`, CI/DEPLOY.md additions | `apps/kids/shared/contract.ts` |
| Kids UI | `apps/kids/web`, `apps/kids/scripts/glossary-check.ts` | the contract. Until the Worker lands, a contract-typed in-memory mock api (`web/src/api.mock.ts`, test-only) |

Contract changes go through one commit that touches both sides.

## 7. Commands (after the restructure)

```sh
pnpm install
pnpm typecheck                     # every package and app (tsc --noEmit per tsconfig)
pnpm test                          # vitest, all packages and apps
pnpm build                         # sheets web + kids web → apps/*/web/dist
pnpm check                         # wrangler deploy --dry-run for both Workers
pnpm -F @th/kids-app demo          # kids UI with the fake site, http://localhost:8789
pnpm -F @th/sheets-app demo        # paper app demo, http://localhost:8788
pnpm -F @th/kids-app dev           # wrangler dev, local D1 shared with the sheets app (--persist-to ../../.wrangler/state)
pnpm th children                   # CLI, unchanged usage
```
