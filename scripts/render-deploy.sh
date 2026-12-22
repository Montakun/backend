#!/usr/bin/env bash
# Build and run one commit of this repository on Render (the primary backend), wait until it is
# live, then check /api/health. Used by ci.yml (tag v*), render-env.yml and rollback.yml.
#   RENDER_API_KEY=... RENDER_PUBLIC_URL=https://montakun-backend.onrender.com scripts/render-deploy.sh <commit sha>
# Needs curl and jq. Render keeps the running version when a build or its health check fails.
set -euo pipefail

commit="${1:?usage: render-deploy.sh <commit sha>}"
: "${RENDER_API_KEY:?missing (Settings → Environments → production)}" "${RENDER_PUBLIC_URL:?missing}"
RENDER_SERVICE="${RENDER_SERVICE:-montakun-backend}"
api=https://api.render.com/v1
render() { curl -fsS --retry 3 --max-time 60 -H "Authorization: Bearer $RENDER_API_KEY" -H "Content-Type: application/json" "$@"; }

service="$(render "$api/services?name=$RENDER_SERVICE&type=web_service" |
  jq -r --arg n "$RENDER_SERVICE" '[.[].service | select(.name == $n)][0].id // empty')"
[ -n "$service" ] || { echo "::error::No Render web service named $RENDER_SERVICE"; exit 1; }

deploy="$(render -X POST "$api/services/$service/deploys" --data "{\"commitId\":\"$commit\"}" | jq -r '.id // empty')"
if [ -z "$deploy" ]; then # 202 Queued has no body: take the newest deploy
  sleep 5
  deploy="$(render "$api/services/$service/deploys?limit=1" | jq -r '.[0].deploy.id')"
fi
echo "Render deploy $deploy of $commit"

status=""
for _ in $(seq 1 120); do
  status="$(render "$api/services/$service/deploys/$deploy" | jq -r '.status')"
  case "$status" in
    live) break ;;
    build_failed | update_failed | canceled | deactivated | pre_deploy_failed)
      echo "::error::Render deploy $deploy ended as $status; the previous version keeps serving"
      exit 1
      ;;
  esac
  sleep 10
done
[ "$status" = live ] || { echo "::error::Render deploy $deploy is not live after 20 minutes (last: $status)"; exit 1; }

health="$(curl -fsS --retry 6 --retry-delay 10 --retry-all-errors --max-time 90 "$RENDER_PUBLIC_URL/api/health?deep=1")"
echo "health: $health"
jq -e '.ok and .dbOk and .db == "postgres" and .auth == "supabase"' <<<"$health" >/dev/null || {
  echo "::error::Render is live, but /api/health is not on Postgres + Supabase auth"
  exit 1
}
echo "$commit is live on $RENDER_PUBLIC_URL"
