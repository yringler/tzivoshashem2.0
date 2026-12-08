# End-to-end workflow (printout → scan → submit)

```
          ┌──────────── weekly (Fri) ────────────┐        ┌────────── anytime / Thu night ──────────┐
login ─► getChildren ─► getMissionPage(child) ─► render sheet (PDF)      scan/photo ─► decode QR ─► getMissionPage(child, d)
                                                  + QR {child, weekJdn,                 ─► read marks (CV boxes, AI digits)
                                                        layoutHash}                     ─► diff vs current state
                                                                                        ─► write changed items
                                                                                        ─► updateMedalsRanks (once)
                                                                                        ─► getMissionPage again → verify
```

## 1. Session
`client.login(user, pass)` → keeps `PHPSESSID` + `admin`. Re-login once on auth failure.

## 2. Fetch model
`getChildren()` → child IDs. For each child, `getMissionPage(childId, weekJdn?)` → `parseMissionPage()`
→ `MissionWeek { weekStartJdn, sections[], missions[] }`.

## 3. Print
Render from `MissionWeek` (see PRINTOUT.md). Embed `{childId, weekStartJdn, layoutHash}` in a QR.
`layoutHash` = hash of the ordered `(section, name, kind, columns)` list — lets you detect that the
site changed missions between print and scan. Don't embed task IDs: re-fetch them at scan time
(they're per-child-per-week instances, generated server-side).

## 4. Scan → marks
Produce `ScannedSheet { childId, weekStartJdn, layoutHash, cells: {missionKey, dayIndex?, checked?|value?}[] }`.
- Checkboxes: deskew via corner markers → known box rects → fill ratio threshold. Deterministic.
- Numbers: crop the cell → vision model (or a digit OCR) with a strict JSON schema. Low-confidence → flag.
- If using an LLM on the whole page (official sheet), give it the mission list from step 2 and require
  output in exactly that shape; never let it invent rows.

## 5. Diff + apply (`src/sync.ts`)
For each scanned cell, look up the live control by `(missionKey, dayJdn)`:
- Daily box: scanned ✓ & live 0 → `add_daily_task_mark2`; scanned ☐ & live 1 → delete **only if policy allows**.
- Weekly checkbox: same with `add_task_mark` / `delete_task_mark`.
- Number: scanned value ≠ live value → `add_mark` (value).
- Skip: future days (no ID yet), unavailable cells, disabled items, out-of-range dated items.

**Policy: default to additive** (never un-check). A blank on paper may just mean the kid marked it on
the website instead. Offer `--allow-removals` for "paper is source of truth".

Throttle (e.g. 150–300 ms between writes). ~30 writes per child per week max.

## 6. Finalize
`POST /ajax/updateMedalsRanks.php user=<child>` once per child. Re-fetch & compare — the write
response (`"1"`) doesn't prove persistence.

## Timing
Daily boxes for a day don't exist until that day. Either scan once Thursday night (all 7 days exist)
or scan repeatedly mid-week (diffing makes re-scans idempotent). Watch the week boundary: Friday
starts a new week — pass `d=<that week's Thursday>` for a past week (omit `d` for the current week — see API.md).
