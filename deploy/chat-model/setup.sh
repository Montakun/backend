#!/usr/bin/env bash
# Sets up Montakun's own Try-it chat model on an Ubuntu 22.04/24.04 ARM VM
# (Oracle Cloud Always Free, VM.Standard.A1.Flex 4 OCPU / 24 GB).
#
#   sudo CHAT_API_KEY=... bash setup.sh /path/to/montakun-chat-4b-q4_k_m.gguf /path/to/mmproj.gguf
#
# Result: llama.cpp llama-server on 127.0.0.1:8080 (systemd: montakun-chat), behind Caddy with
# automatic HTTPS at https://<public-ip-with-dashes>.sslip.io. The backend then needs
#   CHAT_URL=https://<host>/v1  CHAT_API_KEY=<same key>
set -euo pipefail

MODEL_SRC=${1:?usage: setup.sh model.gguf mmproj.gguf}
MMPROJ_SRC=${2:?usage: setup.sh model.gguf mmproj.gguf}
: "${CHAT_API_KEY:?set CHAT_API_KEY (any long random string, also set on the backend)}"
THREADS=${THREADS:-$(nproc)}
CTX=${CTX:-8192}

apt-get update -y
apt-get install -y build-essential cmake git libcurl4-openssl-dev curl debian-keyring \
  debian-archive-keyring apt-transport-https

# --- llama.cpp ---------------------------------------------------------------
id montakun >/dev/null 2>&1 || useradd --system --create-home --home-dir /opt/montakun montakun
install -d -o montakun /opt/montakun/models
if [ ! -d /opt/montakun/llama.cpp ]; then
  git clone --depth 1 https://github.com/ggml-org/llama.cpp /opt/montakun/llama.cpp
fi
cmake -S /opt/montakun/llama.cpp -B /opt/montakun/llama.cpp/build \
  -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=ON -DLLAMA_CURL=OFF
cmake --build /opt/montakun/llama.cpp/build --target llama-server -j "$(nproc)"
install -o montakun -m 0644 "$MODEL_SRC" /opt/montakun/models/model.gguf
install -o montakun -m 0644 "$MMPROJ_SRC" /opt/montakun/models/mmproj.gguf

install -m 0600 /dev/null /etc/montakun-chat.env
echo "CHAT_API_KEY=$CHAT_API_KEY" > /etc/montakun-chat.env

cat > /etc/systemd/system/montakun-chat.service <<UNIT
[Unit]
Description=Montakun Try-it chat model (llama.cpp)
After=network-online.target

[Service]
User=montakun
EnvironmentFile=/etc/montakun-chat.env
ExecStart=/opt/montakun/llama.cpp/build/bin/llama-server \\
  -m /opt/montakun/models/model.gguf --mmproj /opt/montakun/models/mmproj.gguf \\
  --alias montakun-chat-4b --jinja -c $CTX -t $THREADS --parallel 1 \\
  --host 127.0.0.1 --port 8080 --api-key \${CHAT_API_KEY} --no-webui
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT

# --- Caddy (HTTPS) -----------------------------------------------------------
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
    | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
    > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi
IP=$(curl -fsS https://api.ipify.org)
HOST="${IP//./-}.sslip.io"
cat > /etc/caddy/Caddyfile <<CADDY
$HOST {
  reverse_proxy 127.0.0.1:8080 {
    transport http {
      read_timeout 120s
    }
  }
}
CADDY

# Oracle's Ubuntu images reject everything but SSH in iptables: open 80/443.
# (The subnet's security list must allow TCP 80 and 443 too.)
for port in 80 443; do
  iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null \
    || iptables -I INPUT 6 -m state --state NEW -p tcp --dport "$port" -j ACCEPT
done
command -v netfilter-persistent >/dev/null && netfilter-persistent save || true

systemctl daemon-reload
systemctl enable --now montakun-chat
systemctl restart caddy

echo
echo "Done. Backend settings:"
echo "  CHAT_URL=https://$HOST/v1"
echo "  CHAT_API_KEY=(the key you passed)"
echo "Check: curl -s https://$HOST/health"
