# Kids' Missions site: design document

Status: design proposal, no code yet. Audience: the engineering team that will build it.
Working name: **"My Missions / המשימות שלי"** (name is open, see §12).

This is a website where a child fills out their own Tzivos Hashem missions. It does nothing else. Parents
keep using tzivoshashem.com for everything else (registration, medals, prizes, fixing mistakes), and the
existing paper print/scan app stays as it is.

Everything below about mission data comes from `reference/docs/*`, `reference/samples/*`, `core/` and the
existing Worker. Where the data model is unverified, the text says so and proposes how the UI copes.

Contents: 1 Data model · 2 Users and principles · 3 Screens · 4 Days, weeks, Shabbos · 5 Language and
type · 6 Colour, sound, motion · 7 Icons · 8 Save model · 9 Parent safeguards and privacy · 10 Technical
recommendations · 11 MVP vs later · 12 Open questions

---

## 1. What the data looks like (and what it means for the UI)

### 1.1 Children

`getChildren` returns the family's children. Fields the kids' site uses: `user_id`, `first`, `first_he`,
`gender`, `grade`, `rank`, `rankOrd`. The existing `/api/children` already exposes `id, first, last,
firstHe, lastHe, grade, rank` plus `todayJdn` and `currentWeekJdn`. `photo` is `null` in the sample and
`mobile_pic` is a generic image, so the design does not depend on photos.

### 1.2 A mission week

`getMissionPage(child, d?)` parses to a `MissionWeek`: `weekStartJdn` (always a **Friday**; weeks run
Fri → Thu), `parsha`, `dateRangeLabel` (`Dec 4 - Dec 10 / כ"ד כסלו - ל' כסלו`), ordered `sections[]`, and
`missions[]`. The sample week (Chanukah 5787, fetched on Sunday) has 13 sections and 92 rows.

Every mission has `key` (`section:row`, stable within a week only), `section`, `name`, `description`,
`mandatory` (the `*` on the site), `campaign` (logo stem such as `Tefilla`, `Chitas`, `Mivtzoim`) and an
optional `pictureUrl`.

**Sections change week to week** (holidays, Shabbos Mevorchim). Nothing in the UI may hardcode the list.

### 1.3 The four things a child can fill in

| # | Kind in `core/types.ts` | Sample | Control for the child |
|---|---|---|---|
| A | `daily` mission, cell `state: 'box'` | מודה אני, Shacharis, Bedtime (23 rows) | One big tap tile per day |
| B | `daily` mission, cell `state: 'number'` | "I said the 12 Pessukim ___ times today" | Counter (− / +) per day |
| C | `weeklyCheckbox` | Rebbe Video, Kabolas Shabbos, דריידל | One tap tile per week |
| D | `weeklyNumber` | Tehillim Quota (quota 12 kapitelach), Tehillim Minutes (43 min), pamphlets given out | Number pad, with the quota shown as a goal |

Cell and item states the UI must handle:

| State | Where it comes from | What the child sees |
|---|---|---|
| Open, not done | `box` + `checked: false`; weekly `checked: false` | Empty tile, tappable |
| Done | `checked: true`; number `value > 0` | Filled tile with a tick; not tappable (see §2.3) |
| Future day | cell `state: 'future'`, or `jdn > today` | Day is not selectable at all |
| Not on this day | cell `state: 'unavailable'` (הלל on Friday in the sample) | Tile is left out of that day |
| Read-only | `weeklyCheckbox.disabled`, or `mechunachId != null` (tester-verified "Learn the 12 Pesukim", 36 rows in the sample) | Not in the fill flow; shown as a read-only "My Pesukim" shelf |
| Date-limited | `activeRange {start,end}` on weekly items (חנוכה, מבצעים; the rally item is only the last two days) | Hidden until `isRangeActive()` in `core/sync.ts` is true |
| Mandatory | `mandatory: true` | Small star on the tile; gets a row in the Week tab's star-missions strip (§3.5) |

Details that matter:

- **Daily boxes exist only for days up to today.** Future days have no task ID and cannot be written.
- **Daily number cells render for all 7 days**, including future ones. The planner already refuses
  `jdn > today`; the kids' UI does the same.
- **Weekly items carry a `jdn`.** Shabbos items are bound to the Shabbos JDN. Others are bound to "today"
  as of the fetch. The server must take `jdn` from the live page at write time, never from the client.
- **Numbers are 0–999 integers** (`setNumber` range check). `add_mark` overwrites; sending 0 clears.
- **Quotas** exist only on Shabbos Mevorchim rows today (`quota: {amount, unit: 'kapitelach' | 'minutes'}`).
  Other descriptions mention "my quota" in words with no number; the UI shows no goal for those.
- **"Report Missions"** (section "Report Your Missions Daily", description "I filled out my missions for
  today") is an ordinary daily box. The design uses it as the **"I'm done"** button (§3.6).
- **Medals and rank**: `updateMedalsRanks` returns `{medal?, rank?}` after writes. The official client
  shows "Medal Awarded!" / "Promoted!" from it. The inner fields are not documented; treat as opaque
  (§3.7).

### 1.4 What writes cost

From `core/client.ts` and `core/sync.ts`:

- Each mark is one GET to the official site, followed by a 200 ms pause (`writeDelayMs`).
- The write's `"1"` response does not prove persistence. Verifying means re-fetching the mission page
  (about 280 KB of HTML) and re-parsing it.
- `updateMedalsRanks` is called once per batch.
- A fully filled week is far more than the "~30 writes" WORKFLOW.md guesses: the sample has 23 daily
  rows × 7 days plus about 30 weekly items. Plan for up to ~200 writes per child per week, spread out.

---

## 2. Users and principles

### 2.1 Who uses it

| Who | Age | What they do | Constraints |
|---|---|---|---|
| The child (main user) | about 6–12 | Marks today's and yesterday's missions, usually alone, on a parent's phone or a family tablet | 1st graders read slowly. Many read Hebrew (siddur print) before English. Small hands, imprecise taps, impatient. |
| The parent (setup only) | adult | Signs in once, connects the Tzivos Hashem account, hands the device over | Wants it to "just stay logged in" and not let the child break anything |
| Siblings | mixed | Share the device, switch between profiles | Must not fill in each other's missions by accident |

### 2.2 Principles

1. **Child-first.** After setup, a child can do everything without reading a sentence. Every item is an
   icon plus one or two words.
2. **Big targets.** Mission tiles are at least 88 × 88 CSS px; every other control at least 56 px; at
   least 12 px between targets. Nothing important sits at the screen edges where a holding thumb rests.
3. **Minimal reading, Hebrew first.** The Hebrew term is the large label; English is the smaller second
   line. Long descriptions are behind a "?" on each tile.
4. **One thing per screen.** A day is the unit. No tables, no grids of 7 × 23 boxes.
5. **Forgiving.** A wrong tap can be taken back for a few seconds (§2.3). Nothing a child can reach
   deletes anything.
6. **Encouraging, and honest.** The app celebrates *reporting*, not a perfect score. An unfilled mission
   is just an empty tile: no red, no "missed", no streaks that punish a gap, no nagging to tick
   everything. A child should never feel pushed to tick something they did not do.
7. **Additive only.** Same safety rule as the rest of the repo. The kids' site never sends
   `delete_daily_task_mark2` or `delete_task_mark`, and never clears a number to 0.
8. **Nothing but missions.** No account settings, prizes, shop, chat or links out in the child's area.
9. **Calm on Shabbos and Yom Tov.** The site shows a "see you after Shabbos" screen and accepts no
   input (§4.4).

### 2.3 What happens when a child wants to un-check something

Three cases, in order of how often they happen:

1. **Tapped by mistake, noticed right away.** Every tap is held on the device for a short "take-back"
   window (5 seconds, or until the child leaves the screen) before it is sent. During that time the tile
   shows a soft "just tapped" state and tapping it again cancels it. Nothing was sent, so nothing has to
   be deleted. This covers almost all mistakes.
2. **Already saved.** The tile is solid and locked. Tapping it gives a friendly wiggle and a small
   bubble with the parent icon: "כבר נשמר · Saved! Ask a parent to change it." Parents fix it on
   tzivoshashem.com (link inside the parent area).
3. **Wrong number.** A saved number can always be raised by the child. Lowering a saved number is a
   correction and goes through the parent gate (§9.1); it can go down to 1, never to 0. Until the number
   is sent (take-back window), the child can change it freely.

This is deliberately stricter than the official site, which lets a child un-tick. The reasons are that
the helper is unofficial and should not be able to remove a family's records, and that a sibling on a
shared tablet should not be able to wipe someone's week.

---

## 3. Screens

Flow:

```
        (parent, once)                         (child, every day)
Sign in ──► Connect Tzivos Hashem ──► Who's filling out? ──► Day view ⇄ This-week view
   ▲                ▲                        ▲                  │
   └── session expired / reconnect ──────────┴── switch child ──┘     Parent area (behind gate)
```

Wireframes are schematic. Hebrew will not line up in a monospace font; read them for structure.

### 3.1 Sign in (parent)

Same flow as the existing app: magic link to the parent's email (which must be their tzivoshashem.com
username), "check your inbox" screen, `/auth/confirm` landing. Restyled, with one line that tells a
child who landed here what to do.

