# bridge

> ⚠️ **Uso personale / educativo.** Instrada il *proprio* abbonamento Claude attraverso
> un endpoint personale. Riusare il token OAuth di un abbonamento (Max/Pro) come backend
> può violare i Termini di Servizio del provider (licenziato per uso interattivo): il
> provider può limitare o revocare l'accesso. Usalo solo col tuo account e a tuo rischio.
> Gli esempi usano segnaposto (`<IP_VPS>`, `broker.example.com`): sostituiscili coi tuoi.

> **Due approcci, non confonderli.** Questo README descrive il **tunnel WireGuard**
> (instrada *tutto* il traffico a livello di rete). Il progetto usa in produzione il
> **broker** (cartella [`broker/`](broker/)): più leggero, ma inoltra **solo le chiamate
> API** — con il wrapper che spegne la telemetria diretta (vedi `broker/README.md`).
> Stato e guida: [`STATUS.md`](STATUS.md), [`WINDOWS-LUNEDI.md`](WINDOWS-LUNEDI.md).

Tunnel WireGuard da un PC Windows a una VPS personale. Mentre il tunnel è acceso,
**tutto** il traffico di Claude Code passa dalla VPS: chiamate al modello, login
OAuth del piano Max (anche la parte nel browser), rinnovo del token e telemetria.
In futuro ci passerà anche ChatGPT/Codex, senza modifiche.

```
PC Windows ──(UDP cifrato, porta 443)──> VPS ──(TLS)──> api.anthropic.com, claude.ai, …
                                         └─ DNS risolto dalla VPS (unbound)
```

## Cosa vede chi

| Chi | Cosa vede |
|---|---|
| Rete locale, ISP, proxy o firewall di rete | Solo UDP cifrato verso l'IP della VPS. Nessun nome host, nessuna query DNS |
| Il PC stesso (antivirus/EDR, agent aziendali) | Tutto: il tunnel protegge la rete, non il computer |
| Provider della VPS | Connessioni TLS in uscita verso Anthropic/OpenAI (destinazioni, non contenuti) |
| Anthropic | Il tuo account, che si collega dall'IP della VPS |

Se il PC o la rete sono aziendali, verifica che la policy aziendale consenta una VPN personale.

## 1. Scegliere la VPS

Requisiti:

- supporto **cloud-init** ("Cloud config" o "User data" al momento della creazione);
- immagine **Ubuntu 24.04 o 26.04 LTS**;
- IPv4 pubblico;
- UDP in ingresso consentito.

Basta il taglio più piccolo (1-2 vCPU, 1-2 GB di RAM): WireGuard consuma pochissimo.

- **Datacenter in UE**, possibilmente vicino all'Italia: meno latenza, e il login
  avviene da un paese supportato da Anthropic.
- **Hetzner Cloud** (Germania/Finlandia) è la scelta più semplice e costa pochi euro
  al mese. Nel 2026 ha rivisto prezzi e disponibilità dei piani: controlla il listino
  aggiornato prima di scegliere.
- Alternative con cloud-init: DigitalOcean, Scaleway, Vultr, OVHcloud Public Cloud.

## 2. Windows: creare il tunnel (la chiave privata resta lì)

1. Installa WireGuard da <https://www.wireguard.com/install/>.
2. **Add Tunnel ▸ Add empty tunnel…** (in italiano: *Aggiungi tunnel vuoto*), con nome `bridge`.
3. Copia la **chiave pubblica** mostrata in alto. Non salvare ancora il tunnel
   o salvalo vuoto: lo completi al punto 5.

## 3. Linux: generare il cloud-init

```bash
cp bridge.env.example bridge.env      # incolla la chiave pubblica in CLIENT_PUBLIC_KEY
scripts/render-cloud-init.sh          # -> build/cloud-init.yaml
```

## 4. Creare la VPS

- Immagine Ubuntu LTS. Aggiungi la tua chiave SSH (`~/.ssh/id_ed25519.pub`).
- Incolla il contenuto di `build/cloud-init.yaml` nel campo *Cloud config / User data*.
- Se attivi il firewall del provider, apri `22/tcp` e la porta del tunnel (`443/udp`).

Poi, con l'IP della VPS:

```bash
scripts/finalize.sh <IP_VPS>          # aspetta cloud-init, verifica, -> build/windows-peer.conf
```

## 5. Windows: completare e attivare il tunnel

1. WireGuard ▸ `bridge` ▸ **Edit** (*Modifica*). Lascia la riga `PrivateKey = …` e incolla
   **sotto** il contenuto di `build/windows-peer.conf`.
2. Lascia spuntato **«Block untunneled traffic (kill-switch)»**.
   Compare da solo con `AllowedIPs = 0.0.0.0/0, ::/0`.
3. **Attiva**, poi verifica:

```powershell
powershell -ExecutionPolicy Bypass -File .\windows\Test-Bridge.ps1 -CheckEgress
```

## 6. Login di Claude Code nel tunnel

A tunnel attivo: `claude`, poi `/login`. La pagina di autorizzazione nel browser e
lo scambio del token passano anch'essi dalla VPS. Se su Windows avevi già fatto il
login senza tunnel, fai `/logout` e poi `/login` per ripartire da zero.

La prima volta Cloudflare potrebbe mostrare una verifica nel browser, perché
l'accesso arriva dall'IP di un datacenter. È normale.

## Uso quotidiano

```powershell
.\windows\claude-bridge.ps1          # come "claude", ma solo se il tunnel è acceso
```

Se PowerShell blocca gli script: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

## File

| File | Contenuto |
|---|---|
| `server/cloud-init.tpl.yaml` | Configurazione della VPS: utente `bridge` (solo chiave SSH), nftables (firewall + NAT v4/v6), WireGuard, unbound, aggiornamenti automatici |
| `scripts/render-cloud-init.sh` | Template → `build/cloud-init.yaml` (solo chiavi pubbliche) |
| `scripts/finalize.sh` | Verifica la VPS appena creata e genera la configurazione per Windows |
| `windows/Test-Bridge.ps1` | Diagnostica: servizio, DNS, percorso verso gli host Anthropic/OpenAI |
| `windows/claude-bridge.ps1` | Avvia `claude` solo a tunnel attivo |
