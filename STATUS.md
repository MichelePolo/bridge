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
| Refresh token | ⏳ in configurazione (vedi "Da completare") |

Accesso VPS: `ssh bridge@80.211.58.213` (solo chiave; root e password disattivati).

## Lunedì — configurare il PC Windows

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
```
Aggiornare il codice dal PsC Linux: `broker/deploy/deploy-broker.sh bridge@80.211.58.213`.

## Da completare

- **Refresh OAuth durevole**: endpoint `https://platform.claude.com/v1/oauth/token`
  (JSON). `client_id` da confermare tra `9d1c250a-…` e `59637612-…`. Finché non è
  attivo, alla scadenza dell'access token serve rifare `claude` → `/login` sulla VPS.
- **Tunnel WireGuard** (`server/`, `scripts/`, `windows/`): strada alternativa,
  non necessaria con il broker.
