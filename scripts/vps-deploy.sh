#!/usr/bin/env bash
# Talk to deploy/vps/deploy.sh on the VPS. The CI key can run nothing else there.
#   scripts/vps-deploy.sh env                settings from Fly.io -> VPS (restarts what is running)
#   scripts/vps-deploy.sh backend v0.1.20    run a published release
# Needs VPS_HOST, VPS_SSH_KEY, VPS_KNOWN_HOSTS; a release needs GHCR_TOKEN; env needs FLY_API_TOKEN,
# FLY_APP and flyctl.
set -euo pipefail

: "${VPS_HOST:?missing}" "${VPS_SSH_KEY:?missing}" "${VPS_KNOWN_HOSTS:?missing}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
(umask 077 && printf '%s\n' "$VPS_SSH_KEY" >"$tmp/key" && printf '%s\n' "$VPS_KNOWN_HOSTS" >"$tmp/known_hosts")
vps() {
  ssh -i "$tmp/key" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=30 \
    -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$tmp/known_hosts" "deploy@$VPS_HOST" "$*"
}

if [ "${1:-}" = env ]; then
  : "${FLY_API_TOKEN:?missing}" "${FLY_APP:?missing}"
  # shellcheck source=scripts/fly-settings.sh
  . "$(dirname "$0")/fly-settings.sh"
  jq -r '.[] | "\(.key)=\(.value)"' <<<"$settings" | vps env
else
  : "${2:?usage: vps-deploy.sh env | backend <release tag>}" "${GHCR_TOKEN:?missing}"
  printf '%s' "$GHCR_TOKEN" | vps "$1" "$2"
fi
