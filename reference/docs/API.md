# API Reference

All paths are relative to `https://tzivoshashem.com`. Auth = `PHPSESSID` + `admin` cookies (see AUTH.md).
"Seen" = observed in network traffic; "In JS" = found in page source but not exercised.

---

## Account / family

### POST `/mobile/reg/ajax/auth.php` — login (seen)
Form: `username`, `password`. Response: plain-text admin key + `Set-Cookie: PHPSESSID`. See AUTH.md.

### POST `/mobile/reg/ajax/getChildren.php` — family + children (seen)
Form: `admin=<key>`. Response JSON (see `samples/getChildren.response.json`, type `GetChildrenResponse`):

```jsonc
{
  "parent": { "id": "100001", "father": "Avraham", "mother": "Sarah", "fatherPic": "img/….png", "motherPic": "…", "gear": 0 },
  "children": {
    "10001": {
      "user_id": "10001", "first": "Yosef", "last": "K", "first_he": "…", "last_he": "…",
      "gender": "M", "grade": "3", "school": "Example Cheder Boys", "school_id": "86", "class_id": "6111",
      "user_serial": "7000001", "rank": "Major", "rankOrd": "7",
      "chayolei": 1, "chayoleiRegistered": true, "tehillimSignIn": 1, "reg_year": "5787",
      "mobile_pic": "img/….png", "admin_id": "100001", …~60 more flags
    }
  },
  "msg": "", "keepOpen": []
}
```
Note: numeric IDs are **strings**; many flags are `0|1` numbers, some are booleans.

### Other family-page endpoints (seen on load, not inspected)
| Endpoint | Notes |
|---|---|
| POST `/mobile/reg/ajax/checkAdminInfo.php` | profile completeness check? |
| GET  `/mobile/chidon/ajax/getYear.php` | current Chidon year |
| POST `/chidonOld/chidon_drive/ajax/getChildren.php` | Chidon program children |
| POST `/mobile/reg/ajax/updateChidonInfo.php` | In JS |
| POST `/mobile/reg/ajax/delChild.php` | In JS — destructive, don't call |
| POST `/mobile/reg/ajax/updateInvite.php` | In JS |

---

## Missions (read)

