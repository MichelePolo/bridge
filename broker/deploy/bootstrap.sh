#!/usr/bin/env bash
# Provisioning della VPS Aruba (Ubuntu LTS) per il solo broker.
# Si esegue UNA volta, come root, al primo accesso. Dal tuo PC:
#
#   ssh root@IP_VPS "SSH_PUBKEY='$(cat ~/.ssh/id_ed25519.pub)' BRIDGE_DOMAIN='broker.tuodominio' bash -s" \
#       < broker/deploy/bootstrap.sh
#
# Variabili:
#   SSH_PUBKEY    (obbligatoria) la tua chiave SSH pubblica → entra come utente 'bridge'
#   BRIDGE_DOMAIN (consigliata)  dominio che punta a questa VPS → HTTPS automatico (Let's Encrypt)
#                                se assente, Caddy usa la sua CA interna (vedi DEPLOY-ARUBA.md)
set -euo pipefail

[[ $EUID -eq 0 ]] || { echo "esegui come root"; exit 1; }
: "${SSH_PUBKEY:?serve SSH_PUBKEY=\"ssh-ed25519 AAAA...\"}"
[[ $SSH_PUBKEY == ssh-* || $SSH_PUBKEY == ecdsa-* ]] || { echo "SSH_PUBKEY non sembra una chiave pubblica"; exit 1; }
BRIDGE_DOMAIN="${BRIDGE_DOMAIN:-}"

echo "==> utente di servizio 'bridge'"
id bridge &>/dev/null || adduser --disabled-password --gecos "" bridge
# sudo per gestire il servizio; systemd-journal per leggere i log con journalctl.
usermod -aG sudo,systemd-journal bridge
install -d -m 700 -o bridge -g bridge /home/bridge/.ssh
printf '%s\n' "$SSH_PUBKEY" >/home/bridge/.ssh/authorized_keys
chown bridge:bridge /home/bridge/.ssh/authorized_keys
chmod 600 /home/bridge/.ssh/authorized_keys
# Dir di stato del broker (registro CAP + credenziali OAuth), pre-create per systemd.
install -d -m 700 -o bridge -g bridge /home/bridge/.bridge /home/bridge/.claude
install -d -m 755 -o bridge -g bridge /opt/bridge-broker

echo "==> pacchetti base"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q curl ca-certificates gnupg nftables rsync

echo "==> Node 22 (NodeSource)"
node_major="$(node -v 2>/dev/null | sed 's/v\([0-9]*\).*/\1/' || echo 0)"
if [[ ${node_major:-0} -lt 22 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -q nodejs
fi

echo "==> Claude Code CLI (per il /login sulla VPS)"
npm install -g @anthropic-ai/claude-code

echo "==> Caddy (reverse proxy + TLS)"
if ! command -v caddy &>/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
    | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
    >/etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
  apt-get install -y -q caddy
fi

echo "==> firewall (nftables): solo 22, 80, 443"
cat >/etc/nftables.conf <<'EOF'
#!/usr/sbin/nft -f
flush ruleset
table inet filter {
  chain input {
    type filter hook input priority filter; policy drop;
    ct state established,related accept
    ct state invalid drop
    iif "lo" accept
    meta l4proto { icmp, ipv6-icmp } accept
    tcp dport 22 accept
    tcp dport { 80, 443 } accept
  }
  chain forward { type filter hook forward priority filter; policy drop; }
}
EOF
systemctl enable --now nftables
systemctl restart nftables

echo "==> Caddyfile"
if [[ -n $BRIDGE_DOMAIN ]]; then
  cat >/etc/caddy/Caddyfile <<EOF
$BRIDGE_DOMAIN {
	reverse_proxy 127.0.0.1:8787
}
EOF
else
  # Senza dominio: CA interna di Caddy. Il client dovrà fidarsi della sua root CA
  # (vedi DEPLOY-ARUBA.md). Serve l'host che userà il client, qui l'IP pubblico.
  cat >/etc/caddy/Caddyfile <<'EOF'
:443 {
	tls internal
	reverse_proxy 127.0.0.1:8787
}
EOF
fi
systemctl reload caddy 2>/dev/null || systemctl restart caddy

echo "==> configurazione del broker"
cat >/etc/bridge-broker.env <<'EOF'
BRIDGE_HOST=127.0.0.1
BRIDGE_PORT=8787
BRIDGE_CREDENTIALS_PATH=/home/bridge/.claude/.credentials.json
BRIDGE_CAP_REGISTRY=/home/bridge/.bridge/caps.json
# Refresh OAuth (costanti pubbliche del client Claude Code, confermate 2026-11-13).
# Sono anche i default in config.mjs; qui espliciti per chiarezza.
BRIDGE_OAUTH_TOKEN_URL=https://platform.claude.com/v1/oauth/token
BRIDGE_OAUTH_CLIENT_ID=9d1c250a-e61b-44d9-88ed-5944d1962f5e
EOF
chown bridge:bridge /etc/bridge-broker.env
chmod 640 /etc/bridge-broker.env

echo "==> servizio systemd"
cat >/etc/systemd/system/bridge-broker.service <<'EOF'
[Unit]
Description=bridge-broker — reverse proxy OAuth per Claude Code
After=network-online.target
Wants=network-online.target

[Service]
User=bridge
Group=bridge
EnvironmentFile=/etc/bridge-broker.env
ExecStart=/usr/bin/node /opt/bridge-broker/src/index.mjs
Restart=on-failure
RestartSec=2
# hardening
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=/home/bridge/.bridge /home/bridge/.claude
ProtectKernelTunables=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable bridge-broker   # NON lo avviamo: parte dopo /login + deploy del codice

echo "==> sudo mirato per gestire il servizio senza password"
cat >/etc/sudoers.d/bridge-broker <<'EOF'
bridge ALL=(root) NOPASSWD: /usr/bin/systemctl restart bridge-broker, /usr/bin/systemctl start bridge-broker, /usr/bin/systemctl stop bridge-broker, /usr/bin/systemctl status bridge-broker
EOF
chmod 440 /etc/sudoers.d/bridge-broker
visudo -cf /etc/sudoers.d/bridge-broker

echo "==> hardening SSH (no root, no password)"
cat >/etc/ssh/sshd_config.d/10-bridge.conf <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
EOF
# NON riavvio sshd qui: prima verifica in un'ALTRA finestra che 'ssh bridge@IP' funzioni,
# poi applica con:  sudo systemctl restart ssh
echo
echo "FATTO. Prossimi passi (vedi DEPLOY-ARUBA.md):"
echo "  1) in un'ALTRA finestra, prova:  ssh bridge@<IP>"
echo "     se entra, QUI applica l'hardening:  systemctl restart ssh"
echo "  2) dal PC:  broker/deploy/deploy-broker.sh bridge@<IP o dominio>"
echo "  3) sulla VPS, come bridge:  claude   e poi  /login"
echo "  4) genera un CAP e avvia il servizio (istruzioni nel doc)"
