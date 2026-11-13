# shellcheck shell=bash
# Funzioni comuni agli script di bridge. Da usare con:  source "$(dirname "$0")/lib.sh"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD="$ROOT/build"

die() { echo "errore: $*" >&2; exit 1; }
info() { echo "==> $*"; }

load_env() {
  local env_file="$ROOT/bridge.env"
  [[ -f $env_file ]] || die "manca bridge.env — esegui: cp bridge.env.example bridge.env"
  # shellcheck source=/dev/null
  source "$env_file"
  : "${WG_PORT:=443}"
  [[ $WG_PORT =~ ^[0-9]+$ ]] && ((WG_PORT >= 1 && WG_PORT <= 65535)) \
    || die "WG_PORT non valida: $WG_PORT"
}

# Una chiave WireGuard sono 32 byte in base64: 43 caratteri + "=".
# L'ultimo carattere prima di "=" ha solo 4 bit significativi, da qui la classe ridotta.
is_wg_key() {
  [[ $1 =~ ^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$ ]]
}
