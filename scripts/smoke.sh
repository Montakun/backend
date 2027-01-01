#!/usr/bin/env bash
# Smoke test of a running backend with the seed and dev sign-in (Docker Compose, CI Postgres job).
#   BASE_URL=http://localhost:4000 CRON_SECRET=... scripts/smoke.sh
# Needs curl and jq. EXPECT_DB=postgres (default) checks that /api/health reports real Postgres.
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:4000}"
EXPECT_DB="${EXPECT_DB:-postgres}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}
step() { echo "--> $*"; }

# GET/POST helper: prints the body to $tmp/body, returns the HTTP status on stdout.
req() {
  local method="$1" path="$2"
  shift 2
  curl -sS -o "$tmp/body" -D "$tmp/headers" -w '%{http_code}' -X "$method" "$@" "$BASE_URL$path"
}
expect_status() {
  local want="$1" got="$2" what="$3"
  [ "$got" = "$want" ] || fail "$what: HTTP $got (want $want): $(head -c 500 "$tmp/body")"
}

step "health"
code="$(req GET /api/health)"
expect_status 200 "$code" "GET /api/health"
jq -e --arg db "$EXPECT_DB" '.ok == true and .db == $db' "$tmp/body" >/dev/null ||
  fail "health: $(cat "$tmp/body")"

step "feed"
code="$(req GET '/api/prompts?limit=5')"
expect_status 200 "$code" "GET /api/prompts"
count="$(jq '.items | length' "$tmp/body")"
[ "$count" -ge 1 ] || fail "feed is empty (seed missing?)"
prompt_id="$(jq -r '.items[0].id' "$tmp/body")"

step "mixed home feed: two pages without repeats"
code="$(req GET '/api/prompts?tab=mix&limit=4')"
expect_status 200 "$code" "GET /api/prompts?tab=mix"
first="$(jq -c '[.items[].id]' "$tmp/body")"
cursor="$(jq -r '.nextCursor' "$tmp/body")"
code="$(req GET "/api/prompts?tab=mix&limit=4&cursor=$cursor")"
expect_status 200 "$code" "GET /api/prompts?tab=mix (page 2)"
jq -e --argjson first "$first" '([.items[].id] | length) > 0 and ([.items[].id] - $first | length) == (.items | length)' "$tmp/body" >/dev/null ||
  fail "mixed feed repeats prompts: $(head -c 500 "$tmp/body")"

step "search (no diacritics → unaccent + full-text)"
code="$(req GET '/api/prompts?q=mu%20cang%20chai')"
expect_status 200 "$code" "GET /api/prompts?q="
jq -e '[.items[].slug] | any(startswith("drone-over-the-mu-cang-chai"))' "$tmp/body" >/dev/null ||
  fail "search did not find the seeded ticket: $(head -c 500 "$tmp/body")"

step "dev sign-in"
code="$(req POST /api/dev/sign-in -H 'content-type: application/json' --data '{"handle":"minhthu"}')"
expect_status 200 "$code" "POST /api/dev/sign-in"
# Take the cookie from Set-Cookie ourselves (it is Secure when NODE_ENV=production).
cookie="$(grep -i '^set-cookie: montakun_dev=' "$tmp/headers" | head -1 | sed -E 's/^[Ss]et-[Cc]ookie: ([^;]*).*/\1/' | tr -d '\r')"
[ -n "$cookie" ] || fail "no montakun_dev cookie"
grep -i '^set-cookie: montakun_dev=' "$tmp/headers" | grep -qi 'httponly' || fail "session cookie is not HttpOnly"
code="$(req GET /api/me -H "cookie: $cookie")"
expect_status 200 "$code" "GET /api/me"
jq -e '.viewer.handle == "minhthu"' "$tmp/body" >/dev/null || fail "me: $(cat "$tmp/body")"

step "like (transaction on the real driver)"
code="$(req POST "/api/prompts/$prompt_id/like" -H "cookie: $cookie" -H 'content-type: application/json' --data '{"dwellMs":15000}')"
expect_status 200 "$code" "POST /api/prompts/:id/like"
liked="$(jq -r '.liked' "$tmp/body")"
# Toggle back if the seed already had this like, so the run leaves a like in place either way.
if [ "$liked" != "true" ]; then
  code="$(req POST "/api/prompts/$prompt_id/like" -H "cookie: $cookie" -H 'content-type: application/json' --data '{"dwellMs":15000}')"
  expect_status 200 "$code" "POST /api/prompts/:id/like (again)"
  jq -e '.liked == true' "$tmp/body" >/dev/null || fail "like: $(cat "$tmp/body")"
fi

step "the same click twice at once (only a real database runs two transactions side by side)"
for path in "/api/prompts/$prompt_id/save" "/api/prompts/$prompt_id/like" "/api/users/quanghuy/follow"; do
  for round in 1 2 3; do
    for i in 1 2 3; do
      curl -sS -o /dev/null -w '%{http_code}\n' -X POST -H "cookie: $cookie" -H 'content-type: application/json' \
        --data '{}' "$BASE_URL$path" >"$tmp/twin$i" &
    done
    wait
    [ "$(cat "$tmp"/twin[123] | sort -u)" = "200" ] ||
      fail "POST $path three times at once: $(cat "$tmp"/twin[123] | tr '\n' ' ')"
  done
done

step "admin overview"
code="$(req POST /api/dev/sign-in -H 'content-type: application/json' --data '{"handle":"admin"}')"
expect_status 200 "$code" "POST /api/dev/sign-in (admin)"
admin="$(grep -i '^set-cookie: montakun_dev=' "$tmp/headers" | head -1 | sed -E 's/^[Ss]et-[Cc]ookie: ([^;]*).*/\1/' | tr -d '\r')"
code="$(req GET /api/admin/overview -H "cookie: $admin")"
expect_status 200 "$code" "GET /api/admin/overview"
jq -e '.users.total > 0 and .prompts.total > 0 and (.daily | length) == 14' "$tmp/body" >/dev/null || fail "overview: $(cat "$tmp/body")"
code="$(req GET /api/admin/overview -H "cookie: $cookie")"
expect_status 403 "$code" "GET /api/admin/overview as a normal user"

step "cron is refused without the secret"
code="$(req POST /api/internal/cron/all)"
[ -z "${CRON_SECRET:-}" ] || expect_status 401 "$code" "POST /api/internal/cron/all without a token"

auth=()
[ -z "${CRON_SECRET:-}" ] || auth=(-H "authorization: Bearer $CRON_SECRET")

step "cron/all (first run)"
code="$(req POST /api/internal/cron/all ${auth[@]+"${auth[@]}"})"
expect_status 200 "$code" "POST /api/internal/cron/all"
jq -e '.job == "all" and (.details | length) == 3' "$tmp/body" >/dev/null || fail "cron: $(cat "$tmp/body")"
echo "    processed: $(jq -c '[.details[] | {job, processed}]' "$tmp/body")"

step "cron/all (second run changes nothing)"
code="$(req POST /api/internal/cron/all ${auth[@]+"${auth[@]}"})"
expect_status 200 "$code" "POST /api/internal/cron/all (again)"
jq -e '.processed == 0' "$tmp/body" >/dev/null || fail "second cron run was not idempotent: $(cat "$tmp/body")"

echo "OK: smoke test passed against $BASE_URL"