```
┌──────────────────────────────────────┐
│            ★ המשימות שלי ★            │
│              My Missions             │
│                                      │
│   👨‍👩‍👧  Grown-ups: sign in once      │
│   ┌──────────────────────────────┐   │
│   │ you@example.com              │   │
│   └──────────────────────────────┘   │
│   [   ✉  Email me a sign-in link  ]  │
│                                      │
│   Kids: ask a parent to help.        │
│   ילדים: בקשו מאבא או אמא            │
│                                      │
│   Unofficial helper. Not run by      │
│   Tzivos Hashem.                     │
└──────────────────────────────────────┘
```

If the parent is already signed in to the existing app on a sibling subdomain, this screen is skipped
(§10.2).

### 3.2 Connect Tzivos Hashem (parent)

Reuse the existing connect screen and `/api/th/connect` as they are: read-only username (= email),
password field, privacy note. If the account is already connected through the scan app, this is
skipped. Parent-facing copy is English with a Hebrew title; no child copy needed.

### 3.3 Who's filling out? / ?מי ממלא

Shown after sign-in, on every cold start, and when the avatar in the header is tapped.

```
┌──────────────────────────────────────┐
│             ?מי ממלא היום            │
│          Who's filling out?          │
│                                      │
│   ╭────────╮  ╭────────╮  ╭────────╮ │
│   │  (י)   │  │  (ד)   │  │  (ל)   │ │
│   │  blue  │  │ green  │  │ purple │ │
│   ╰────────╯  ╰────────╯  ╰────────╯ │
│     יוסף        דוד         לאה      │
│     Yosef       Dovid       Leah     │
│    ⌃⌃ Major   ⌃ 2nd Lt.    ⌃ Private │
│   ◉ last time                        │
│                                      │
│                              [🔒]    │
└──────────────────────────────────────┘
```

- One large avatar per child, in the order `getChildren` returns them. First name only, Hebrew large and
  English below. Rank as a small chevron badge with the rank name. No last name, school, city or grade.
- **Avatar**: a coloured circle with the first Hebrew letter of the name. Each child gets a colour from
  a fixed set of eight, assigned by position and remembered on the device. That colour then tints the
  header of every screen for that child, so a sibling can see at a glance whose missions are open.
  Later: let the child pick a colour and an emblem (§11).
- **Remembering**: the device stores the last child ID. On a cold start the picker still appears, with
  the last child first and marked. One tap continues. Showing the picker each time is the safer choice
  on shared tablets and costs one tap. Returning to a tab that was only in the background does not show
  it again.
- With one child on the account the picker is skipped and the header avatar is not tappable.
- A child who does not get missions (the mission page comes back empty or errors) keeps their avatar,
  greyed, with "no missions" under it. Do not hide children on guesses about registration flags.
- The lock icon in the corner opens the parent area (§9).
- Switching child flushes any pending marks for the current child first (§8).

### 3.4 Day view (home)

This is where a child spends nearly all their time. It shows **one day** of one child.

```
┌──────────────────────────────────────────┐
│ (י) יוסף            ☁✓            🔊  ?  │  header, tinted in the child's colour
├──────────────────────────────────────────┤
│  פרשת וישב · Vayeishev                    │  week label (parsha from the site)
│ ‹  ╭───╮ ╭───╮ ╭═════╮ ┌───┐ ┌───┐ …      │  day ribbon, scrolls sideways
│    │ ו │ │ ש │ ║  א  ║ │ ב │ │ ג │        │  weekday letter
│    │כ"ד│ │כ"ה│ ║ כ"ו ║ │   │ │   │        │  Hebrew date
│    │ ◔ │ │ ◑ │ ║ היום║ │ 🔒│ │ 🔒│        │  progress ring / today / not yet
│    ╰───╯ ╰───╯ ╰═════╝ └───┘ └───┘        │
├──────────────────────────────────────────┤
│  יום ראשון · Sunday · כ"ו כסלו · Dec 6   │
│                                          │
│  🌅 בבוקר · Morning                       │  section header (icon + he + en)
│  ╭────────╮ ╭────────╮ ╭────────╮        │
│  │  icon  │ │  icon  │ │  icon ✓│        │
│  │מודה אני│ │ נעגל   │ │ ציצית  │        │
│  │Modeh   │ │ וואסער │ │Tzitzis │        │
│  │ Ani   ?│ │       ?│ │       ?│        │
│  ╰────────╯ ╰────────╯ ╰────────╯        │
│                                          │
│  📖 תפילה · Davening                      │
│  ╭────────╮ ╭────────╮ ╭────────╮        │
│  │ icon ★ │ │ icon ★ │ │  icon  │        │
│  │ ספר    │ │ תניא   │ │ צדקה   │  …     │
│  ╰────────╯ ╰────────╯ ╰────────╯        │
│                                          │
│  🗣 י"ב פסוקים · 12 Pesukim                │
│  ╭──────────────────────────────╮        │
│  │ icon   [ − ]    3    [ + ]   │        │  daily number (kind B)
│  ╰──────────────────────────────╯        │
│                                          │
│  🌙 בלילה · Night                         │
│  …                                       │
│                                          │
│  ╭──────────────────────────────╮        │
│  │      ✓  סיימתי!  I'm done!    │        │  = the "Report Missions" item
│  ╰──────────────────────────────╯        │
├──────────────────────────────────────────┤
│   [ ☀ היום · Day ]    [ ★ השבוע · Week ] │  two-tab bottom bar
└──────────────────────────────────────────┘
```

Rules:

- **Tiles in a grid, grouped by the site's sections, in the site's order.** Two columns on phones,
  three or four on tablets. Each tile: icon on top, Hebrew label, English label, "?" in a corner, star
  if mandatory. Icon-above-text tiles are symmetrical, which avoids most right-to-left layout problems.
- **Which items appear on a day**: all `daily` missions whose cell for that day is `box` or `number`;
  cells that are `unavailable` are left out. On the Shabbos day, weekly items whose `jdn` equals that
  week's Shabbos JDN are added below (Preparing for Shabbos, Shabbos Mevorchim, Shabbos Davening,
  During the Shabbos Meal), in their sections. All other weekly items live in the Week tab (§3.5).
- **Section headers** use the site's section name, mapped through the glossary (§5.2) to an icon plus a
  short Hebrew/English pair ("Waking up like a Chayol" → 🌅 בבוקר · Morning). Unknown sections show the
  site's text and a generic icon.
- **"?" on a tile** opens a bubble with the full `description` from the site (English with Hebrew
  terms, shown as the site writes it) and a larger icon. Later, a "read to me" button (§11).
- **Default day**: today. If yesterday has no marks at all and it is in the window, a single banner
  appears above the tiles: "אתמול? · Fill in yesterday?" with a button to jump there. Bedtime missions
  are normally reported the next morning, so yesterday must be one tap away.
- **Sync indicator** (☁ in the header): tick = everything saved; spinning = sending; small dot = waiting
  to send; struck-through = offline. Tapping it opens a child-level explanation (§3.8).

Tile states:

```
  empty            just tapped          saving            saved              not saved
╭────────╮        ╭────────╮          ╭────────╮        ╭════════╮         ╭────────╮
│  icon  │        │  icon ↶│          │  icon ◌│        ║  icon ✓║         │  icon !│
│ label  │        │ label  │          │ label  │        ║ label  ║         │ label  │
╰────────╯        ╰────────╯          ╰────────╯        ╚════════╝         ╰────────╯
outline,          tinted, pop,        tinted,           full colour,       back to empty with
grey icon         "↶" = tap again     small spinner     tick, gentle       an orange "!" and
                  to take it back                       shine once         "try again"
```

State is never shown by colour alone: the tick, the border weight and the icon fill all change.

### 3.5 Week view / השבוע

The second tab. It holds what belongs to the week as a whole.

