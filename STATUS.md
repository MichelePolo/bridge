# bridge — stato e runbook

Progetto: far uscire **tutto** il traffico di Claude Code (piano Max) da una VPS
personale, con un **broker** che custodisce l'OAuth e lo presta al client via
token-capability. Dettagli: [`broker/DESIGN.md`](broker/DESIGN.md).

## Stato al 2026-11-13 — FUNZIONANTE end-to-end

| Componente | Stato |
|---|---|
| VPS | Aruba VPS-H.1-1, Ubuntu 24.04, IT1 — IP `80.211.58.213` |
| Endpoint | **https://broker.womy.tech** (Caddy + Let's Encrypt, valido) |
| Broker | servizio `bridge-broker` attivo; `/healthz` → 200 |
| Login Max | fatto sulla VPS (credenziali in `/home/bridge/.claude/.credentials.json`) |
| CAP attivo | `laptop-windows` (scope full, scade 2027-02-11) |
| Prova reale | `claude -p` via broker → risposta OK |
| Refresh token | ✓ automatico (`platform.claude.com/v1/oauth/token`, client `9d1c250a…`, JSON) |

Accesso VPS: `ssh bridge@80.211.58.213` (solo chiave; root e password disattivati).

## Lunedì — configurare il PC Windows

**Guida dettagliata e completa: [`WINDOWS-LUNEDI.md`](WINDOWS-LUNEDI.md)** (installazioni,
configurazione, script, troubleshooting, tunnel). In sintesi:

1. **Installa Claude Code** (se non c'è):
   ```powershell
   npm install -g @anthropic-ai/claude-code
   ```
2. **Clona questo repo** e posizionati nella cartella.
3. **Imposta le variabili e lancia il wrapper** (il CAP `laptop-windows` lo hai salvato tu):
   ```powershell
   $env:BRIDGE_URL = "https://broker.womy.tech"
   $env:BRIDGE_CAP = "cap_...(laptop-windows)"
   .\broker\client\claude-via-broker.ps1
   ```
   Con dominio reale + Let's Encrypt **non** serve `NODE_EXTRA_CA_CERTS`.
4. Verifica dalla VPS che le richieste passino dal broker:
   ```bash
   ssh bridge@80.211.58.213 'sudo systemctl status bridge-broker'
   ```

Se il CAP fosse smarrito, rigenerane uno sulla VPS:
```bash
ssh bridge@80.211.58.213 'node /opt/bridge-broker/src/cap-admin.mjs add --label laptop-windows --scope full --days 90'
```

## Gestione broker (sulla VPS)

```bash
node /opt/bridge-broker/src/cap-admin.mjs list|add|revoke   # gestione CAP
sudo systemctl restart bridge-broker                        # riavvio
tail -f ~/.bridge/audit.log                                 # segui l'audit (no root)
```
Aggiornare il codice dal PsC Linux: `broker/deploy/deploy-broker.sh bridge@80.211.58.213`.

## Note

- **Refresh OAuth**: attivo e automatico. Endpoint `platform.claude.com/v1/oauth/token`,
  client `9d1c250a-e61b-44d9-88ed-5944d1962f5e`, corpo JSON. Costanti pubbliche del
  client Claude Code (anche default in `broker/src/config.mjs`). Il broker rinnova da
  solo alla scadenza dell'access token (~ogni 7h) e ri-persiste i token ruotati.
- **Tunnel WireGuard** — opzione aggiuntiva che coesiste col broker (broker `443/tcp`,
  WireGuard `443/udp`). Script pronto: `broker/deploy/add-wireguard.sh` (già copiato in
  `/home/bridge/` sulla VPS); attivazione = **una** esecuzione come root dalla console
  Aruba. Runbook in `broker/DEPLOY-ARUBA.md`. (I file `server/`, `scripts/` restano il
  design per una VPS dedicata-tunnel via cloud-init.)
