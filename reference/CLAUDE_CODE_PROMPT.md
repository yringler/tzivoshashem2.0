# Claude Code prompt — Tzivos Hashem paper-sheet sync

Paste the block below into a fresh Claude Code session at the root of a new repo that contains
this kit (copy the whole `tzivos-hashem-kit/` folder in as `reference/`).

---

```
You're building a tool that lets my kids fill out their weekly Tzivos Hashem (tzivoshashem.com)
mission sheet on PAPER, then syncs it to the site automatically.

READ FIRST, in order: reference/README.md, reference/docs/API.md, reference/docs/AUTH.md,
reference/docs/MISSION_PAGE.md, reference/docs/WORKFLOW.md, reference/docs/PRINTOUT.md,
reference/docs/SECURITY_NOTES.md, reference/docs/OPEN_QUESTIONS.md, then reference/src/*.ts.
The reference code is working and tested against reference/samples/ — reuse it, don't rewrite it
from scratch. The site has no official API; everything was reverse-engineered.

STACK: TypeScript, strict mode, Node 22, ESM. pnpm. Vitest for tests. No `any`.

DELIVERABLES (in this order; stop and show me after each):

1. `core/` — move in reference client, parser, jdn, sync, types. Add vitest tests using the
   samples (parser, JDN, planSync additive vs allowRemovals, future-day + unavailable skips,
   layoutHash stability). Add a `cli` with:
     - `th children` — list kids
     - `th week <childId> [--week <jdn|yyyy-mm-dd>]` — print the parsed week as a table
     - `th mark <childId> <missionKey> [--day N] [--value N] [--dry-run]` — single write
   Credentials from env TH_USER / TH_PASS (support a .env, gitignored). Redact secrets in all logs.

2. Resolve reference/docs/OPEN_QUESTIONS.md items 1–4 and 9 against the live site with MY account
   only (my kids' IDs come from `th children`). Never use any other user/child ID. Update the docs
   with what you find.

3. `print/` — generate a printable PDF per child per week (layout in PRINTOUT.md "Custom sheet"):
   HTML template → PDF via Playwright. Letter size. 4 corner fiducials (ArUco 4x4), a QR with
   {"v":1,"c":childId,"w":weekStartJdn,"h":layoutHash}. One row per mission, big boxes (≥8mm),
   Fri→Thu columns with English + Hebrew day labels and the Hebrew date, unavailable cells greyed/✕,
   ★ for mandatory, numeric cells as 3-digit comb boxes. Hebrew text must render RTL correctly
   (use a Hebrew-capable font, e.g. Noto Sans Hebrew). Skip read-only items (disabled 12-Pesukim
   "Learn" rows). Emit a sidecar layout JSON (every cell's rect in mm, keyed by missionKey/dayIndex)
   stored by layoutHash so the scanner knows where boxes are.
   `th print <childId|all> [--week …] -o out/` . Also "all kids" as one multi-page PDF.

4. `scan/` — input: a phone photo or scanner image/PDF.
   - Detect fiducials, perspective-warp to the layout's page size (opencv4nodejs-free: use
     sharp + a small homography implementation, or @techstark/opencv-js — your call, justify it).
   - Decode the QR → load layout JSON by hash (fail clearly if unknown / mismatched).
   - Checkboxes: binarize, inner-box fill ratio, thresholds configurable; ambiguous → "needs review".
   - Numbers: crop comb boxes, send the crops in ONE call to the Claude API (claude-sonnet-5-5,
     structured JSON output schema: [{missionKey, dayIndex?, value|null, confidence}]). API key from
     ANTHROPIC_API_KEY.
   - Output a ScannedSheet + a review report (HTML with each crop and the decision) so I can eyeball it.
   `th scan <image> [--dry-run] [--allow-removals] [--yes]`
   Default: dry-run printout of the plan; require --yes to write. Default policy is ADDITIVE ONLY.

5. Fallback mode `th scan-official <image>`: for the site's own printed sheet (no fiducials) — send
   the whole image + the parsed mission list to Claude with a strict schema mirroring the week's
   missions; same review report and dry-run gate.

RULES
- Writes are GETs to a generic dispatcher; send only diffs; throttle ~250ms; call
  updateMedalsRanks once per child after a batch; then re-fetch and report anything unverified.
- Never write future days (they have no IDs) or out-of-range/disabled items.
- Never log or commit the admin key, PHPSESSID, password, raw mission HTML, or kids' photos.
- Keep the repo private-friendly: samples are already redacted; keep any new fixtures redacted.
- Ask me before adding any dependency that needs native compilation.
```