```
┌──────────────────────────────────────────┐
│ (י) יוסף            ☁✓            🔊  ?  │
├──────────────────────────────────────────┤
│  ‹ שבוע שעבר      השבוע · This week       │  week switcher: 3 positions, no further
│      פרשת וישב · Dec 4–10 · כ"ד–ל' כסלו   │
│                                          │
│  ★ המשימות החשובות · Star missions        │  mandatory daily items, one dot per day, ★ at 5
│   icon  שחרית       ● ● ○ · · · ·        │  tap a row → opens that mission's days
│   icon  תניא        ● ○ ● · · · ·        │
│   icon  לישון בזמן  ○ ● ○ · · · ·        │
│                                          │
│  🗓 פעם בשבוע · Sometime this week         │  weekly items (kinds C and D)
│  ╭────────╮ ╭────────╮ ╭────────╮        │
│  │ icon ★ │ │ icon ★ │ │ icon ★ │        │
│  │לימוד עם│ │ וידאו  │ │ותן טל  │        │
│  │ הורים  │ │של הרבי │ │ ומטר   │        │
│  ╰────────╯ ╰────────╯ ╰────────╯        │
│                                          │
│  🕎 חנוכה                                 │  date-limited section, shown while active
│  ╭────────╮ ╭────────╮ ╭────────╮        │
│  │  שמן   │ │ דריידל │ │ מנורות │  …     │
│  ╰────────╯ ╰────────╯ ╰────────╯        │
│                                          │
│  📣 מבצעים                                │
│  ╭──────────────────────────────╮        │
│  │ icon  כמה מנורות חילקת?  [ 4 ]│        │  weekly number (kind D)
│  ╰──────────────────────────────╯        │
│                                          │
│  🏅 הפסוקים שלי · My Pesukim   12 ✓  ›    │  read-only shelf, collapsed
├──────────────────────────────────────────┤
│   [ ☀ היום · Day ]    [ ★ השבוע · Week ] │
└──────────────────────────────────────────┘
```

- **Star missions strip**: one row per mandatory daily mission, seven dots (done, not done, not yet,
  not on this day), each labeled with the Hebrew day letter above and the English initial below. When a
  mission is done on 5 days a big star appears at the end of the row, after the official sheet's "5 of 7"
  sticker. No "x/5" count is shown before that; add one back only with a clear statement of what it
  should mean. Tapping a row opens
  that mission across the week (seven large day buttons), which is the one place a child can catch up a
  single mission over several days.
- **Weekly items**: same tile and number components as the day view. Shabbos-bound items are *not*
  repeated here; they are on the Shabbos day.
- **Date-limited sections** appear only while `isRangeActive(range, weekStartJdn, today)` is true. An
  item whose range has not started is hidden rather than shown locked, to keep the screen short.
- **My Pesukim**: the read-only tester-verified items collapse into one row with a count. Opening it
  shows one badge per possuk with up to three stars (words, translation, explanation), parsed from the
  item names (`Learn: Possuk <name>-<part>`). If the names do not fit that pattern, fall back to a plain
  read-only list. Nothing here is tappable.
- **Empty week view**: if a week has no weekly items, the tab still shows the star strip.

### 3.6 Filling each kind

**A. Daily box and C. weekly checkbox: tap.**
Tap → the tile pops, tints, and shows "↶" for the take-back window → it is sent → solid with a tick.
A soft "pop" sound and a short haptic buzz where the device supports it. No confirmation dialog.

**B. Daily number (12 Pesukim): counter.**

```
╭──────────────────────────────────────────╮
│ icon   י"ב פסוקים · 12 Pesukim            │
│        ?כמה פעמים היום · How many times?  │
│                                          │
│        ( − )        3        ( + )       │
│                  ● ● ●                   │
╰──────────────────────────────────────────╯
```

Big − and + buttons, the number between them, tally dots for small values. The value is sent when the
child stops tapping (take-back window). "−" works freely until the value is saved; after that it stops
at the saved value (§2.3). Soft cap: above 20, ask "!וואו · That many? [כן Yes] [לא No]".

**D. Weekly number: number pad.**

```
╭──────────────────────────────────────────╮
│ icon   תהלים · Tehillim                   │
│        ?כמה קאפיטלעך אמרת                 │
│        How many kapitlach did you say?   │
│                                          │
│   המכסה שלי · My goal: 12                 │
│   ▓▓▓▓▓▓▓▓▓░░░░░░  9 / 12                │
│                                          │
│              ┌─────────┐                 │
│              │    9    │                 │
│              └─────────┘                 │
│        [ 1 ] [ 2 ] [ 3 ]                 │
│        [ 4 ] [ 5 ] [ 6 ]                 │
│        [ 7 ] [ 8 ] [ 9 ]                 │
│        [ ⌫ ] [ 0 ] [ ✓ ]                 │
╰──────────────────────────────────────────╯
```

- Tapping the number tile opens this sheet. An on-screen pad, not the system keyboard: bigger keys, no
  layout jump, digits only. At most three digits.
- The value is sent only when the child presses ✓ (the official site sends on every keystroke; we do
  not).
- `quota`, when present, is shown as "my goal" with a bar. Reaching it gets a small star; going over is
  fine. Items without a quota show no goal.
- Soft caps by unit: minutes above 300 and counts above 100 ask "That many?" once. The hard limit is
  999, enforced by `core`.
- ✓ with an empty field or 0 just closes the sheet. Nothing is sent.

**"I'm done!" / !סיימתי**
The button at the bottom of a day is the "Report Missions" daily box for that day. Pressing it:

1. sends everything still waiting (no take-back delay),
2. marks "Report Missions" for that day,
3. shows the day celebration (§3.7).

It works however many tiles are filled. If the week has no "Report Missions" item, the button still
appears and does steps 1 and 3. Once pressed for a day it reads "✓ סיימתי" and the day's tiles stay
tappable, so a child can still add something they forgot.

### 3.7 Celebration states

| Moment | What happens | Limits |
|---|---|---|
| One tile saved | Pop, tick draws itself, soft click | Under 400 ms, never blocks the next tap |
| Section finished (all tiles in a section done) | The section icon bounces, three small stars | Once per section per day |
| "I'm done!" | Full-screen card: big star, "!כל הכבוד · Great job, Yosef!", a tally "today you reported 14 missions", [next] | Same card whether 3 or 23 are done; the number is stated without judgement |
| Goal reached on a number | Star on the progress bar | — |
| Star mission done on 5 days | A big star appears at the end of its row in the Week tab | No promise of a sticker |
| Medal or rank from the site | Card: "!קיבלת מדליה · Medal awarded!" or "!עלית בדרגה · Promoted!" | Only when `updateMedalsRanks` returns a `medal` or `rank`; see below |

Medal and rank cards: the response's inner fields are undocumented. Show a generic medal or rank icon
and the fixed text. For a promotion, re-read `getChildren` and show the new `rank` name. Do not try to
name the medal until the fields are verified (§12).

Reduced motion (`prefers-reduced-motion`) replaces all of this with a still tick and a still card.
Nothing animates or makes sound in Shabbos mode.

### 3.8 Errors, offline, session expired

Child-facing errors use a picture, two or three words in each language, and at most one button. Details
for the parent sit behind the gate.

