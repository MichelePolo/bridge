<#
.SYNOPSIS
  Lancia `claude` su Windows facendolo parlare col TUO broker invece che con Anthropic.
  Sul PC non vive la credenziale Max: solo il CAP, un permesso verso casa tua.
.DESCRIPTION
  Imposta le variabili e avvia claude. Tutti gli argomenti passano a claude invariati.
.EXAMPLE
  $env:BRIDGE_URL="https://broker.tuodominio"; $env:BRIDGE_CAP="cap_..."
  .\claude-via-broker.ps1
.NOTES
  Se il broker usa la CA interna di Caddy (nessun dominio), imposta anche
  BRIDGE_CA col percorso del file root.crt copiato dalla VPS (vedi DEPLOY-ARUBA.md).
#>
$ErrorActionPreference = 'Stop'

if (-not $env:BRIDGE_URL) { throw 'imposta $env:BRIDGE_URL (es. https://broker.tuodominio)' }

# CAP: da variabile, oppure da file cifrato DPAPI (BRIDGE_CAP_FILE, vedi WINDOWS-LUNEDI.md §3e).
if (-not $env:BRIDGE_CAP -and $env:BRIDGE_CAP_FILE -and (Test-Path $env:BRIDGE_CAP_FILE)) {
    $sec = Import-Clixml $env:BRIDGE_CAP_FILE
    $env:BRIDGE_CAP = [System.Net.NetworkCredential]::new('', $sec).Password
}
if (-not $env:BRIDGE_CAP) { throw 'imposta $env:BRIDGE_CAP (o $env:BRIDGE_CAP_FILE)' }

# Niente credenziali Anthropic locali: prevale il broker.
$env:ANTHROPIC_API_KEY = $null
$env:ANTHROPIC_BASE_URL = $env:BRIDGE_URL
$env:ANTHROPIC_AUTH_TOKEN = $env:BRIDGE_CAP

# Il broker inoltra SOLO le chiamate API. Telemetria, error-reporting e auto-update
# uscirebbero diritti dal PC verso Anthropic: li spegniamo, così sulla rete resta
# solo il traffico verso il tuo broker.
$env:CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1"

# CA interna di Caddy (solo se non usi un dominio con certificato pubblico).
if ($env:BRIDGE_CA) { $env:NODE_EXTRA_CA_CERTS = $env:BRIDGE_CA }

& claude @args
exit $LASTEXITCODE
