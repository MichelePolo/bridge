#!/usr/bin/env bash
# Wrapper: lancia `claude` facendolo parlare col TUO broker invece che con Anthropic.
# Sul PC non vive la credenziale Max: solo BRIDGE_CAP, un permesso verso casa tua.
#
# Uso:  BRIDGE_URL=https://broker.tuo  BRIDGE_CAP=xxxx  ./claude-via-broker.sh [args di claude]
# (comodo: metti le due variabili in un file e fai `source` prima di chiamarlo)
set -euo pipefail

: "${BRIDGE_URL:?imposta BRIDGE_URL (es. https://broker.tuodominio)}"
: "${BRIDGE_CAP:?imposta BRIDGE_CAP (il token-capability emesso dal broker)}"

# Partiamo da zero: nessuna credenziale Anthropic locale deve prevalere sul broker.
unset ANTHROPIC_API_KEY

export ANTHROPIC_BASE_URL="$BRIDGE_URL"
export ANTHROPIC_AUTH_TOKEN="$BRIDGE_CAP"

# Il broker inoltra SOLO le chiamate API. Telemetria, error-reporting (sentry) e
# auto-update di Claude Code uscirebbero DIRETTAMENTE dal PC verso Anthropic: li
# spegniamo, così sulla rete resta solo il traffico verso il tuo broker.
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1

exec claude "$@"