| Situation | Detection | Child sees | Behaviour |
|---|---|---|---|
| Offline / request failed | `fetch` rejects, `navigator.onLine` | Header cloud struck through. First time: small card "אין אינטרנט · No internet. I'll keep your missions safe." | Marks stay in the device queue and are sent when the connection returns (§8.4). Tiles stay in "saving". |
| A write was refused | Server reports `failed` for an op | That tile returns to empty with "!" and "נסה שוב · Try again" | One automatic retry on the next flush, then leave it for the child |
| Sent but did not stick | Op in `unverified` after the re-fetch | Same as refused | Same. If every op of a past week is unverified, mark that week closed (below). |
| Week is closed (past week not writable) | Writes to a past week fail or never verify (OPEN_QUESTIONS #5) | The week shows a lock ribbon: "השבוע הזה סגור · This week is closed". Tiles are read-only. | Remember per week for the session; do not keep retrying |
| Session expired | 401 from the API | Full screen: parent icon, "בקשו מאבא או אמא · Ask a parent to sign in" | Queue is kept on the device. After sign-in the app returns to the same child and day and sends it. |
| Tzivos Hashem password changed | `reconnect` / `not_connected` code | Same "ask a parent" screen, leading to the connect screen | Same |
| Official site down, or its HTML changed and parsing fails | 5xx / parse error from the Worker | "המשימות נחות · The missions are resting. Try again later." with a retry button | No writes. Parent details behind the gate. |
| Server returned the wrong week | `WeekMismatchError` | Same "resting" screen | Never write |
| Too many requests | 429 | Nothing new; the cloud stays in "waiting" | Back off and retry |
| Missions changed since the page loaded | Server cannot find the task for an op | The day reloads quietly; affected tiles return to empty | Re-fetch and re-render |
| Child has no missions | Empty or failed mission page for that child only | On the picker: avatar greyed, "אין משימות · No missions" | — |

Loading: skeleton tiles in the child's colour. No spinner-only screens. The previous render of the same
day is kept on screen while a refresh runs.

---

## 4. Days, weeks, Shabbos and the calendar

### 4.1 The window

Allowed range: from the Friday that starts the week two weeks before the current one, through today.
In JDN terms: `weekStartFriday(today) − 14 … today`. That is the current week plus the two before it
(15 to 21 days). Nothing older can be opened and no future day can be selected. The server enforces the
same bounds on reads and writes; the client rule is only for display.

This reads the brief ("current week, the previous week, and back at most 2 weeks") as three weeks in
total. If it meant two weeks in total, change one constant (§12).

### 4.2 Day navigation is continuous; weeks are labels

The mission week starts on Friday. A child opening the site on Friday morning needs Thursday night's
missions, which belong to the *previous* site week. So the day ribbon is **one continuous strip of days
across the whole window**, not a strip per week:

```
 … │ פרשת וישלח            │ פרשת וישב                          │
 … │ ג   ד   ה            │ ו   ש   א*  ב🔒 ג🔒 ד🔒 ה🔒          │      * = today
```

- The strip scrolls sideways and opens with today in view. Week boundaries are a divider and the parsha
  name. Older weeks are slightly dimmed.
- At the old end the strip simply stops with a small "עד כאן · That's all" marker. There is no control
  that leads further back.
- Future days of the current week are shown, greyed with a small lock, so the week looks whole. Tapping
  one gives a gentle bounce and "עוד לא · Not yet". They never open.
- Each past day chip has a small ring showing how much of that day is filled. It is a neutral grey-to-
  colour fill, not red/green.
- Swiping left or right on the day's content moves one day. Arrow buttons at both ends of the ribbon do
  the same for children who do not discover swiping.
- Each week is fetched separately (`getMissionPage` with `d=`). Load the current week first; load an
  older week only when the child scrolls or taps into it.
- The Week tab has a three-position switcher (this week, last week, two weeks ago) and follows the week
  of the day currently selected in the Day tab.

### 4.3 What "today" means

- The site uses civil dates (JDN). A day's missions cover that civil day, including its night
  (menorah, Shema, bedtime). The app does not move the day boundary to nightfall.
- **Writable days are decided by the official page**, not by a clock: a cell is writable only if the
  page gives it a task ID and the server's `today` does not put it in the future.
- The existing Worker computes `today` from a single `TIMEZONE` variable (default `America/New_York`).
  The app is multi-user, so that is wrong for families elsewhere. Proposal: the client sends its local
  calendar date; the server accepts it when it is within one day of its own date and uses the earlier of
  that and whatever the official page allows. Engineers decide the exact rule.
- After midnight "today" becomes the new day and the "Fill in yesterday?" banner covers the child who is
  up late or reporting next morning.
- If the device clock is plainly wrong (more than a day from server time), trust the server and say
  nothing to the child.

Day labels: weekday in Hebrew (`יום ראשון`, and `ערב שבת` / `שבת קודש` for Friday and Shabbos), Hebrew
date in letters (`כ"ו כסלו`), then the English weekday and date, smaller. Ribbon chips use the Hebrew
weekday letter (ו ש א ב ג ד ה) over the Hebrew day of the month, matching the official printed sheet.
The repo has JDN helpers but no Hebrew calendar; use `@hebcal/core` (or equivalent) for Hebrew dates in
letters, parsha fallback and Yom Tov. The Hebrew date shown for a civil day is the one for its daytime.

### 4.4 Shabbos and Yom Tov

Two separate things:

**(a) The Shabbos day in the ribbon.** It is a normal day to fill in *afterwards*. Its chip has a
candles icon. Its page shows the daily tiles for that day plus all weekly items bound to the Shabbos
JDN, in their sections. If today is Friday, the Shabbos chip is a future day like any other.

**(b) While it is actually Shabbos or Yom Tov.** The site shows one still screen and takes no input:

```
┌──────────────────────────────────────┐
│                                      │
│              🕯  🕯                   │
│                                      │
│            !שבת שלום                 │
│         !גוט שבת · Good Shabbos      │
│                                      │
│      נתראה במוצאי שבת                │
│      See you after Shabbos           │
│                                      │
└──────────────────────────────────────┘
```

- No buttons, sound, animation or network activity. For Yom Tov the text changes to "!חג שמח · גוט יום טוב".
- When it applies: from candle lighting (18 minutes before sunset) on Friday or Erev Yom Tov until
  nightfall, including the second day of Yom Tov outside Israel and Yom Tov running into Shabbos.
  Computed on the device from the Hebrew calendar and sunset times for a location.
- Location: the parent sets a city once in the parent area. Until then, use a representative city for
  the device's time zone and pad the window by 30 minutes at each end. `getChildren` has a `city` field,
  but it is free text and not reliable enough to compute times from.
- This is a courtesy display, not a halachic safeguard, and the parent area says so. The server does
  not enforce it, because it does not know where the family is.
- Marks waiting in the device queue when Shabbos starts are not sent until it ends.

Also relevant to display:

- Items the site marks `unavailable` on a day (for example הלל on some days) are simply absent that day.
- Motzei Shabbos is still civil Saturday, so the Shabbos day is "today" and can be filled in right after
  Shabbos ends.

---

## 5. Language, right-to-left, typography

### 5.1 What the official site gives us

Mission text on the site is **mixed and unsystematic**:

- Names: some Hebrew or Yiddish (`מודה אני`, `נעגל וואסער`, `ציצית`, `קריאת שמע`, `חנוכה געלט`), some
  English (`Daily Tehillim`, `Bedtime`, `Homework`, `Shabbos Mincha`), some both (`Prepare נעגל וואסער`,
  `והלכת בדרכיו - יצחק אבינו`).
- Descriptions: English sentences with Hebrew-script words inside (`I davened my שחרית quota…`).
- Section names: mostly English ("Waking up like a Chayol"), some Hebrew (`חנוכה`, `מבצעים`).
- There is no second-language field for anything. Child names do have both (`first`, `first_he`).

So the site cannot supply bilingual labels. The kids' site has to bring its own.

### 5.2 Labels: a glossary with a safe fallback

A **glossary** data file in the kids' app maps what the site sends to what a child sees:

```
match:  normalised mission name (lower-cased, punctuation and nikud stripped), optionally + campaign
gives:  { he: "נעגל וואסער", en: "Negel Vasser", icon: "washing-cup" }
```

- **Hebrew only where it helps a child recognise the mission.** A Hebrew line is given only for Torah,
  davening and Yiddish terms a child knows best in Hebrew letters (מודה אני, נעגל וואסער, ניגון, תהלים,
  קבלת שבת), one to three words. Everyday missions (Homework, Bedtime, Rebbe video, Mivtzoim reports) and
  every question ("How many?") are English only: no modern-Hebrew renderings. English is a
  transliteration or plain English ("Negel Vasser", "Bedtime"), in the Chabad spelling the site uses.
- Section names get entries too; they follow the same rule (חנוכה, מבצעים, י"ב פסוקים have Hebrew;
  Morning, Night, Getting ready for Shabbos do not).
- **All of the app's own messaging is English only**: buttons, celebrations, errors, the Shabbos screen,
  the parent area, dates (Sunday · Dec 6, 26 Kislev) and the parsha (Parshas Vayeshev). Ranks show the
  site's English name.
- Seed it from the sample week (about 55 distinct fillable items; §7.3 lists them) and extend it as new
  weeks and holidays appear. A dev script should run the glossary over a fetched week and list misses.
- **Fallback when nothing matches**: show the site's `name` unchanged as the single label, with the
  text direction detected from its first strong character, and take the icon from the `campaign`
  (§7.3). An unknown item is therefore always usable, just less polished.
- Never match on the `key` (`section:row`); it changes week to week. Never hide an item because it has
  no glossary entry.
- Descriptions are not translated. The "?" bubble shows the site's own text.
- Girls' and other grades' sheets may differ (OPEN_QUESTIONS #11). The glossary is keyed by name, so it
  covers them as entries are added; the fallback covers the rest.
- Later: let the glossary be updated without a deploy (§11).

### 5.3 Layout direction

- The page shell is always `lang="en" dir="ltr"`; the day ribbon runs left to right.
- One parent setting orders the two lines of a mission name: "Hebrew name first" (default: Hebrew large,
  English small) or "English name first". A name with no Hebrew line shows its English line large.
- Build with CSS logical properties (`margin-inline-start`, `inset-inline-end`, `text-align: start`) so
  one stylesheet serves both directions. No `left`/`right` in layout code.
- Every run of text that comes from the site or from a name is wrapped with `dir="auto"` (or `<bdi>`),
  so mixed strings like `Prepare נעגל וואסער` and punctuation next to Hebrew render in the right order.
- Hebrew and English labels are always **separate lines**, each with its own `lang` and `dir`, never
  one mixed sentence written by us.
- Icons that imply direction (back/next arrows, "undo") are mirrored in RTL. Icons of objects are not.
- Numbers are always Western digits (0–9), dates included.
- Set `lang="he"` and `lang="en"` on the respective lines so fonts, hyphenation and screen readers
  behave.

### 5.4 Typography

| Use | Font | Why |
|---|---|---|
| Hebrew labels and headings | **Rubik** (variable, 400–800) | Rounded, friendly, clear letterforms, covers Hebrew and Latin in one family so the two lines match |
| English labels, numbers | Rubik as well; **Fredoka** as an optional display face for big numbers and celebration text (it also has Hebrew) | One family keeps the page calm |
| Hebrew with nikud (parsha name, any pointed text) | **Frank Ruhl Libre** or **Noto Serif Hebrew** | Siddur-like square letters with well-placed nikud |
| Fallback | `"Noto Sans Hebrew", "Arial Hebrew", system-ui, sans-serif` | — |

- Young readers learn Hebrew from siddur-style square print. A rounded sans is usually fine, but this
  should be tried with real 1st graders. If they stumble, switch the Hebrew label font to Frank Ruhl
  Libre; make the Hebrew label font one CSS variable so this is a one-line change (§12).
- Sizes on a phone: Hebrew tile label 20–22 px bold; English tile label 14–15 px; section headers 22 px;
  counter digits 48 px or more. Hebrew is set about 10% larger than the English beside it, since Hebrew
  letters look smaller at the same size. Line height 1.3 or more for Hebrew.
- Labels may wrap to two lines; never truncate with "…".
- Self-host the font files with the app (the existing CSP blocks third-party origins, and no request
  should leave for a font CDN). Subset to Hebrew and Latin.
- Respect the browser's text-size setting; lay out in `rem`.

---

## 6. Colour, sound, animation

### 6.1 Palette

Warm paper background, dark ink outlines, a few saturated accents. No pure black, no pure white page.

| Role | Colour | Notes |
|---|---|---|
| Page background | `#FFF8EC` (cream) | |
| Tile background | `#FFFFFF` | 3 px ink outline, 20 px corner radius |
| Ink (outlines, text) | `#2D2A4A` | Passes AA on cream and white |
| Muted text | `#6B6880` | English secondary labels |
| Done | `#3A9A72` on `#DDF5E9` | Always with a tick |
| Just tapped / saving | `#FFE9A8` | |
| Problem | `#F08A24` on `#FFF0DC` | Orange, not red |
| Locked / not yet | `#C9C6D6` | |
| Gold (stars, goals, medals) | `#FFC83D` | |
| Section accents | Morning `#FFB648`, Davening `#4FA8D8`, Night `#7C6FD6`, Shabbos `#B58BE8`, Holiday `#E4572E`, Mivtzoim `#4FB286`, Week `#F2789F` | Used for section headers and icon fills |
| Child colours (8) | `#4FA8D8 #4FB286 #9B8CE8 #F2789F #FFB648 #E4572E #38B6B0 #8D6E63` | Header tint and avatar |

Check every text/background pair for WCAG AA. A dark theme is not planned for the first version.

### 6.2 Sound

- Short, soft, synthesised sounds (Web Audio, no audio files): a pop on tap, a two-note chime on save,
  a short rising phrase for "I'm done". No music, no voices, nothing longer than a second.
- A speaker button in the header mutes and unmutes; the choice is remembered on the device. Default: on,
  at low volume. Browsers only allow sound after a tap, which fits.
- Haptics (`navigator.vibrate`, 10–20 ms) where available, tied to the same switch.
- Silent in Shabbos mode.

### 6.3 Animation

- Purposeful and short: tile pop (150 ms), tick drawing (250 ms), section stars (600 ms), "done" card
  with falling stars (about 1.5 s, skippable by tapping).
- CSS transforms and opacity only, so it stays smooth on old tablets.
- `prefers-reduced-motion: reduce` turns all of it into instant state changes.
- Nothing loops. Nothing moves while the child is not interacting.

---

## 7. Icon system

### 7.1 Style

- **Hand-drawn inline SVG**, drawn for this app. No icon font, no emoji in the real UI (the emoji in the
  wireframes are placeholders).
- 64 × 64 viewBox. Ink outline `#2D2A4A`, 3 px, round caps and joins. Lines are slightly uneven on
  purpose (boxes are not quite square, curves not quite symmetrical) so it looks drawn with a marker.
- Flat fills: one or two palette colours per icon plus white. No gradients, shadows or tiny details.
  Each icon must read at 40 px.
- **Objects, not people.** A cup, a book, a pushka, a bed. No faces or figures. This keeps the same icon
  right for boys and girls, avoids tznius questions, and avoids drawing anyone davening. Hands are
  avoided where an object does the job.
- No Hebrew letters or words inside icons (the label does that), except the single-letter avatars.
- Three renderings from one drawing: **empty** (outline only, fills at 25% opacity), **done** (full
  colour), **locked** (ink at 40%, no fills). Do this with CSS variables or classes on the same SVG,
  not three files.
- The official site's `pictureUrl` photos and campaign logos are not used: they belong to Tzivos Hashem
  (PRINTOUT.md says personal printing only), they would mean loading images from another origin, and
  some are boy/girl specific.
- Deliver as one SVG sprite or one module of inline strings, keyed by the icon names below.

### 7.2 Style reference

These five set the style. They are XML-valid but were written by hand and **not rendered** while
writing this document; an illustrator or engineer should view and tidy them before using them as the
master.

Washing cup (`washing-cup`: נעגל וואסער, נטילת ידים):

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none" stroke="#2D2A4A" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
  <path d="M20 23c-1 11 1 21 4 28l17-.5c3-7 4.5-17 3.5-27.5z" fill="#8FD3E8"/>
  <path d="M19.5 23c5-4.5 20-4.5 25 0-5 3.5-20 3.5-25 0z" fill="#DDF4FB"/>
  <path d="M20 28c-10-1.5-10.5 13 1 12"/>
  <path d="M44.5 28c10-1.5 10.5 13-1 12"/>
  <path d="M26 32c-.5 5 .5 10 2 14" stroke="#fff" stroke-width="2.5"/>
  <path d="M53 46c-3 4-3 7 0 8 3-1 3-4 0-8z" fill="#4FA8D8" stroke-width="2"/>
  <path d="M11 48c-2.5 3.5-2.5 6 0 7 2.5-1 2.5-3.5 0-7z" fill="#4FA8D8" stroke-width="2"/>
</svg>
```

Tzedakah box (`pushka`: Daily Tzedaka):

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none" stroke="#2D2A4A" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="33" cy="13" r="7.5" fill="#FFC83D"/>
  <path d="M33 10v6" stroke-width="2.5"/>
  <path d="M16 30l33-1 1 26-35 1z" fill="#4FB286"/>
  <path d="M13 25l39-2 .5 7-39.5 1.5z" fill="#3A9A72"/>
  <path d="M26 27l13-.5"/>
  <path d="M32.5 49c-6-4.5-8-8-5-11 2-1.5 4-.5 5 1.5 1-2 3-3 5-1.5 3 3 1 6.5-5 11z" fill="#fff" stroke-width="2.5"/>
</svg>
```

Open sefer (`sefer`: learning items; variants add a small badge):

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none" stroke="#2D2A4A" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
  <path d="M6 22l1 31 25 2 25-2 1-31" fill="#E4572E"/>
  <path d="M32 21c-6-5-15-5.5-22-2.5l.5 30c6-3 15-2.5 21.5 2.5z" fill="#FFF6E0"/>
  <path d="M32 21c6-5 15-5.5 22-2.5l-.5 30c-6-3-15-2.5-21.5 2.5z" fill="#FFF6E0"/>
  <path d="M15 26c4-1.5 8-1.5 12 .5M15 33c4-1.5 8-1.5 12 .5M15 40c4-1.5 8-1.5 12 .5M37 26.5c4-2 8-2 12-.5M37 33.5c4-2 8-2 12-.5M37 40.5c4-2 8-2 12-.5" stroke="#B9A98A" stroke-width="2.5"/>
  <path d="M44 16l.5 13 3-2.5 3 2.5-.5-13" fill="#FFC83D" stroke-width="2.5"/>
</svg>
```

Chanukah menorah (`menorah`: מנורה, the חנוכה section):

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none" stroke="#2D2A4A" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
  <g stroke="#C98A00" stroke-width="3.5">
    <path d="M8 27c0 24 48 24 48 0"/>
    <path d="M16 27c0 15 32 15 32 0"/>
    <path d="M24 27c0 7 16 7 16 0"/>
    <path d="M32 21v34"/>
    <path d="M21 56.5l22-.5"/>
  </g>
  <g fill="#FF8A3D" stroke-width="2">
    <path d="M8 13c-3 4-3 7 0 8.5 3-1.5 3-4.5 0-8.5z"/>
    <path d="M16 13c-3 4-3 7 0 8.5 3-1.5 3-4.5 0-8.5z"/>
    <path d="M24 13c-3 4-3 7 0 8.5 3-1.5 3-4.5 0-8.5z"/>
    <path d="M32 6c-3.5 4.5-3.5 8 0 9.5 3.5-1.5 3.5-5 0-9.5z" fill="#FFC83D"/>
    <path d="M40 13c-3 4-3 7 0 8.5 3-1.5 3-4.5 0-8.5z"/>
    <path d="M48 13c-3 4-3 7 0 8.5 3-1.5 3-4.5 0-8.5z"/>
    <path d="M56 13c-3 4-3 7 0 8.5 3-1.5 3-4.5 0-8.5z"/>
  </g>
</svg>
```

Bed and moon (`bedtime`: Bedtime; also the "Night" section):

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none" stroke="#2D2A4A" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
  <path d="M43 7c-8 2-12 10-9 17 3 6.5 11 9 17.5 5-8 .5-13.5-5.5-13-12.5.5-4 2-7.5 4.5-9.5z" fill="#FFD166"/>
  <path d="M16 12l1.2 3.3 3.3 1.2-3.3 1.2L16 21l-1.2-3.3-3.3-1.2 3.3-1.2z" fill="#FFD166" stroke-width="2"/>
  <path d="M7 34l.5 23"/>
  <path d="M57 44l-.5 13"/>
  <path d="M7.5 45l49.5-.5-.5 8-49 .5z" fill="#9B8CE8"/>
  <path d="M11 44c-1-6 11-6.5 11.5-.5z" fill="#fff"/>
  <path d="M26 44.5c2-5 28-5 30.5-.5" fill="#C9C0F5"/>
</svg>
```

### 7.3 Icon list

**Sections** (matched by section name through the glossary; unknown section → `section-generic`, a
folded sheet with a star).

| Site section | Icon | Label (he · en) |
|---|---|---|
| Report Your Missions Daily | `report` clipboard with star | (not shown as a section; it is the "I'm done" button) |
| Waking up like a Chayol | `sunrise` | בבוקר · Morning |
| Davening like a Chayol | `siddur` | תפילה · Davening |
| Going to sleep like a Chayol | `bedtime` | בלילה · Night |
| Say the 12 Pesukim | `pesukim` speech bubble with 12 dots | י"ב פסוקים · 12 Pesukim |
| Sometime during the week | `calendar-week` | פעם בשבוע · This week |
| Preparing for Shabbos | `challah` | הכנה לשבת · Getting ready for Shabbos |
| Shabbos Mevorchim | `new-moon` thin moon and stars | שבת מברכים · Shabbos Mevorchim |
| Shabbos Davening | `shul` | תפילות שבת · Shabbos davening |
| During the Shabbos Meal | `shabbos-table` becher and challah | סעודת שבת · Shabbos meal |
| חנוכה | `menorah` | חנוכה · Chanukah |
| מבצעים | `megaphone` | מבצעים · Mivtzoim |
| Learn the 12 Pesukim | `medal-scroll` | הפסוקים שלי · My Pesukim |

**Mission items in the sample week.** Hebrew labels are proposals for the glossary; a Chabad educator
should review the wording.

| Site name | Icon | Label (he · en) |
|---|---|---|
| מודה אני | `sunrise-heart` sun rising with a small heart | מודה אני · Modeh Ani |
| נעגל וואסער | `washing-cup` | נעגל וואסער · Negel Vasser |
| Getting Dressed Modestly | `shirt` shirt on a hanger | לבוש צנוע · Getting dressed |
| ציצית | `tzitzis` four knotted strings on a corner | ציצית · Tzitzis |
| נטילת ידים | `washing-cup-drops` cup pouring | נטילת ידים · Netilas Yadayim |
| Daily Sefer Hamitzvos | `sefer` + badge "613 dots" | ספר המצוות · Sefer Hamitzvos |
| New Tanya Lines | `sefer` + flame badge | תניא · Tanya |
| Rebbe's Kapitel | `tehillim` small book with a crown-star | הקאפיטל של הרבי · Rebbe's Kapitel |
| Daily Tehillim | `harp` | תהלים · Tehillim |
| הלל | `notes-moon` music notes and a moon | הלל · Hallel |
| Daily Tzedaka | `pushka` | צדקה · Tzedaka |
| Shacharis | `siddur-sun` siddur with a morning sun | שחרית · Shacharis |
| Mincha | `siddur-afternoon` siddur with a low sun | מנחה · Mincha |
| Homework | `pencil-notebook` | שיעורי בית · Homework |
| מנורה | `menorah` | מנורה · Menorah |
| הנרות הללו | `flame-note` flame with a music note | הנרות הללו · Haneiros Halolu |
| הוספה בתורה | `sefer-plus` book with a plus | הוספה בתורה · Extra Torah |
| חנוכה געלט | `coins` | חנוכה געלט · Chanukah gelt |
| ברכות | `apple-bubble` apple with a speech bubble | ברכות · Brachos |
| קריאת שמע | `shema` siddur with stars | קריאת שמע · Shema |
| Prepare נעגל וואסער | `cup-bedside` cup and bowl by a bed | להכין נעגל וואסער · Prepare Negel Vasser |
| Bedtime | `bedtime` | לישון בזמן · Bedtime |
| Say the 12 Pessukim | `pesukim` | י"ב פסוקים · 12 Pesukim |
| Learning with Parents | `two-seforim` a big and a small book | לימוד עם הורים · Learning with parents |
| והלכת בדרכיו - … | `footsteps` | והלכת בדרכיו · Squad meeting |
| Rebbe Video | `play-screen` | וידאו של הרבי · Rebbe video |
| ותן טל ומטר | `rain-cloud` | ותן טל ומטר · V'sein Tal Umatar |
| Weekly Job | `broom` | תפקיד לשבת · Shabbos job |
| Tehillim Quota | `harp-count` | תהלים · Tehillim (how many) |
| Tehillim Minutes | `clock` | דקות תהלים · Tehillim minutes |
| In shul or group | `shul` | תהלים בשול · Tehillim in shul |
| Kabolas Shabbos | `candles` | קבלת שבת · Kabolas Shabbos |
| Shabbos Shacharis | `shul-sun` | שחרית של שבת · Shabbos Shacharis |
| Krias HaTorah | `torah-scroll` | קריאת התורה · Krias HaTorah |
| Shabbos Mincha | `shul-afternoon` | מנחה של שבת · Shabbos Mincha |
| Shabbos Meal Help | `tray` | עזרה בסעודה · Helping at the meal |
| Rebbe Story | `story-bubble` book with a speech bubble | סיפור של הרבי · Rebbe story |
| Sicha | `sefer-page` | שיחה · Sicha |
| Rebbe's Niggun, Sing Niggun | `music-notes` | ניגון · Niggun |
| Explain Niggun | `notes-bubble` | הסבר הניגון · About the niggun |
| Horachamon | `bentcher` | הרחמן · Horachamon |
| שמן | `latke-donut` | שמן · Oil foods |
| דריידל | `dreidel` | דריידל · Dreidel |
| מנורות ציבוריות | `big-menorah` | מנורה ציבורית · Public menorah |
| דבר תורה | `flame-bubble` | דבר תורה · Dvar Torah |
| כינוס צבאות ה' | `flag` | כינוס · Rally |
| Preparations (מבצעים) | `menorah-box` | הכנות למבצעים · Mivtzoim prep |
| Chanukah Car Parade | `car-menorah` | שיירת מנורות · Car parade |
| Mitzvah Chanukah Report | `camera-pencil` | דו"ח מבצעים · My report |
| Pamphlet / Dreidel / Menora … Report (numbers) | `pamphlet`, `dreidel`, `menorah-hand`, `menorah-group` | כמה חילקת? · How many? |
| Mivtzah Chanukah Report (minutes) | `clock` | דקות מבצעים · Mivtzoim minutes |

**Fallback by `campaign`** (when a mission name has no glossary entry):

| `campaign` | Icon |
|---|---|
| `Cheshbon-Hanefesh` | `checklist` |
| `Tefilla` | `siddur` |
| `Tehillim` | `harp` |
| `Chitas` | `three-seforim` |
| `tanya`, `sefer-hamitzvos` | `sefer` |
| `Mivtzoim` | `megaphone` |
| `Niggunim` | `music-notes` |
| `hiskashrus` | `heart-link` |
| `Father-son` | `two-seforim` |
| `Yom-Dipagra` | `calendar-star` |
| `Brias-Haguf` | `apple` |
| `Footsteps` | `footsteps` |
| anything else / null | `mission-generic` (star in a circle) |

**Actions and states.**

| Icon | Use |
|---|---|
| `tick` | done |
| `take-back` curved arrow (mirrored in RTL) | cancel a tap during the take-back window |
| `spinner-dots` | saving |
| `cloud-ok`, `cloud-sending`, `cloud-waiting`, `cloud-off` | sync indicator |
| `try-again` circular arrow with "!" | failed tile |
| `lock-small` | future day, closed week, saved tile bubble |
| `star-must` | mandatory |
| `star-big` | celebration, goal reached |
| `medal`, `rank-chevrons` | award cards, rank badge on the picker |
| `plus`, `minus`, `backspace`, `ok` | counters and number pad |
| `prev`, `next` (mirrored in RTL) | day navigation |
| `today-sun`, `week-star` | bottom tabs |
| `help` "?" | description bubble |
| `sound-on`, `sound-off` | mute |
| `grown-up` adult-and-key symbol | parent gate, "ask a parent" screens |
| `switch-child` two circles | avatar tap |
| `candles` | Shabbos chip and Shabbos screen |
| `resting` cloud with "z" | site unavailable |

---

## 8. Save model

### 8.1 Recommendation: automatic saving in small batches, no Submit button

Compared options:

| | Save every tap immediately | One "Submit" at the end | **Auto-save in small batches (recommended)** |
|---|---|---|---|
| Child's mental model | Simple | Easy to forget; lost work if the tab closes | Simple: "what I tap is saved" |
| Cost on the official site | Per tap: fetch page (280 KB) to validate + write + medals + fetch page to verify | Cheapest | One validate/verify cycle per burst of taps |
| Mistaken taps | Sent before the child notices; needs a delete to undo | Fixable until submit | Fixable during the take-back window, no delete ever |
| Feedback delay | Seconds per tap | None until the end | Instant on screen, confirmed a few seconds later |

So: **every tap updates the screen at once, sits in a short take-back window, and is then sent in a
batch with whatever else is waiting.** "I'm done!" is a celebration and a flush, not a requirement.

### 8.2 The cycle

```
tap ─► tile "just tapped" (take-back, 5 s) ─► queued ─► flush ─► server: validate → write(s) → medals → verify
                 │ tap again                              ▲                         │
                 └────────► cancelled, nothing sent       │                         ▼
                                                          │        tiles "saved" / "not saved", fresh week, awards
        flush triggers: 5 s after the last tap · leaving the day or tab · switching child · "I'm done!" · app hidden
```

Client rules:

- **Optimistic**: the tile changes immediately. It becomes "saved" only when the server's verified
  response says so.
- **One flush at a time per child.** Taps that arrive during a flush wait for the next one.
- At most about 30 marks per flush; more are split. This keeps one request short and inside the
  Worker's subrequest limits.
- On `visibilitychange` to hidden or `pagehide`, flush right away, skipping the take-back delay.
- After every flush the response carries the **fresh week**; the screen is redrawn from it. Marks made
  elsewhere in the meantime (official site, paper scan, another device) simply show up as done.
- Re-fetch the visible week when the tab comes back after more than a few minutes.

### 8.3 What the server does for a flush

One endpoint takes `{childId, weekStartJdn, marks[]}` where a mark is
`{missionKey, taskId, dayJdn?, kind, value?}`. For each request the Worker:

1. checks the session and that the child belongs to the signed-in family (existing `ownChild` check);
2. checks the week is inside the window (§4.1);
3. fetches and parses the live week (`fetchWeek`, which also guards against a wrong week);
4. for each mark, finds the live control by task ID and day and **rebuilds the write from the live
   page**, never from client-supplied IDs alone. It drops anything that is: not found, already done,
   future, unavailable, disabled or tester-verified, outside its active range, a removal, a number set
   to 0, or a number lowered without the parent flag;
5. applies the remaining writes with the existing throttle;
6. calls `updateMedalsRanks` once;
7. re-fetches the week and compares, as `syncSheet` does today;
8. returns per-mark results (`saved`, `already`, `failed`, `unverified`, `rejected` + reason), the fresh
   week, and any medal or rank result.

This is the existing plan/apply/verify logic with a different input. The kids' flow maps naturally onto
`ScannedSheet`-style cells and `planSync` with `allowRemovals: false`; engineers decide whether to reuse
`planSync` directly or add a sibling planner in `core`. Note one difference: `planSync` allows a number
to be changed to any non-zero value, while the kids' rule only allows raising it without the parent flag.

Cost per flush of *n* marks: two page fetches, *n* writes at 200 ms spacing, one medals call. A burst
of five taps takes roughly 3–5 seconds end to end, in the background. Caching the parsed week in the
isolate for a short time (the verify fetch of one flush can serve as the validation fetch of the next)
would cut this to one page fetch per flush; optional.

Rate limits: reuse the existing per-user limiter with a bucket for kids' writes (for example 600 marks
per user per day, one flush per child at a time).

### 8.4 Offline and interrupted saves

- The queue of unsent marks is kept on the device (per child), so closing the tab or losing the
  connection does not lose them. It holds only IDs and values: child ID, week, mission key, task ID,
  day, value.
- On the next start, or when the connection returns, the queue is sent. Because the server validates
  against the live page and writes are additive and idempotent, re-sending is safe.
- Marks that fall outside the window by the time they can be sent are dropped; the child is not told.
- If a flush ends with a network error after the request was sent, the client does not know what was
  written. It re-fetches the week and reconciles: marks that now show as done are "saved", the rest go
  back in the queue.
- A queue is never sent under a different signed-in account: it is tagged with the account and
  discarded if the account changes.

### 8.5 Reads

- One endpoint returns a week for a child as compact JSON (the parsed `MissionWeek`, plus `todayJdn`,
  the window bounds and per-item `writable` flags). Never return raw HTML, and strip nothing the UI
  needs: the parsed model contains no secrets.
- The response to the browser is small; the 280 KB fetch happens Worker-side.
- No mission data is stored server-side, as today.

---

## 9. Parent safeguards and privacy

### 9.1 Parent gate

A light barrier in front of everything that is not "fill in missions". It is friction for small
children, not security; the real protection is the session and the server rules.

- **How**: press and hold the lock for two seconds, then answer a question a 1st grader cannot:
  "Type this number: **forty-seven**" on a number pad (random each time, English or Hebrew words per the
  parent's language). Three wrong tries closes the gate for a minute.
- **Behind the gate (parent area)**: sign out; switch or reconnect the Tzivos Hashem account (links to
  the existing screens); language mode; Shabbos location; sound default; "open tzivoshashem.com" link
  for corrections; correcting a saved number downward (§2.3); error details; the privacy note and the
  "unofficial helper" disclaimer.
- **Not behind the gate**: choosing a child, filling in, mute.
- Account deletion and disconnecting stay in the existing app; the kids' site links to it and does not
  duplicate them.
- The gate closes again when the parent area is left or after two minutes idle.

### 9.2 Siblings on one device

- The child's colour tints every screen and the name sits in the header, so the wrong profile is
  noticed quickly.
- The picker appears on every cold start (§3.3).
- Additive-only limits the damage a sibling can do: they can add marks, not remove them.
- Optional later: a per-child picture code (three animals in order) before opening a profile (§11).

### 9.3 Session

- The Better Auth session lasts 30 days and refreshes on use, so a family tablet stays signed in.
- When it lapses, the child sees "ask a parent" (§3.8); unsent marks wait on the device.
- The session cookie stays `HttpOnly`, `Secure`, `SameSite=Lax`. Writes are POST with JSON and an
  origin check, as in the existing Worker.

### 9.4 Privacy

- **Server**: nothing new is stored. Same as today: account email, sessions, the encrypted Tzivos
  Hashem password, rate-limit counters. No mission data, no children's names, no marks.
- **Device** (`localStorage` / IndexedDB): last child ID, each child's colour, mute, language mode,
  Shabbos location, and the unsent-marks queue. No names beyond what is on screen, no credentials.
  "Sign out" in the parent area clears all of it.
- **No third parties**: no analytics, no ads, no font or script CDNs, no images loaded from
  tzivoshashem.com. The strict CSP of the existing Worker carries over.
- **Shown about a child**: first name, rank, their own missions. No last name, school, city, serial
  number or photo.
- **Logs**: the existing redaction rules apply (no admin key, no raw HTML). Do not log child names or
  mission contents.
- **Only the family's own children**: every read and write checks the child against that account's
  `getChildren`, as now.
- The site says clearly, on sign-in and in the parent area, that it is an unofficial helper.
- No links out of the child's area. No free-text entry anywhere a child can reach.

---

## 10. Technical recommendations (input for the engineers; they decide)

### 10.1 Separate Worker on its own subdomain

Recommended: a **second Worker** for the kids' site on a sibling subdomain (for example
`kids.<domain>` next to the existing app's `sheets.<domain>`), matching how the owner usually deploys
separate apps.

- Independent deploys and a separate, smaller bundle (no CV, print or AI code in the kids' app).
- A tighter surface: the kids' Worker exposes only children, week read, and marks write. No removals
  flag, no AI routes, no account deletion.
- Both Workers bind the **same D1 database** and share `BETTER_AUTH_SECRET` and the
  `CREDENTIALS_KEY_V*` secrets, so accounts and the connected Tzivos Hashem credentials are the same.
- The alternative (one Worker, a `/kids` path) is simpler for cookies but couples the two apps and
  their CSPs. Reasonable if a custom domain is not available yet.

### 10.2 Sharing the sign-in across subdomains

- Requires a **custom domain**. `*.workers.dev` is a public suffix, so cookies cannot be shared between
  two workers.dev hostnames.
- Better Auth: enable `advanced.crossSubDomainCookies` with the parent domain, and list both origins in
  `trustedOrigins`. Both Workers must build the auth instance from the same shared configuration.
- Simplest arrangement: each Worker mounts the same allow-listed `/api/auth/*` routes and its own
  `/auth/confirm` page with its own origin as `baseURL`; the session cookie is set on the parent domain
  and is valid on both. Check that magic-link `callbackURL`s are restricted to the two known origins.
- Schema migrations stay owned by one place (the existing `migrations/`), applied once.
- Each Worker keeps its own per-isolate cache of logged-in site clients. Whether two concurrent
  official-site sessions for one family disturb each other is unverified (§12); `withReauth` already
  recovers if one is dropped.

### 10.3 Monorepo

Turn the repo into a pnpm workspace so the two apps share code without path reach-ins:

```
packages/core        site client, parser, JDN, planner (today's core/)
packages/print       today's print/
packages/scan        today's scan/
packages/server      shared Worker pieces: auth setup, credential crypto, D1 store, per-user site client, rate limit, "today"
packages/ui-kit      optional: shared DOM helpers; kids' icons and glossary can live in apps/kids
apps/scan            today's worker/ + web/   (wrangler.toml moves here)
apps/kids            new Worker + web UI      (own wrangler.toml)
apps/cli             today's cli/
```

Move files first with no behaviour change, keep tests green, then build `apps/kids`.

### 10.4 Kids' front end

- Installable web app (manifest, icons, full-screen display) so it can sit on a tablet's home screen.
  A service worker for the app shell is optional for the first version; the device queue (§8.4) does not
  need one.
- The existing UI is framework-free TypeScript with a small `h()` helper. The kids' UI has more state
  (optimistic tiles, queue, animations); a small library such as Preact or Svelte would be reasonable.
  Either way, keep the bundle small for old tablets.
- Hebrew calendar and sunset times: `@hebcal/core` or similar, loaded client-side.
- Glossary and icons are data files in `apps/kids`, covered by a test that runs them against the
  sample week and reports unmatched items.
- Extend the demo server so the kids' UI can run against the sample week without credentials.
- New rules that belong in `core` (window check, kids' write rules, per-item `writable`) should be pure
  functions with tests, next to `planSync`.

### 10.5 Things to change or check in existing code

- `today` is computed from one global `TIMEZONE`; see §4.3.
- README says writes are 250 ms apart; `core/client.ts` defaults to 200 ms. Pick one.
- WORKFLOW.md's "~30 writes per child per week" understates a fully filled week (§1.4).

---

## 11. MVP vs later

**MVP**

- Sign-in and connect, reusing the existing flow; shared session if on a custom domain.
- Child picker with coloured letter avatars, last-child memory, switch from the header.
- Day view with all four item kinds, sections from the live page, "?" descriptions.
- Continuous day ribbon over the three-week window; future days locked; nothing older reachable.
- Week tab: weekly items, date-limited sections, star-missions strip, read-only pesukim row.
- Auto-save in batches with the take-back window, verification, per-tile states, sync indicator.
- Device queue for offline and interrupted saves.
- "I'm done!" tied to "Report Missions"; per-tile and end-of-day celebrations; generic medal/rank card.
- Glossary and icons for the items in the sample week, with name and campaign fallbacks.
- Hebrew + English labels, RTL shell, self-hosted fonts.
- Shabbos / Yom Tov screen using the time-zone default city.
- Parent gate and parent area (sign out, language, link to the official site).
- Error, offline, expired-session and site-down screens.
- Server-side enforcement: own children, window, additive-only, no future days, rate limits.

**Later**

- Parent-set Shabbos location; finer zmanim.
- "Read to me" audio for labels and descriptions (recorded, since browser speech handles Hebrew and
  Yiddish terms poorly).
- Child-chosen avatar emblem and colour; per-child picture code.
- "My Pesukim" badge shelf with stars per possuk.
- Named medals and a rank ladder view, once the response fields are verified.
- Optional parent review: hold a day's marks until a parent approves behind the gate (the official
  sheet has a parent signature box, so some families will want this).
- Parent-gated number corrections downward, if not in the MVP.
- Week-at-a-glance grid for older children and tablets.
- Glossary updates without a deploy; a way for parents to report an unlabeled item.
- Hebrew-only and English-first modes if not in the MVP.
- Dark theme; service worker for full offline start.
- Seasonal touches (the header changes for Chanukah, Purim and so on).

---

## 12. Open questions

Data and official site (several are already in `reference/docs/OPEN_QUESTIONS.md`):

1. **Resolved (owner, 2026-12-06): yes, the official site allows editing about 5–6 weeks back**, so the
   2-week window is safe and the read-only fallback is only an edge case. Original question: **Can past weeks be written, and how far back?** (#5) The whole "two weeks back" feature depends on
   it. Until verified, the UI treats a past week as writable and switches it to "closed" when writes do
   not verify (§3.8). If past weeks turn out to be read-only, they become view-only by default.
2. **Does `d=<jdn>` work for past weeks on `getMissionPage`?** (#4) `fetchWeek` already throws on a
   mismatch; the UI shows the "resting" screen.
3. **What `jdn` do non-Shabbos weekly items carry in a past week's page?** In the current week it is
   "today". The server uses whatever the live page gives; confirm it is sane for past weeks.
4. **Do girls' and other grades' sheets use the same four controls?** (#11) The design assumes yes and
   falls back gracefully on names and icons.
5. **`updateMedalsRanks` response fields**, and whether it persists awards or only reports them (#6).
   Until known: generic award cards, and it is called once per flush.
6. **The "5 of 7" rule.** Is 5 the real threshold for every mandatory daily item, and is it per week?
   The strip shows the star at 5 and no count either way.
7. **Do two simultaneous official-site sessions for one family conflict** (kids' Worker and scan Worker
   logged in at once)?
8. **Does the official site tolerate this write volume** (up to ~200 marks per child per week, in small
   bursts)? The official client itself writes per tap, so probably yes; keep the throttle.
9. **Does the site's own "today" follow US Eastern time or the family's?** This decides how early a new
   day's boxes appear for families in other time zones.
10. **Are quotas ever present outside Shabbos Mevorchim**, or available per child from another endpoint
    (`changeLevel.php` hints at levels)? Today the UI shows a goal only where the page has one.

Product:

11. **Window size**: three weeks in total (this document) or two?
12. **Un-check policy**: is "take-back window, then parent fixes it on the official site" acceptable, or
    should a parent be able to remove a mark from inside the kids' site behind the gate? That would be
    the first non-additive write in the web apps.
13. **Lowering a saved number**: behind the parent gate (this document), or not allowed at all?
14. **Should "I'm done!" tick the "Report Missions" item automatically**, as proposed, or should that
    stay a visible tile the child ticks themselves?
15. **Hebrew wording** of the glossary labels and section names: needs review by a Chabad educator
    (Yiddish vs Hebrew terms, spelling, what 1st graders actually call things).
16. **Hebrew font**: rounded sans (Rubik) or siddur-style serif for the youngest readers? Test with
    children.
17. **Default language mode and direction** for the expected families: Hebrew-first RTL (this document)
    or English-first?
18. **Shabbos screen**: is a device-side courtesy lock wanted, and is a time-zone default city good
    enough to start?
19. **Photos**: should a child's official photo ever be shown on the picker (needs `getPhoto.php`, not
    yet explored), or are letter avatars preferred for privacy?
20. **Name, domain and subdomain** for the kids' site; whether a custom domain is available for shared
    sign-in.
21. **Sound on by default?**
22. **Icons**: who draws the full set (about 70), and who signs off on how religious objects are drawn?
