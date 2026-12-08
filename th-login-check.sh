#!/usr/bin/env bash
# Replays core/client.ts login() against tzivoshashem.com and prints a redacted diagnosis.
# Usage: TH_USER='you@example.com' TH_PASS='secret' bash th-login-check.sh
set -euo pipefail
: "${TH_USER:?set TH_USER}" "${TH_PASS:?set TH_PASS}"
d=$(mktemp -d)
UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'

try() { # $1 = label, $2 = username to send
  curl -sS -D "$d/h" -o "$d/b" -w '%{http_code}' -X POST 'https://tzivoshashem.com/mobile/reg/ajax/auth.php' \
    -A "$UA" -H 'X-Requested-With: XMLHttpRequest' -H 'Origin: https://tzivoshashem.com' \
    -H 'Referer: https://tzivoshashem.com/mobile/reg/' \
    --data-urlencode "username=$2" --data-urlencode "password=$TH_PASS" > "$d/code"
  echo "== $1: HTTP $(cat "$d/code")"
  echo "   cookies set: $(grep -i '^set-cookie' "$d/h" | sed -E 's/^[Ss]et-[Cc]ookie: *([^=]+)=.*/\1/' | tr '\n' ' ')"
  python3 - "$d/b" <<'PY'
import base64, re, sys
raw = open(sys.argv[1], 'rb').read()
b = raw.decode('utf-8', 'replace').strip().strip('"')
print(f"   body: {len(raw)} bytes")
try:
    dec = base64.b64decode(b, validate=True).decode()
    m = re.match(r'^(\d+):', dec)
    print(f"   SUCCESS: admin key for family {m.group(1)}" if m else "   base64 but not id:hash")
except Exception:
    # Not a key: show it, with long tokens masked, so we can see the failure message.
    print("   body text:", re.sub(r'[A-Za-z0-9+/]{24,}=*', '<token>', b)[:300])
PY
}

try "as given" "$TH_USER"
lc=$(printf '%s' "$TH_USER" | tr 'A-Z' 'a-z' | xargs)
[ "$lc" != "$TH_USER" ] && try "lowercased/trimmed" "$lc"
rm -rf "$d"
