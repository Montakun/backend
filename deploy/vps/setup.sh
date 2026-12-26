#!/usr/bin/env bash
# Prepares a fresh Debian 13 or Ubuntu 24.04 VPS. Safe to run again (it also installs a newer
# compose.yaml / deploy.sh). From this folder on the VPS:
#   sudo bash setup.sh "ssh-ed25519 AAAA... montakun-ci"
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "run it with sudo"; exit 1; }
key="${1:?usage: setup.sh \"<public key of CI>\"}"
[[ "$key" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [A-Za-z0-9@._-]+)?$ ]] || { echo "not an ed25519 public key"; exit 1; }
here="$(cd "$(dirname "$0")" && pwd)"
dir=/opt/montakun
. /etc/os-release
export DEBIAN_FRONTEND=noninteractive

echo "== packages"
apt-get update -q
apt-get install -yq ca-certificates curl ufw unattended-upgrades fail2ban python3-systemd
install -d -m 755 /etc/apt/keyrings
curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" \
  >/etc/apt/sources.list.d/docker.list
apt-get update -q
apt-get install -yq docker-ce docker-ce-cli containerd.io docker-compose-plugin
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' >/etc/apt/apt.conf.d/20auto-upgrades
printf '[sshd]\nenabled = true\nbackend = systemd\n' >/etc/fail2ban/jail.d/montakun.conf
systemctl enable --now docker fail2ban >/dev/null
systemctl restart fail2ban

echo "== swap"
if [ -z "$(swapon --show --noheadings)" ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi

echo "== firewall: only SSH comes in; the website uses an outgoing tunnel"
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow OpenSSH >/dev/null
ufw --force enable >/dev/null

echo "== files and the deploy user"
id deploy >/dev/null 2>&1 || useradd --create-home --shell /bin/bash deploy
usermod -aG docker deploy
install -d -m 700 -o deploy -g deploy "$dir" /home/deploy/.ssh
install -m 644 "$here/compose.yaml" "$dir/compose.yaml"
install -m 755 "$here/deploy.sh" /usr/local/bin/montakun-deploy
[ -e "$dir/.env" ] || install -m 600 -o deploy -g deploy /dev/null "$dir/.env"
# This key can run montakun-deploy and nothing else: no shell, no forwarding.
echo "restrict,command=\"/usr/local/bin/montakun-deploy\" $key" >/home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys
chmod 600 /home/deploy/.ssh/authorized_keys

echo "== SSH: keys only"
admin="${SUDO_USER:-root}"
if [ -s "$(getent passwd "$admin" | cut -d: -f6)/.ssh/authorized_keys" ]; then
  printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n' >/etc/ssh/sshd_config.d/00-montakun.conf
  sshd -t && systemctl reload ssh
else
  echo "!! $admin has no SSH key yet, so password sign-in stays on. Add a key, then run this again."
fi

grep -q '^TUNNEL_TOKEN=.' "$dir/.env" ||
  echo "Next: add the line TUNNEL_TOKEN=... to $dir/.env, then: cd $dir && docker compose up -d --no-deps tunnel"
echo "Done."
