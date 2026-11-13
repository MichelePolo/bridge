#!/usr/bin/env bash
# Da eseguire dopo aver creato la VPS. Aspetta che cloud-init finisca, controlla
# che tunnel/DNS/NAT siano attivi e genera la parte di configurazione per Windows.
#
# Uso:  scripts/finalize.sh [IP_VPS]     (senza argomento usa SERVER_IP di bridge.env)
set -euo pipefail
source "$(dirname "$0")/lib.sh"
load_env

ip="${1:-${SERVER_IP:-}}"
[[ -n $ip ]] || die "uso: $0 <IP_VPS>  (oppure imposta SERVER_IP in bridge.env)"

# accept-new: alla prima connessione memorizza l'impronta della VPS, poi la verifica sempre.
ssh_opts=(-o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 -o BatchMode=yes)
remote() { ssh "${ssh_opts[@]}" "bridge@$ip" "$@"; }

info "attendo che la VPS $ip accetti l'utente bridge via SSH…"
for attempt in $(seq 1 30); do
  remote true 2>/dev/null && break
  ((attempt < 30)) || die "SSH non raggiungibile dopo 5 minuti: IP giusto? chiave SSH aggiunta? cloud-init incollato?"
  sleep 10
done

info "attendo la fine di cloud-init (al primo avvio aggiorna i pacchetti: qualche minuto)…"
rc=0
remote 'cloud-init status --wait' >/dev/null || rc=$?
case $rc in
  0) ;;
  2) echo "attenzione: cloud-init ha terminato con avvisi; controlla con: ssh bridge@$ip sudo cloud-init status --long" >&2 ;;
  *) die "cloud-init è fallito; log: ssh bridge@$ip sudo tail -50 /var/log/cloud-init-output.log" ;;
esac

info "verifico i servizi sul server…"
remote 'set -e
  sudo wg show wg0 >/dev/null              || { echo "wg0 non attivo"; exit 1; }
  systemctl is-active --quiet unbound      || { echo "unbound non attivo"; exit 1; }
  sudo nft list table inet nat >/dev/null  || { echo "regole NAT assenti"; exit 1; }
  test "$(sysctl -n net.ipv4.ip_forward)" = 1 || { echo "ip_forward disattivo"; exit 1; }' \
  || die "server non pronto (vedi messaggio sopra)"

server_pub="$(remote 'sudo cat /etc/wireguard/server.pub')"
is_wg_key "$server_pub" || die "chiave pubblica del server non valida: '$server_pub'"

# Un IPv6 come endpoint va tra parentesi quadre: [2001:db8::1]:443
endpoint="$ip"
[[ $ip == *:* ]] && endpoint="[$ip]"

mkdir -p "$BUILD"
out="$BUILD/windows-peer.conf"
cat >"$out" <<EOF
# WireGuard per Windows > tunnel "bridge" > Modifica.
# Lascia la riga "PrivateKey = ..." generata dall'app e incolla SOTTO di essa:

Address = 10.66.0.2/32, fd66:66::2/128
DNS = 10.66.0.1, fd66:66::1

[Peer]
PublicKey = $server_pub
AllowedIPs = 0.0.0.0/0, ::/0
Endpoint = $endpoint:$WG_PORT
PersistentKeepalive = 25
EOF

info "server pronto. Configurazione per Windows: $out"
echo
cat "$out"
