# Tzivos Hashem (tzivoshashem.com) — Reverse-engineered API Kit

Reference kit for building an alternate frontend to the Tzivos Hashem / Chayolei family
mission-tracking site — e.g. a printable sheet kids mark by hand, which is scanned, read
(CV + AI), and submitted programmatically.

Researched 2026-12-06 by observing the live site while logged in to a family account
(family 100001). **Unofficial.** Nothing here is documented by Tzivos Hashem; it was
inferred from network traffic and the page's own JavaScript. Anything marked
**UNVERIFIED** is an inference — confirm before relying on it.

## Contents

| Path | What |
|---|---|
| `docs/API.md` | Every endpoint seen: method, params, auth, response shape |
| `docs/AUTH.md` | Login flow, cookies, the `admin` key |
| `docs/MISSION_PAGE.md` | How to parse `getMissionPage.php` HTML (the read model) |
| `docs/WORKFLOW.md` | End-to-end pipeline: fetch → print → scan → diff → submit |
| `docs/PRINTOUT.md` | Official print sheet layout + custom sheet design |
| `docs/SECURITY_NOTES.md` | Observations to handle responsibly; credential hygiene |
| `docs/OPEN_QUESTIONS.md` | What's still unknown |
| `src/types.ts` | Strict TS types for every request/response/domain object |
| `src/jdn.ts` | Day-ID ⇄ date (day IDs are Julian Day Numbers) |
| `src/client.ts` | Cookie-jar HTTP client: login, getChildren, getMissionPage, writes |
| `src/parseMissionPage.ts` | HTML → `MissionWeek` model |
| `src/sync.ts` | Diff desired marks vs current state → minimal write plan; apply + verify |
| `src/example.ts` | Usage example |
| `samples/` | Real responses (credentials redacted) for tests/fixtures |
| `CLAUDE_CODE_PROMPT.md` | Ready-to-paste prompt to start a build session |

## TL;DR

```
POST /mobile/reg/ajax/auth.php            username, password  → body: admin key; Set-Cookie: PHPSESSID
     (client then sets cookie admin=<key>)
POST /mobile/reg/ajax/getChildren.php     admin=<key>         → JSON: parent + children{user_id…}
GET  /mobile/getMissionPage.php?id=<child>&daily=false&desktop=true[&d=<jdn>]  → HTML (all missions + state)
GET  /add_functions.php?function_name=add_daily_task_mark2&parameters=<child>,<task>,<day>&update=1
GET  /delete_functions.php?function_name=delete_daily_task_mark2&parameters=<child>,<task>,<day>&update=1
GET  /add_functions.php?function_name=add_task_mark&parameters=<child>,<task>,<day>,&update=1      (weekly ☐)
GET  /delete_functions.php?function_name=delete_task_mark&parameters=<child>,<task>,<day>,&update=1
GET  /add_functions.php?function_name=add_mark&parameters=<child>,<task>,<day>,<value>&update=1   (number; 0 clears)
POST /ajax/updateMedalsRanks.php          user=<child>        → {medal?, rank?}  (UI popups; call once after writes)
```

Day IDs = Julian Day Number (2461381 = 2026-12-06). Weeks run Friday → Thursday.

## Running the reference code

```bash
npm i node-html-parser
npm i -D typescript tsx @types/node
TH_USER=… TH_PASS=… npx tsx src/example.ts
```

Node 18+ (global `fetch`). No browser/headless Chrome needed — the site is plain PHP + cookies.
