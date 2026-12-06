# Printouts

## Official sheet — `/mission_report/newParentPrint.php?id=<child>&admin=<key>`

- Selectors at top: child dropdown ("All Children" option exists) + parsha/week dropdown (about ±6 weeks).
- Site recommends Firefox for printing; has "Printing Instructions" + "Print" buttons.
- Header: base logo, Platoon ("3 - Boys A"), Commander, big "MISSION REPORT", rank + name +
  serial `(7000001)`, child photo, Hebrew week range, parsha.
- Body: **two columns**, same sections/order as `getMissionPage`. Each mission: campaign shield icon,
  optional picture, `* Name` (asterisk = mandatory), description.
  - Daily: 7 small boxes (~4 mm) labelled Hebrew date over day letter: `כ"ד F · כ"ה ש · כ"ו S · כ"ז M ·
    כ"ח T · כ"ט W · ל' T`. Unavailable day prints `X` in the box. "5 of 7" sticker graphic on mandatory ones.
  - Weekly: one box at the right. Number items: a `______` line.
  - Shabbos Mevorchim: "My Quota: א-יב kapitelach", "My Quota: 43 minutes".
- Footer "RANK REPORT": name + serial, "N Medals to <next rank>", parent signature box
  ("✓ I reviewed my child's progress…"), per-campaign medal progress (e.g. תהילים 4 to Orange).
- **No machine-readable markers.** Matching a scan requires reading mission names.

Usable as-is with a vision LLM given the mission list as a schema — but tiny, dense boxes make it
error-prone, especially from phone photos.

## Custom sheet (recommended)

Goals: deterministic checkbox reading, minimal AI.

- Letter/A4 portrait, 1 child × 1 week per page (2 pages if needed).
- 4 ArUco/AprilTag (or solid square) corner fiducials → perspective-correct.
- QR (top-right): `{"v":1,"c":<childId>,"w":<weekStartJdn>,"h":"<layoutHash8>"}`.
- One mission per row, fixed grid, large boxes (≥ 8 mm) with light outline; columns Fri→Thu with
  English + Hebrew day labels. Unavailable cells pre-filled grey/✕. Mandatory rows marked ★.
- Weekly items: one box. Number items: a boxed field with digit guides (e.g. 3 comb boxes).
- Keep text in the row label only; nothing printed inside answer cells.
- Optional: kid-friendly pictures from `mission_report/color/*.jpg` (served by the site — fine for
  personal printing, don't redistribute).
- Render via HTML → PDF (Playwright/Chromium `page.pdf`) or pdf-lib; keep layout metadata
  (cell rects in mm) alongside, keyed by `layoutHash`, so the scanner knows exact box positions.

Reading: fill ratio of inner box area after binarization (e.g. > 12–18 % dark ⇒ checked; tune).
Ambiguous ratios → flag for parent review rather than guessing.
