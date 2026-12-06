# Open questions (verify in a build session)

| # | Question | How to check |
|---|---|---|
| 1 | Is the `auth.php` body exactly the `admin` cookie value? | Compare in DevTools, or `atob(body).startsWith(familyId+':')` |
| 2 | `auth.php` failure response format | Log in with a wrong password once |
| 3 | Does `getMissionPage.php` need the `admin` cookie, PHPSESSID, or both? | Drop one at a time (own child only) |
| 4 | Does `d=<jdn>` work on `getMissionPage.php` directly (not just `missionsNew.html`)? | Fetch with last week's JDN |
| 5 | Can past weeks still be written? How far back? | Mark something in last week; check the site |
| 6 | Does `updateMedalsRanks.php` persist awards, or only report them? | Skip it once, check Achievements next load |
| 7 | `checkAuth.php` request/response | Capture in DevTools |
| 8 | Logout endpoint; does the admin key survive logout / password change? | Capture; retest Print URL after |
| 9 | Exact HTML for a *checked* number input (`value="12"` attr?) and checked dMark (`:1` + `span.checked`) | Fetch page after marking; parser handles both but confirm |
| 10 | "All Children" print and parsha dropdown params on `newParentPrint.php` | Capture the request when switching |
| 11 | Girls' sheets / other grades — different sections or controls? | Fetch for each child |
