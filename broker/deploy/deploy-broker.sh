#!/usr/bin/env bash
# Deploy del codice del broker sulla VPS già preparata con bootstrap.sh.
# Dal tuo PC, dopo che 'ssh bridge@host' funziona:
#
#   broker/deploy/deploy-broker.sh bridge@<IP o dominio>
#
# Sincronizza src/ + package.json in /opt/bridge-broker, riavvia il servizio
# e fa un healthcheck locale sulla VPS.
set -euo pipefail

host="${1:?uso: $0 bridge@<IP o dominio>}"
broker_dir="$(cd "$(dirname "$0")/.." && pwd)"   # .../broker

ssh_opts=(-o StrictHostKeyChecking=accept-new -o ConnectTimeout=10)

echo "==> sincronizzo il codice in $host:/opt/bridge-broker"
rsync -az -e "ssh ${ssh_opts[*]}" \
  --exclude node_modules --exclude test --exclude deploy \
  "$broker_dir/src" "$broker_dir/package.json" \
  "$host:/opt/bridge-broker/"

echo "==> riavvio il servizio"
ssh "${ssh_opts[@]}" "$host" 'sudo systemctl restart bridge-broker'

echo "==> stato + healthcheck"
ssh "${ssh_opts[@]}" "$host" '
  systemctl is-active --quiet bridge-broker || {
    echo "il servizio non è attivo. Hai già fatto il /login di claude sulla VPS?";
    echo "log:  journalctl -u bridge-broker -n 30 --no-pager"; exit 1; }
  curl -fsS http://127.0.0.1:8787/healthz && echo "  <- broker ok"
'
echo "==> deploy completato"
