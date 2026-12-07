# Verifying the open questions against the live site

The build environment had no credentials, so OPEN_QUESTIONS 1–4 and 9 (reference/docs/OPEN_QUESTIONS.md)
could not be checked there. These are the exact steps to run **with your own account, on your own
children only** (IDs from `th children`). Nothing here touches anyone else's data.

The client is already written to work with either answer where that is possible — each section says
what the code does today and what to change if the answer is the "other" one.

## Rules while probing

- Never paste the output of these commands anywhere without reading it first. None of the commands
  below print the admin key, PHPSESSID, password or the raw mission HTML — keep it that way.
- The cookie jar holds live secrets. It lives in a private temp dir and is deleted at the end.
- Use one child, one mission, and undo every write you make (step 9 shows how).

## Setup (once per shell)

```sh
pnpm install
cp .env.example .env 2>/dev/null || true   # then put TH_USER=… and TH_PASS=… in .env (gitignored)
pnpm th children                           # pick ONE of your child IDs
export CHILD=<your child id>

# For the raw-HTTP checks:
umask 077
T=$(mktemp -d)                             # holds the cookie jar; deleted at the end
read -r  -p 'username: ' TH_U
read -rs -p 'password: ' TH_P; echo
UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'
B=https://tzivoshashem.com
xhr() { curl -sS -A "$UA" -H 'X-Requested-With: XMLHttpRequest' -H "Origin: $B" "$@"; }
```

## Q1 — Is the `auth.php` body exactly the `admin` cookie value?

```sh
xhr -c "$T/jar" -e "$B/mobile/reg/" \
    --data-urlencode "username=$TH_U" --data-urlencode "password=$TH_P" \
    "$B/mobile/reg/ajax/auth.php" -o "$T/body"
echo "length: $(wc -c < "$T/body")"
echo "family id prefix: $(base64 -d < "$T/body" 2>/dev/null | cut -d: -f1)"     # should be your family id
echo "hash part length: $(base64 -d < "$T/body" 2>/dev/null | cut -d: -f2 | tr -d '\n' | wc -c)"   # expect 64
grep -c PHPSESSID "$T/jar"     # expect 1
awk '$6=="admin"' "$T/jar" | wc -l     # 0 ⇒ the server does NOT set admin itself (JS does)
```

Then in a browser: log in, open DevTools → Application → Cookies → `admin`. Compare it with the body
**without printing either**:

```sh
read -rs -p 'paste admin cookie from DevTools: ' BROWSER_ADMIN; echo
node -e 'const [a,b]=process.argv.slice(1);const d=decodeURIComponent;console.log({raw:a===b,decoded:d(a)===d(b)})' \
  "$BROWSER_ADMIN" "$(cat "$T/body")"
unset BROWSER_ADMIN
```

Record: body is plain text? `decoded: true`? Does the browser cookie keep `=`/`/` raw (js-cookie) or
percent-encoded?

What the code does now (packages/core/src/client.ts `login`): trims the body, strips surrounding quotes, decodes it
if percent-encoded, requires base64 of `<digits>:…`, then sends `admin=encodeURIComponent(body)`.
Percent-encoding is deliberate: PHP url-decodes cookie values, so a raw `+` would become a space.
If the server ever sets `admin` itself, that value is used instead. **If `decoded` is false**, the
key is derived from the body some other way. Capture what the page's JS does with the body and change
`login()` to match.

## Q2 — `auth.php` failure format

```sh
xhr -c "$T/badjar" -e "$B/mobile/reg/" -w 'HTTP %{http_code}\n' \
    --data-urlencode "username=$TH_U" --data-urlencode "password=definitely-wrong-$RANDOM" \
    "$B/mobile/reg/ajax/auth.php" -o "$T/badbody"
echo "length: $(wc -c < "$T/badbody")"; head -c 200 "$T/badbody"; echo   # a failure body holds no secrets
grep -c PHPSESSID "$T/badjar"
```

Record the status, the body, and whether a PHPSESSID is still issued. What the code does now: anything
that is not a base64 `id:hash` string (or a non-2xx status, or a missing PHPSESSID) counts as `AuthError`.
That is correct for any of `''`, `0`, `false` or an HTML message, so there is nothing to change unless the
failure body somehow looks like a key.

## Q3 — Does `getMissionPage.php` need `admin`, PHPSESSID, or both?

Uses the jar from Q1. Prints only sizes and a content marker, never the HTML.

