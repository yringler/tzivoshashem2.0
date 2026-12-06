# Tzivos Hashem paper-sheet sync

Kids fill out their weekly Tzivos Hashem mission sheet on **paper**. A photo of it is read and synced to tzivoshashem.com.

```
print (PDF/HTML, ArUco corners + QR) → kid marks it → phone photo → CV reads boxes, Claude reads numbers
  → diff against live week → parent reviews → additive writes → verify
```

| Dir | What |
|---|---|
| `core/` | Unofficial site client, mission-page parser, JDN helpers, sync planner, shared print⇄scan contract (`layout.ts`). Portable: Node, Workers and the browser. |
| `print/` | Mission week → sheet layout (mm) → HTML (and a PDF via Playwright in Node). |
| `scan/` | Pure-TS CV: ArUco detection, homography, QR, box fill ratios. `claude.ts` reads digits and the official sheet. `toSheet`/`report` turn readings into a sheet and a review page. |
| `cli/` | `th children \| week \| mark \| print \| scan \| scan-official`. |
| `worker/`, `web/` | Cloudflare Worker and the mobile web UI. Scanning runs in the phone's browser; the Worker holds the credentials. |
| `reference/` | The original reverse-engineering kit: docs and redacted samples. |
| `docs/` | `DEPLOY.md` (Cloudflare) and `VERIFY_LIVE.md` (checking the open questions against your own account). |

## Quick start

```bash
pnpm install
cp .env.example .env            # TH_USER, TH_PASS, ANTHROPIC_API_KEY
pnpm th children
pnpm th print all -o out/       # or: pnpm th print all --sample -o out/  (no login)
pnpm th scan photo.jpg          # dry run; add --yes to write, --allow-removals to un-check
pnpm test && pnpm typecheck:all
```

Web UI without secrets: `pnpm web:build && npx tsx web/demo-server.ts`, then open http://localhost:8788 (password `demo`).
To deploy on Cloudflare, see `docs/DEPLOY.md`.

## Safety defaults

- Additive only.
- Dry run unless `--yes` (CLI) or a confirmed plan (web; the Worker refuses if the live plan changed).
- Writes are throttled to 250 ms, with one `updateMedalsRanks` per child and a re-fetch to verify.
- Only the account's own children are touched.
- Secrets are redacted from all logs; raw HTML is never logged.
