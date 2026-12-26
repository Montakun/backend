#!/usr/bin/env bash
# Copy the backend's settings from the Fly.io app (standby) to the Render service (primary), so
# both hosts run with the same database, storage and keys. Used by render-env.yml. Prints the names
# of the settings only, never a value.
#   FLY_API_TOKEN=... RENDER_API_KEY=... FLY_APP=... scripts/render-env.sh
# Needs flyctl, curl and jq.
set -euo pipefail

: "${FLY_API_TOKEN:?missing}" "${RENDER_API_KEY:?missing (Settings → Environments → production)}" "${FLY_APP:?missing}"
RENDER_SERVICE="${RENDER_SERVICE:-montakun-backend}"
render() { curl -fsS --retry 3 --max-time 60 -H "Authorization: Bearer $RENDER_API_KEY" -H "Content-Type: application/json" "$@"; }

# Fixed on Render. First hop of X-Forwarded-For is the visitor: calls arrive through Vercel.
STATIC='{"NODE_ENV":"production","HOST":"0.0.0.0","PORT":"4000","AUTH_MODE":"supabase","DB_MIGRATE":"1","SEED":"0","TRUST_PROXY":"1"}'

service="$(render "https://api.render.com/v1/services?name=$RENDER_SERVICE&type=web_service" |
  jq -r --arg n "$RENDER_SERVICE" '[.[].service | select(.name == $n)][0].id // empty')"
[ -n "$service" ] || { echo "::error::No Render web service named $RENDER_SERVICE"; exit 1; }

# shellcheck source=scripts/fly-settings.sh
. "$(dirname "$0")/fly-settings.sh"

body="$(jq -c --argjson fixed "$STATIC" '. + ($fixed | to_entries)' <<<"$settings")"
render -X PUT --data-binary @- "https://api.render.com/v1/services/$service/env-vars" <<<"$body" >/dev/null
echo "Copied to Render service $RENDER_SERVICE:"
jq -r '.[].key' <<<"$body" | sort | sed 's/^/  /'
