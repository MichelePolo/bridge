#!/usr/bin/env bash
# Aggiunge un server WireGuard alla VPS del broker, in COESISTENZA con Caddy/broker.
# Il broker resta su 443/tcp; WireGuard va su 443/udp (liberata disattivando HTTP/3).
#
# Si esegue UNA volta, COME ROOT, dalla console web Aruba:
#     bash /home/bridge/add-wireguard.sh
#
# Prerequisito: la chiave PUBBLICA del client (WireGuard su Windows) in
# /home/bridge/wg-client.pub — la mette l'assistente via SSH dopo che gliela passi.
#
# Rete del tunnel:  10.66.0.0/24 e fd66:66::/64 — server .1, client .2.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "esegui come root (dalla console web Aruba)"; exit 1; }

WG_PORT="${WG_PORT:-443}"            # UDP
CLIENT_PUB_FILE=/home/bridge/wg-client.pub
[[ -s $CLIENT_PUB_FILE ]] || { echo "manca $CLIENT_PUB_FILE (chiave pubblica del client)"; exit 1; }
CLIENT_PUBKEY=$(tr -d ' \t\n\r' < "$CLIENT_PUB_FILE")

echo "==> WireGuard"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q wireguard

install -d -m 700 /etc/wireguard
umask 077
[[ -s /etc/wireguard/server.key ]] || wg genkey > /etc/wireguard/server.key
wg pubkey < /etc/wireguard/server.key > /etc/wireguard/server.pub

cat > /etc/wireguard/wg0.conf <<EOF
[Interface]
Address = 10.66.0.1/24, fd66:66::1/64
ListenPort = $WG_PORT
PostUp = wg set %i private-key /etc/wireguard/server.key

[Peer]
# client (es. PC Windows)
PublicKey = $CLIENT_PUBKEY
AllowedIPs = 10.66.0.2/32, fd66:66::2/128
EOF
chmod 600 /etc/wireguard/wg0.conf

echo "==> forwarding"
cat > /etc/sysctl.d/90-bridge-wg.conf <<EOF
net.ipv4.ip_forward = 1
net.ipv6.conf.all.forwarding = 1
EOF
sysctl --system >/dev/null

echo "==> firewall: input 22/80/443 tcp + ${WG_PORT} udp; forward wg<->internet; NAT"
cat > /etc/nftables.conf <<EOF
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
    udp dport $WG_PORT accept
  }
  chain forward {
    type filter hook forward priority filter; policy drop;
    tcp flags syn tcp option maxseg size set rt mtu
    ct state established,related accept
    iifname "wg0" oifname != "wg0" accept
  }
}
table inet nat {
  chain postrouting {
    type nat hook postrouting priority srcnat; policy accept;
    ip saddr 10.66.0.0/24 oifname != "wg0" masquerade
    ip6 saddr fd66:66::/64 oifname != "wg0" masquerade
  }
}
EOF
systemctl enable --now nftables
systemctl restart nftables

echo "==> libero ${WG_PORT}/udp: disattivo HTTP/3 in Caddy (restano h1/h2 su TCP)"
if ! grep -q 'protocols h1 h2' /etc/caddy/Caddyfile; then
  tmp=$(mktemp)
  printf '{\n\tservers {\n\t\tprotocols h1 h2\n\t}\n}\n\n' > "$tmp"
  cat /etc/caddy/Caddyfile >> "$tmp"
  caddy validate --adapter caddyfile --config "$tmp" >/dev/null 2>&1 \
    || { echo "Caddyfile non valido dopo l'edit, abort"; rm -f "$tmp"; exit 1; }
  mv "$tmp" /etc/caddy/Caddyfile
fi
systemctl restart caddy

echo "==> avvio il tunnel"
systemctl enable --now wg-quick@wg0
systemctl restart wg-quick@wg0

SRV_PUB=$(cat /etc/wireguard/server.pub)
echo
echo "=== WireGuard attivo (coesiste col broker) ==="
echo "Server public key : $SRV_PUB"
echo "Porta (UDP)       : $WG_PORT"
wg show wg0
echo
echo "Nel tunnel WireGuard di Windows, SOTTO la riga PrivateKey, incolla:"
echo "  Address = 10.66.0.2/32, fd66:66::2/128"
echo "  DNS = 1.1.1.1"
echo
echo "  [Peer]"
echo "  PublicKey = $SRV_PUB"
echo "  AllowedIPs = 0.0.0.0/0, ::/0"
echo "  Endpoint = <IP_PUBBLICO_VPS>:$WG_PORT"
echo "  PersistentKeepalive = 25"
