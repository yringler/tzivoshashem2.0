# Tzivos Hashem paper-sheet sync

Kids fill out their weekly Tzivos Hashem mission sheet on **paper**. A photo of it is read and synced to tzivoshashem.com.

The web app is multi-user: anyone signs in with a magic link (their tzivoshashem.com email), connects their
Tzivos Hashem account once (password stored encrypted), and prints/scans for their own children. It is an
unofficial helper, not affiliated with Tzivos Hashem.

```
print (PDF/HTML, ArUco corners + QR) → kid marks it → phone photo → CV reads boxes, Claude reads numbers
  → diff against live week → parent reviews → additive writes → verify
```

A pnpm workspace. Internal packages have no build step: their `exports` point straight at the `.ts` files
(`@th/core/jdn`, `@th/scan/pipeline`, …), and tsc, vitest, tsx, esbuild and wrangler all read TypeScript directly.

| Dir | What |
|---|---|
| `packages/core/` (`@th/core`) | Unofficial site client, mission-page parser, JDN helpers, sync planner, shared print⇄scan contract (`layout.ts`). Portable: Node, Workers and the browser. |
| `packages/print/` (`@th/print`) | Mission week → sheet layout (mm) → HTML (and a PDF via Playwright in Node). |
| `packages/scan/` (`@th/scan`) | Pure-TS CV: ArUco detection, homography, QR, box fill ratios. `claude.ts` reads digits and the official sheet. `toSheet`/`report` turn readings into a sheet and a review page. |
| `packages/server/` (`@th/server`) | Worker code shared by the apps: Better Auth setup, credential encryption, D1 store, email, HTTP helpers and errors, per-user tzivoshashem.com sessions (`site.ts`), validators, "today". |
| `packages/testing/` (`@th/testing`) | Test helpers only: FakeD1 (node:sqlite + the real migrations), a fake tzivoshashem.com, the samples. |
| `apps/cli/` (`@th/cli`) | `th children \| week \| mark \| print \| scan \| scan-official`. |
| `apps/sheets/` (`@th/sheets-app`) | The paper app: Cloudflare Worker `tzivoshashem-paper` (`worker/`, `wrangler.toml`; Better Auth magic-link accounts on D1, per-user encrypted site credentials, AI quotas) and the mobile web UI (`web/`). Scanning runs in the phone's browser. |
| `apps/kids/` (`@th/kids-app`) | "My Missions", the kids' site for ticking off missions on a phone or tablet: Cloudflare Worker `tzivoshashem-kids` on a sibling subdomain (same D1 and secrets as the sheets app), Preact UI in English, with Hebrew on mission names where kids know the Hebrew word. Additive only, the current week and the two before it, with a Shabbos/Yom Tov rest screen. API contract: `apps/kids/shared/contract.ts`. Spec: `docs/KIDS_APP_DESIGN.md`, plan: `docs/KIDS_APP_PLAN.md`, screenshots: `docs/kids-screenshots/`. |
| `migrations/` | D1 schema (`wrangler d1 migrations apply DB`, applied by the sheets app's deploy). |
| `reference/` | The original reverse-engineering kit: docs and redacted samples. |
| `docs/` | `DEPLOY.md` (Cloudflare), `VERIFY_LIVE.md` (checking the open questions against your own account), and the kids site's design and plan. |

## Quick start

```bash
pnpm install
cp .env.example .env            # TH_USER, TH_PASS, ANTHROPIC_API_KEY (CLI only; optional CLAUDE_MODEL)
pnpm th children
pnpm th print all -o out/       # or: pnpm th print all --sample -o out/  (no login)
pnpm th scan photo.jpg          # dry run; add --yes to write, --allow-removals to un-check
pnpm test                       # vitest over every package and app
pnpm typecheck                  # tsc --noEmit in every package and app
pnpm build                      # web UIs → apps/sheets/web/dist, apps/kids/web/dist
pnpm check                      # wrangler deploy --dry-run for both Workers
```

Web UI without secrets: `pnpm -F @th/sheets-app demo`, then open http://localhost:8788. Sign in with
any email (the magic link is printed in the terminal) and connect with the password `demo`.

Kids site without secrets: `pnpm -F @th/kids-app demo`, then open http://localhost:8789 (same sign-in: any
email, link in the terminal, password `demo`). It runs the real kids Worker with a fake tzivoshashem.com that
keeps writes and a fixed clock (Sunday 6 December 2026). Options go after the command:
`--now=2026-12-12T01:00:00Z` (shows the Shabbos screen), `--closed-past-weeks`, `--latency=400`, `--fail-rate=0.1`,
`--port=N`. For the UI over an in-memory mock API instead: `pnpm -F @th/kids-app exec tsx scripts/ui-preview.ts`
(port 8791).
Real Worker locally (`wrangler dev`, local D1) and deploying (GitHub Actions or by hand): see `docs/DEPLOY.md`.

Numbers and the official sheet are read by Claude Haiku 5.5 (`DEFAULT_MODEL` in `packages/scan/src/claude.ts`, override with
`CLAUDE_MODEL`). The web app caps AI calls per user and globally per day.

## Safety defaults

- Additive only. The kids site cannot un-tick anything or lower a number either: a mis-tap is undone in the
  5-second take-back window, after that a parent fixes it on tzivoshashem.com.
- Dry run unless `--yes` (CLI) or a confirmed plan (web; the Worker refuses if the live plan changed).
- Writes are throttled to 250 ms, with one `updateMedalsRanks` per child and a re-fetch to verify.
- Only the signed-in account's own children are touched (checked against that user's `getChildren`).
- No mission data, children or photos are stored server-side.
- Secrets are redacted from all logs; raw HTML is never logged.
