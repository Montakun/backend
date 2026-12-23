#!/usr/bin/env bash
# Reads the backend's settings from the Fly.io app, where every secret is kept, into $settings
# (JSON: [{"key","value"}]). Sourced by render-env.sh and vps-deploy.sh; needs FLY_API_TOKEN, FLY_APP,
# flyctl and jq. Values are masked in the CI log.

# Only these settings are copied. A new secret of the app must be added here too.
KEYS='["DATABASE_URL","NEXT_PUBLIC_SUPABASE_URL","NEXT_PUBLIC_SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY",
"SUPABASE_JWT_SECRET","SESSION_SECRET","EDGE_SECRET","CRON_SECRET","IMPORT_TOKEN","R2_ACCOUNT_ID","R2_ACCESS_KEY_ID",
"R2_SECRET_ACCESS_KEY","R2_BUCKET","R2_PUBLIC_BASE_URL","AI_PROVIDER","CF_ACCOUNT_ID","CF_AI_TOKEN",
"FEEDBACK_EMAIL_TO","FEEDBACK_EMAIL_FROM","CF_EMAIL_TOKEN","CF_IMAGE_MODEL","CF_LLM_MODEL","CF_EMBED_MODEL","CHAT_URL","CHAT_API_KEY","CHAT_MODEL","CHAT_TIMEOUT_MS",
"TURNSTILE_SECRET_KEY","UPSTASH_REDIS_REST_URL","UPSTASH_REDIS_REST_TOKEN","UPLOAD_SIGNING_SECRET"]'

machine="$(flyctl machine list --app "$FLY_APP" --json | jq -r '(map(select(.state == "started")) + .)[0].id // empty')"
[ -n "$machine" ] || { echo "::error::The Fly app $FLY_APP has no machine"; exit 1; }
flyctl machine start "$machine" --app "$FLY_APP" >/dev/null 2>&1 || true
flyctl machine wait "$machine" --app "$FLY_APP" --state started >/dev/null 2>&1 || true

settings="$(flyctl machine exec "$machine" "printenv" --app "$FLY_APP" | jq -Rn --argjson keys "$KEYS" '
  [inputs | capture("^(?<key>[A-Z][A-Z0-9_]*)=(?<value>.*?)\r?$")] | map(select(.value != "" and (.key as $k | $keys | index($k))))')"
while IFS= read -r v; do [ -z "$v" ] || echo "::add-mask::$v"; done < <(jq -r '.[].value' <<<"$settings")
for k in DATABASE_URL NEXT_PUBLIC_SUPABASE_URL R2_BUCKET CRON_SECRET; do
  jq -e --arg k "$k" 'any(.[]; .key == $k)' <<<"$settings" >/dev/null || { echo "::error::Fly has no $k; nothing was changed"; exit 1; }
done