```sh
SID=$(awk '$6=="PHPSESSID"{print $7}' "$T/jar")
ADM=$(node -e 'process.stdout.write(encodeURIComponent(require("fs").readFileSync(process.argv[1],"utf8").trim()))' "$T/body")
probe() {  # $1 = label, $2 = Cookie header value
  xhr -H "Cookie: $2" -e "$B/mobile/missionsNew.html?id=$CHILD" \
      "$B/mobile/getMissionPage.php?id=$CHILD&daily=false&desktop=true" -o "$T/page" -w "$1: HTTP %{http_code}, "
  echo "$(wc -c < "$T/page") bytes, panel-heading count $(grep -c panel-heading "$T/page")"
}
probe both    "PHPSESSID=$SID; admin=$ADM"
probe sidOnly "PHPSESSID=$SID"
probe admOnly "admin=$ADM"
probe none    ""
rm -f "$T/page"
unset SID ADM
```

Record which variants return the page (panel-heading count > 0). What the code does now: always sends
both, and re-logs in once when a page comes back without `panel-heading`. Nothing needs to change for
any answer. If `admOnly` works, note it in reference/docs/SECURITY_NOTES.md, because the admin key is then
a long-lived credential on its own.

## Q4 — Does `d=<jdn>` work on `getMissionPage.php` directly?

The CLI checks this for you. `fetchWeek` (packages/core/src/sync.ts) throws `WeekMismatchError` when the page it gets
back is not the week it asked for.

```sh
pnpm th week $CHILD --week "$(date -d '7 days ago' +%F)"     # macOS: date -v-7d +%F
pnpm th week $CHILD --week "$(date -d '14 days ago' +%F)"
```

- Works ⇒ the header says `week of <that Friday>`.
- Ignored ⇒ the command fails with `Asked for the week of JDN … but the site returned the week starting …`.

What the code does now: it always passes `d=` and always verifies the result. **If `d` is ignored**,
past-week sync is impossible through this endpoint. Writes for the current week are unaffected, and
`th scan` will refuse a last-week sheet instead of writing it onto this week. The next thing to try is
loading `missionsNew.html?id=…&d=…` first, in the same session, in case `d` is kept in the session.

## Q9 — HTML of a *checked* number input and a *checked* daily box

Pick a daily box for **today** and today's 12-Pesukim number cell from `pnpm th week $CHILD`.
(`--day` is the column: 0 = Friday … 6 = Thursday.)

```sh
pnpm th week $CHILD                                        # note keys, e.g. 0:0 (box) and 4:0 (number)
DAY=$(( ($(date +%u) + 2) % 7 ))                           # today's column (Fri=0)
pnpm th mark $CHILD 0:0 --day $DAY --dry-run
pnpm th mark $CHILD 0:0 --day $DAY                         # expect "verified: checked"
pnpm th mark $CHILD 4:0 --day $DAY --value 3               # expect "verified: value 3"
```

`th mark` re-fetches the page and parses it, so **`verified:` already confirms the parser reads both
states**. To record the exact markup (these snippets contain only IDs, no secrets):

```sh
xhr -b "$T/jar" -e "$B/mobile/missionsNew.html?id=$CHILD" \
    "$B/mobile/getMissionPage.php?id=$CHILD&daily=false&desktop=true" -o "$T/page"
grep -oE "<span class='dMarkID' id='[0-9]+:[0-9]+:1'></span>[[:space:]]*<span class='[a-z]+'" "$T/page" | head -3
grep -oE '<input[^>]*class="textInput"[^>]*value="[0-9]+"[^>]*>' "$T/page" | head -3
rm -f "$T/page"
```

Then undo:

```sh
pnpm th mark $CHILD 0:0 --day $DAY --remove
pnpm th mark $CHILD 4:0 --day $DAY --remove                # sets 0 (the site has no delete for numbers)
```

What the code does now: a box counts as checked if its id ends in `:1` **or** it has a sibling
`span.checked`. A number's value is read from the `value="…"` attribute. **If the number shows as `_`
after a verified write** (for example, the value is filled in by an inline script instead of an
attribute), `th mark` will print `UNVERIFIED`. In that case, capture the markup with the grep above
(widen it to the input's `<td>`) and extend `parseDailyCells` / the weekly number branch in
packages/core/src/parseMissionPage.ts.

## Cleanup

```sh
rm -rf "$T"; unset TH_U TH_P T
```

## Recording results

Update the table in reference/docs/OPEN_QUESTIONS.md (and AUTH.md / API.md where they say
**UNVERIFIED**) with what you saw. Add a redacted fixture only if markup changed. Strip the
Print link, which contains the admin key, before committing any HTML.
