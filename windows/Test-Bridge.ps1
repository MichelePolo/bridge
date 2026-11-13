<#
.SYNOPSIS
  Diagnostica del tunnel "bridge": servizio WireGuard, DNS e percorso verso gli
  host usati da Claude Code (API e login OAuth) e da ChatGPT/Codex.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\Test-Bridge.ps1
  powershell -ExecutionPolicy Bypass -File .\Test-Bridge.ps1 -CheckEgress
#>
param(
    [string] $TunnelName = 'bridge',
    # Chiede a un servizio esterno con quale IP pubblico esci (deve essere quello della VPS).
    [switch] $CheckEgress
)

$service = Get-Service -Name "WireGuardTunnel`$$TunnelName" -ErrorAction SilentlyContinue
if ($null -eq $service) {
    Write-Host "Tunnel '$TunnelName': non presente in WireGuard" -ForegroundColor Red
    exit 1
}
if ($service.Status -ne 'Running') {
    # Ci fermiamo qui: risolvere i nomi qui sotto a tunnel spento farebbe uscire
    # le query DNS in chiaro proprio dalla rete che vogliamo evitare.
    Write-Host "Tunnel '$TunnelName': $($service.Status). Attivalo da WireGuard e rilancia." -ForegroundColor Yellow
    exit 1
}
Write-Host "Tunnel '$TunnelName': attivo" -ForegroundColor Green

$dns = (Get-DnsClientServerAddress -InterfaceAlias $TunnelName -ErrorAction SilentlyContinue).ServerAddresses
Write-Host "DNS del tunnel: $($dns -join ', ')"
Write-Host ''

$targets = @(
    'api.anthropic.com',      # chiamate al modello
    'claude.ai',              # pagina di login OAuth (browser)
    'platform.claude.com',    # scambio e rinnovo del token OAuth
    'console.anthropic.com',
    'chatgpt.com',
    'api.openai.com'
)
$outside = 0
foreach ($name in $targets) {
    $addr = Resolve-DnsName -Name $name -Type A -DnsOnly -ErrorAction SilentlyContinue |
        Where-Object { $_.Type -eq 'A' } |
        Select-Object -First 1 -ExpandProperty IPAddress
    if (-not $addr) {
        Write-Host ('{0,-24} non risolto' -f $name) -ForegroundColor Yellow
        continue
    }
    # Find-NetRoute legge solo la tabella di routing locale: non invia pacchetti.
    $via = (Find-NetRoute -RemoteIPAddress $addr | Select-Object -First 1).InterfaceAlias
    $color = 'Green'
    if ($via -ne $TunnelName) { $outside++; $color = 'Red' }
    Write-Host ('{0,-24} {1,-16} via {2}' -f $name, $addr, $via) -ForegroundColor $color
}

if ($CheckEgress) {
    Write-Host ''
    $publicIp = Invoke-RestMethod -Uri 'https://api.ipify.org' -TimeoutSec 10
    Write-Host "IP pubblico visto da Internet: $publicIp (deve essere quello della VPS)"
}

Write-Host ''
if ($outside -gt 0) {
    Write-Host "$outside host NON passano dal tunnel: controlla AllowedIPs = 0.0.0.0/0, ::/0" -ForegroundColor Red
    exit 1
}
Write-Host 'Tutto il traffico verificato passa dal tunnel.' -ForegroundColor Green
