#!/usr/bin/env bash
# Deploy one release of ghcr.io/montakun/backend to Fly.io (the standby backend), then check /api/health.
# Used by ci.yml (tag v*) and rollback.yml.
#   FLY_API_TOKEN=... FLY_APP=backend-thni4q scripts/fly-deploy.sh v0.1.0
# The image is copied from GHCR to registry.fly.io first, so the GHCR package can stay private.
# Needs flyctl, docker (already logged in to ghcr.io), curl and jq.
set -euo pipefail

tag="${1:?usage: fly-deploy.sh <release tag, e.g. v0.1.0>}"
FLY_APP="${FLY_APP:-backend-thni4q}"
FLY_PUBLIC_URL="${FLY_PUBLIC_URL:-https://$FLY_APP.fly.dev}"
for v in FLY_API_TOKEN; do
  if [ -z "${!v:-}" ]; then
    echo "::error::$v is missing (Settings → Environments → production)."
    exit 1
  fi
done

src="ghcr.io/montakun/backend:${tag}"
dst="registry.fly.io/${FLY_APP}:${tag}"
echo "Copying $src to $dst"
docker pull "$src"
docker tag "$src" "$dst"
flyctl auth docker
docker push "$dst"

# bluegreen (fly.toml): the old Machine keeps serving until the new one passes /api/health.
flyctl deploy --config fly.toml --app "$FLY_APP" --image "$dst" --wait-timeout 10m

# The app must answer on its public URL with the production settings.
health="$(curl -fsS --retry 5 --retry-delay 10 --retry-all-errors --max-time 60 "$FLY_PUBLIC_URL/api/health")"
echo "health: $health"
jq -e '.ok == true and .db == "postgres" and .auth == "supabase"' <<<"$health" >/dev/null || {
  echo "::error::/api/health is not ok, or not on Postgres + Supabase auth: $health"
  exit 1
}
echo "$tag is live on $FLY_PUBLIC_URL"
