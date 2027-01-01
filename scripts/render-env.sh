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

# Only these settings are copied. A new secret of the app must be added here too.
KEYS='["DATABASE_URL","NEXT_PUBLIC_SUPABASE_URL","NEXT_PUBLIC_SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY",
"SUPABASE_JWT_SECRET","SESSION_SECRET","EDGE_SECRET","CRON_SECRET","IMPORT_TOKEN","R2_ACCOUNT_ID","R2_ACCESS_KEY_ID",
"R2_SECRET_ACCESS_KEY","R2_BUCKET","R2_PUBLIC_BASE_URL","AI_PROVIDER","DEFAULT_PROVIDER","FAL_KEY","WEBHOOK_BASE_URL","CF_ACCOUNT_ID","CF_AI_TOKEN",
"FEEDBACK_EMAIL_TO","FEEDBACK_EMAIL_FROM","CF_EMAIL_TOKEN","CF_IMAGE_MODEL","CF_LLM_MODEL","CF_EMBED_MODEL","CHAT_URL","CHAT_API_KEY","CHAT_MODEL","CHAT_TIMEOUT_MS",
"TURNSTILE_SECRET_KEY","UPSTASH_REDIS_REST_URL","UPSTASH_REDIS_REST_TOKEN","UPLOAD_SIGNING_SECRET"]'
# Fixed on Render. First hop of X-Forwarded-For is the visitor: calls arrive through Vercel.
STATIC='{"NODE_ENV":"production","HOST":"0.0.0.0","PORT":"4000","AUTH_MODE":"supabase","DB_MIGRATE":"1","SEED":"0","TRUST_PROXY":"1"}'

service="$(render "https://api.render.com/v1/services?name=$RENDER_SERVICE&type=web_service" |
  jq -r --arg n "$RENDER_SERVICE" '[.[].service | select(.name == $n)][0].id // empty')"
[ -n "$service" ] || { echo "::error::No Render web service named $RENDER_SERVICE"; exit 1; }

machine="$(flyctl machine list --app "$FLY_APP" --json | jq -r '(map(select(.state == "started")) + .)[0].id // empty')"
[ -n "$machine" ] || { echo "::error::The Fly app $FLY_APP has no machine"; exit 1; }
flyctl machine start "$machine" --app "$FLY_APP" >/dev/null 2>&1 || true
flyctl machine wait "$machine" --app "$FLY_APP" --state started >/dev/null 2>&1 || true

settings="$(flyctl machine exec "$machine" "printenv" --app "$FLY_APP" | jq -Rn --argjson keys "$KEYS" '
  [inputs | capture("^(?<key>[A-Z][A-Z0-9_]*)=(?<value>.*?)\r?$")] | map(select(.value != "" and (.key as $k | $keys | index($k))))')"
while IFS= read -r v; do [ -z "$v" ] || echo "::add-mask::$v"; done < <(jq -r '.[].value' <<<"$settings")
for k in DATABASE_URL NEXT_PUBLIC_SUPABASE_URL R2_BUCKET CRON_SECRET; do
  jq -e --arg k "$k" 'any(.[]; .key == $k)' <<<"$settings" >/dev/null || { echo "::error::Fly has no $k; nothing was changed on Render"; exit 1; }
done

body="$(jq -c --argjson fixed "$STATIC" '. + ($fixed | to_entries)' <<<"$settings")"
render -X PUT --data-binary @- "https://api.render.com/v1/services/$service/env-vars" <<<"$body" >/dev/null
echo "Copied to Render service $RENDER_SERVICE:"
jq -r '.[].key' <<<"$body" | sort | sed 's/^/  /'
