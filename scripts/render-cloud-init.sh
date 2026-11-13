#!/usr/bin/env bash
# Genera build/cloud-init.yaml dal template, inserendo solo chiavi PUBBLICHE.
# Il risultato va incollato nel campo "Cloud config" / "User data" del provider.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
load_env

is_wg_key "${CLIENT_PUBLIC_KEY:-}" \
  || die "CLIENT_PUBLIC_KEY mancante o non valida in bridge.env (copiala da WireGuard per Windows)"

key_file="${SSH_PUBLIC_KEY_FILE:-$HOME/.ssh/id_ed25519.pub}"
[[ -r $key_file ]] || die "chiave SSH pubblica non leggibile: $key_file"
# Teniamo solo "tipo base64": il commento (es. utente@host) non serve e non deve finire dal provider.
read -r ssh_type ssh_data _ <"$key_file"
[[ $ssh_type =~ ^(ssh-ed25519|ecdsa-sha2-nistp(256|384|521)|ssh-rsa)$ && $ssh_data =~ ^[A-Za-z0-9+/=]+$ ]] \
  || die "$key_file non sembra una chiave SSH pubblica"

# Da bash 5.2 "&" nel testo sostitutivo di ${var//pat/rep} vale "il testo trovato": lo disattiviamo.
shopt -u patsub_replacement 2>/dev/null || true

tpl="$(<"$ROOT/server/cloud-init.tpl.yaml")"
tpl="${tpl//__SSH_PUBLIC_KEY__/$ssh_type $ssh_data}"
tpl="${tpl//__CLIENT_PUBLIC_KEY__/$CLIENT_PUBLIC_KEY}"
tpl="${tpl//__WG_PORT__/$WG_PORT}"
[[ $tpl != *__*__* ]] || die "segnaposto non sostituiti nel template: $(grep -o '__[A-Z_]*__' <<<"$tpl" | sort -u | tr '\n' ' ')"

mkdir -p "$BUILD"
out="$BUILD/cloud-init.yaml"
printf '%s\n' "$tpl" >"$out"

# Validazione locale se cloud-init è installato (sul desktop stampa avvisi di
# permessi irrilevanti: li mostriamo solo in caso di errore vero).
if command -v cloud-init >/dev/null; then
  schema_out="$(cloud-init schema -c "$out" 2>&1)" \
    || { echo "$schema_out" >&2; die "lo schema cloud-init non è valido: $out"; }
fi

info "creato $out"
info "porta tunnel: ${WG_PORT}/udp — se usi il firewall del provider apri anche 22/tcp e ${WG_PORT}/udp"
