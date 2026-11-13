<#
.SYNOPSIS
  Avvia Claude Code solo se il tunnel WireGuard "bridge" è attivo.
.DESCRIPTION
  A tunnel acceso tutto passa dalla VPS, e il kill switch di WireGuard blocca il
  resto. A tunnel spento, invece, Windows esce normalmente dalla rete locale:
  questo wrapper evita di avviare claude per sbaglio in quella situazione.
  Tutti gli argomenti vengono passati a claude così come sono.
.EXAMPLE
  .\claude-bridge.ps1
  .\claude-bridge.ps1 -c
  .\claude-bridge.ps1 -p "riassumi README.md"
#>
# Niente blocco param(): con un param() PowerShell interpreterebbe opzioni come
# -c o -p come parametri suoi. Così finiscono tutte, intatte, in $args.

$ErrorActionPreference = 'Stop'
$TunnelName = 'bridge'

function Test-TunnelActive {
    param([Parameter(Mandatory)] [string] $Name)
    # Restituisce $true solo se il traffico di claude uscirà sicuramente dal tunnel.
    try {
        if ((Get-Service -Name "WireGuardTunnel`$$Name" -ErrorAction Stop).Status -ne 'Running') { return $false }
        if ((Get-NetAdapter -Name $Name -ErrorAction Stop).Status -ne 'Up') { return $false }
        $routes = @(Find-NetRoute -RemoteIPAddress '160.79.104.10' -ErrorAction Stop)
        return ($routes.Count -gt 0 -and @($routes | Where-Object { $_.InterfaceAlias -ne $Name }).Count -eq 0)
    } catch {
        return $false
    }
}

if (-not (Test-TunnelActive -Name $TunnelName)) {
    Write-Host "Tunnel '$TunnelName' non attivo: accendilo da WireGuard e rilancia." -ForegroundColor Red
    exit 1
}

& claude @args
exit $LASTEXITCODE