### GET `/mobile/getMissionPage.php` — the full mission week as HTML (seen)
Query:
| Param | Value |
|---|---|
| `id` | child `user_id` |
| `daily` | `false` |
| `desktop` | `true` |
| `d` | optional — the **last day (JDN) of a 7-day window**. Only two forms return a real week: omit `d` → current week; `d` = Thursday of a **past** week → that week. Any other `d` (incl. the current week's future Thursday, clamped to today) → a misaligned window with only date-ranged special missions and no daily grid. A real page's `#previous` link = weekStart − 1. |

Response: an HTML **fragment** (~280 KB) containing every mission, its task/day IDs and current
state. See MISSION_PAGE.md and `samples/getMissionPage.response.html`.

The host page is `/mobile/missionsNew.html?id=<child>[&d=<jdn>]`, which loads this fragment via XHR.
Previous-week link example: `missionsNew.html?id=10001&d=2461378`.

### Other mission-page endpoints (seen on load)
| Endpoint | Notes |
|---|---|
| POST `/mobile/reg/ajax/checkAuth.php` | session check |
| POST `/mobile/reg/ajax/updateMissions.php` | fired on page load; purpose unknown (init/sync?) — not needed for marking |
| POST `/mobile/reg/ajax/getPhoto.php` | child photo |
| POST `/pesukim/ajax/getMechunachim.php` | `user_id` → `{success, data:[{mechunach_id, mechanech_user_id, name, verified, date_verified}]}` |
| POST `/pesukim/ajax/checkMechunachimTasks.php` | `user_id, mechunachim_tasks(JSON), mechunachim(JSON)` |
| POST `/pesukim/ajax/getRecruits.php` | `user_id` → `{success, data, duch_data}` |
| POST `/mobile/reg/ajax/changeLevel.php` | `user, level, age` → `{qty, min}` Tehillim quota level (In JS) |

### Medals / rank (seen, on Achievements page)
| Endpoint | Notes |
|---|---|
| GET  `/mobile/reg/medals/?id=<child>` | achievements page |
| GET/POST `/mobile/reg/medals/ajax/getMedalInfo.php` | `user_id` (+`subject_id`) → array `{id, medal, name, photo}` |
| POST `/mobile/reg/medals/ajax/getPoints.php` | |
| POST `/mobile/reg/medals/ajax/getRaffleInfo.php` | |
| POST `/mobile/reg/medals/ajax/getUserInfo.php` | |
| POST `/mobile/reg/ajax/getUser.php` | |
| GET  `/mobile/api/raffles/dashboard.php?user_id=<child>` | |
| GET  `/file_view.php?id=<n>` | image/file by ID |

### Print
`GET /mission_report/newParentPrint.php?id=<child>&admin=<urlencoded key>` — official printable
weekly sheet (see PRINTOUT.md). Has child + week selectors.

---

## Missions (write)

All writes are **GET** requests (yes, state-changing GETs) to a generic dispatcher:

```
GET /{add|delete}_functions.php?function_name=<fn>&parameters=<comma-joined>&update=1
```

The JS builds `parameters` with `Array.prototype.toString()`, so `undefined` → empty string
(hence trailing commas). Response is JSON: `1` / `"1"` on success, `false` on failure. The real
client only alerts on `success == false`.

| Mission kind | Add | Remove | `parameters` |
|---|---|---|---|
| Daily day-box (`span.dMark`) | `add_functions.php` `add_daily_task_mark2` | `delete_functions.php` `delete_daily_task_mark2` | `child,task,day` |
| Weekly checkbox (`input.box-check.weekly`) | `add_functions.php` `add_task_mark` | `delete_functions.php` `delete_task_mark` | `child,task,day,` (4th = mechunach_id, empty) |
| Number (`input.textInput`) | `add_functions.php` `add_mark` | — (send `0`) | `child,task,day,value` |

Observed examples:
```
/add_functions.php?function_name=add_daily_task_mark2&parameters=10001,17956563,2461381&update=1
/delete_functions.php?function_name=delete_daily_task_mark2&parameters=10001,17956563,2461381&update=1
/add_functions.php?function_name=add_task_mark&parameters=10001,17902132,2461380,&update=1
/add_functions.php?function_name=add_mark&parameters=10001,18255439,2461380,12&update=1
```

Semantics:
- `add_mark` **sets** (overwrites) the value — idempotent. The site fires it on every keyup.
- Daily/weekly add/delete are explicit (not toggles) — safe to repeat, but only send what changed.
- The JS also references `add_daily_task_mark` / `delete_daily_task_mark` (no `2`) for a
  `.box-check.daily` variant — not present on the current page; use the `2` versions for `dMark`s.
- 12-Pesukim "Learn" items use `value="task:day:mechunach"` → `add_task_mark` with 4th param = mechunach_id.
  They render `checked disabled` (tester-verified) — don't write them.

### POST `/ajax/updateMedalsRanks.php` — recompute awards (seen after every write)
Form: `user=<child>`. Response JSON `{ medal?: {subject_id,…}, rank?: {rank_ord,…} }`.
The client uses it only to show "Medal Awarded!/Promoted!" modals. **UNVERIFIED** whether the
server also persists awards here or in the write itself — call it once after a batch to be safe.
Note the path is `/ajax/…` (root), not `/mobile/ajax/…`.

---

## Constraints observed
- **Daily boxes only exist for days ≤ today.** Future days render as plain M/T/W/T labels with no IDs,
  so they cannot be written ahead of time.
- **Number inputs render for all 7 days** (e.g. "Say the 12 Pesukim") — including future days.
- Some missions are unavailable on some days (`span.unavilable-box`, e.g. Hallel on Friday).
- Some missions only apply in a JDN range: `li.task[data="<startJdn>:<endJdn>"]` (Chanukah, Mivtzoim).
- Weekly items carry the day they're bound to (e.g. Shabbos items → Shabbos JDN; others → today).
