#!/usr/bin/env bash
# Runs on the VPS, as the only thing the CI key may do (forced command in authorized_keys):
#   ssh deploy@vps "backend v0.1.20"    < token that may read the GHCR package
#   ssh deploy@vps "frontend v0.1.20"   < token that may read the GHCR package
#   ssh deploy@vps "env"                < backend settings, KEY=value lines
# A release that does not become healthy is replaced by the one that ran before.
set -euo pipefail
cd "${MONTAKUN_DIR:-/opt/montakun}"
umask 077

die() { echo "deploy.sh: $*" >&2; exit 1; }
read -r what tag extra <<<"${SSH_ORIGINAL_COMMAND:-$*}" || true
[ -z "${extra:-}" ] || die "too many arguments"

exec 9>.lock
flock -w 600 9 || die "another deploy is still running"

get() { sed -n "s/^$1=//p" .env | tail -1; }
put() { # key value
  { grep -v "^$1=" .env || true; [ -z "$2" ] || echo "$1=$2"; } >.env.new
  mv .env.new .env
}

if [ "$what" = env ]; then
  cat >backend.env.new
  for k in DATABASE_URL NEXT_PUBLIC_SUPABASE_URL R2_BUCKET EDGE_SECRET CRON_SECRET; do
    grep -q "^$k=." backend.env.new || { rm backend.env.new; die "$k is missing; nothing was changed"; }
  done
  mv backend.env.new backend.env
  # The website proves itself to the backend with the same secret.
  grep '^EDGE_SECRET=' backend.env >frontend.env
  for s in backend frontend; do
    [ -z "$(docker ps -q --filter "label=com.docker.compose.project=montakun" --filter "label=com.docker.compose.service=$s")" ] ||
      docker compose up -d --no-deps --wait --wait-timeout 120 "$s"
  done
  echo "settings saved: $(cut -d= -f1 backend.env | sort | tr '\n' ' ')"
  exit 0
fi

case "$what" in
  backend) repo=ghcr.io/montakun/backend var=BACKEND_TAG ;;
  frontend) repo=ghcr.io/montakun/frontend-prompts var=FRONTEND_TAG ;;
  *) die "usage: backend <tag> | frontend <tag> | env" ;;
esac
[[ "${tag:-}" =~ ^v[0-9A-Za-z._-]+$ ]] || die "not a release tag: ${tag:-}"
[ -s "$what.env" ] || die "$what.env is missing: send the settings first"

if ! docker image inspect "$repo:$tag" >/dev/null 2>&1; then
  # The token lives for this pull only.
  DOCKER_CONFIG="$(mktemp -d)"
  export DOCKER_CONFIG
  trap 'rm -rf "$DOCKER_CONFIG"' EXIT
  docker login ghcr.io -u ci --password-stdin >/dev/null 2>&1 || die "GHCR refused the token"
  docker pull -q "$repo:$tag"
  unset DOCKER_CONFIG
fi

if [ "$what" = frontend ]; then
  # NEXT_PUBLIC_* are fixed when the image is built. Without the repository variables the site would
  # send visitors to localhost and sign-in would be off, so look before switching.
  site="$(docker image inspect "$repo:$tag" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^NEXT_PUBLIC_SITE_URL=//p')"
  want="$(get SITE_URL)"
  [ "$site" = "${want:-https://montakun.com}" ] ||
    die "this image was built for '$site': set the NEXT_PUBLIC_* repository variables of frontend-prompts, then tag again"
fi

old="$(get "$var")"
put "$var" "$tag"
if docker compose up -d --no-deps --wait --wait-timeout 120 "$what"; then
  echo "$what $tag is running (before: ${old:-nothing})"
  docker image prune -af --filter "until=720h" >/dev/null || true
else
  docker compose logs --no-color --tail 40 "$what" >&2 || true
  put "$var" "$old"
  [ -z "$old" ] || docker compose up -d --no-deps --wait --wait-timeout 120 "$what" || true
  die "$what $tag did not become healthy; back on ${old:-nothing}"
fi
