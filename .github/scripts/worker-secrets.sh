#!/usr/bin/env bash
# Generated secrets shared by the sheets Worker (apps/sheets) and the kids Worker (apps/kids).
#
# Cloudflare secrets are write-only, so a generated value can never be copied from one Worker to the other later.
# Rule: a generated secret is written to every Worker in the same step, from one in-memory value that is never printed.
#
#   worker-secrets.sh bootstrap   create CREDENTIALS_KEY_V1 / BETTER_AUTH_SECRET where missing everywhere;
#                                 if the kids Worker has none yet while the sheets Worker does, pair (below) automatically;
#                                 any other mismatch fails (→ run the "Pair kids app secrets" workflow)
#   worker-secrets.sh rotate      add CREDENTIALS_KEY_V<max+1> (max across both Workers) to every Worker
#   worker-secrets.sh pair        once, when the kids Worker joins an existing installation: add CREDENTIALS_KEY_V<max+1>
#                                 and a new BETTER_AUTH_SECRET to both Workers (everyone is signed out once)
#
# Needs CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID, jq, openssl.
# Run from the repository root.
set -euo pipefail

apps=(apps/sheets apps/kids)

list() { (cd "$1" && pnpm exec wrangler secret list --format json); }
has() { jq -e --arg n "$2" 'any(.[]; .name == $n)' <<<"$1" >/dev/null; }
max_key() { jq '[.[].name | capture("^CREDENTIALS_KEY_V(?<n>[0-9]+)$")? | .n | tonumber] | max // 0' <<<"$1"; }

# One random value, written to every Worker, never echoed.
put_all() {
  local name="$1" value
  value="$(openssl rand -base64 32 | tr -d '\n')"
  for app in "${apps[@]}"; do
    printf '%s' "$value" | (cd "$app" && pnpm exec wrangler secret put "$name" >/dev/null)
  done
  unset value
  echo "$name written to: ${apps[*]}"
}

declare -A secrets
for app in "${apps[@]}"; do secrets[$app]="$(list "$app")"; done

overall_max() {
  local m=0 v
  for app in "${apps[@]}"; do
    v="$(max_key "${secrets[$app]}")"
    if [ "$v" -gt "$m" ]; then m="$v"; fi
  done
  echo "$m"
}

pair() {
  next=$(($(overall_max) + 1))
  echo "pairing: CREDENTIALS_KEY_V$next and a new BETTER_AUTH_SECRET on ${apps[*]}"
  put_all "CREDENTIALS_KEY_V$next"
  put_all BETTER_AUTH_SECRET
}

pair_hint="Run the \"Pair kids app secrets\" workflow (Actions tab) once, then re-run this deploy."

case "${1:-}" in
  bootstrap)
    # Kids Worker joining an existing install: it has no generated secrets, the sheets Worker does.
    kids="${secrets[apps/kids]}" sheets="${secrets[apps/sheets]}"
    if [ "$(max_key "$kids")" = "0" ] && ! has "$kids" BETTER_AUTH_SECRET \
      && { [ "$(max_key "$sheets")" != "0" ] || has "$sheets" BETTER_AUTH_SECRET; }; then
      echo "kids Worker has no generated secrets yet: pairing both Workers (everyone is signed out once)"
      pair
      exit 0
    fi
    # Credentials key: every Worker must encrypt with the same highest version.
    maxes=()
    for app in "${apps[@]}"; do maxes+=("$(max_key "${secrets[$app]}")"); done
    if [ "$(printf '%s\n' "${maxes[@]}" | sort -u | wc -l)" -ne 1 ]; then
      echo "::error::Highest CREDENTIALS_KEY_V* differs between Workers (${apps[*]}: ${maxes[*]}). $pair_hint"
      exit 1
    fi
    if [ "${maxes[0]}" = "0" ]; then
      echo "no credentials key anywhere: generating CREDENTIALS_KEY_V1"
      put_all CREDENTIALS_KEY_V1
    else
      echo "credentials key V${maxes[0]} present on every Worker: leaving it alone"
    fi
    # Session-signing secret: present on all or on none.
    present=0
    for app in "${apps[@]}"; do if has "${secrets[$app]}" BETTER_AUTH_SECRET; then present=$((present + 1)); fi; done
    if [ "$present" -eq 0 ]; then
      put_all BETTER_AUTH_SECRET
    elif [ "$present" -ne "${#apps[@]}" ]; then
      echo "::error::BETTER_AUTH_SECRET is set on some Workers but not all. $pair_hint"
      exit 1
    else
      echo "BETTER_AUTH_SECRET present on every Worker"
    fi
    ;;
  rotate)
    next=$(($(overall_max) + 1))
    echo "adding CREDENTIALS_KEY_V$next"
    put_all "CREDENTIALS_KEY_V$next"
    ;;
  pair)
    pair
    ;;
  *)
    echo "usage: $0 bootstrap|rotate|pair" >&2
    exit 2
    ;;
esac
