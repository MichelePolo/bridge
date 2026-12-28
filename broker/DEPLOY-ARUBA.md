# Deploy del broker su Aruba Cloud (solo broker)

VPS consigliata: **Aruba Cloud VPS O1I1** (1 vCPU / 1 GB / 20 GB, IPv4+IPv6, DC Italia),
immagine **Ubuntu LTS**. Il broker è leggerissimo: fa solo da tramite, non esegue modelli.

```
  Windows ──Bearer CAP──> Caddy :443 (TLS) ──> broker 127.0.0.1:8787 ──Bearer OAuth──> api.anthropic.com
   (claude)                       VPS Aruba: custodisce e rinnova l'OAuth Max
```

## 0. Il dominio (deciderlo prima)

Per un TLS pulito serve un **nome che punta all'IP della VPS**; Caddy prende da solo il
certificato Let's Encrypt. Va bene un dominio tuo o un sottodominio gratuito (es. DuckDNS).

- **Con dominio** → semplice, niente da installare sul client. Consigliato.
- **Senza dominio** → Caddy usa la sua CA interna; il client Windows dovrà fidarsi della
  root CA (passo 6b). Funziona, ma è più scomodo.

## 1. Crea la VPS

Pannello Aruba → VPS O1I1 → immagine **Ubuntu LTS**. Annota IP pubblico e la password
root iniziale.

## 2. Bootstrap (una volta, come root)

Dal tuo PC, in questa cartella del progetto:

```bash
ssh root@IP_VPS \
  "SSH_PUBKEY='$(cat ~/.ssh/id_ed25519.pub)' BRIDGE_DOMAIN='broker.tuodominio' bash -s" \
  < broker/deploy/bootstrap.sh
```

(senza dominio: ometti `BRIDGE_DOMAIN`). Lo script crea l'utente `bridge`, installa
Node 22 + Caddy + firewall, scrive servizio ed env, e **prepara** l'hardening SSH.

## 3. Verifica l'accesso, poi blinda SSH

In un'**altra** finestra, prova la chiave:

```bash
ssh bridge@IP_VPS   # deve entrare senza password
```

Se entra, nella finestra root applica l'hardening (disattiva root e password):

```bash
systemctl restart ssh
```

> Non chiudere la sessione root finché `ssh bridge@IP` non funziona: è la tua rete di sicurezza.

## 4. Login del piano Max sulla VPS

`claude` è già installato dal bootstrap, indipendente dal codice del broker:

```bash
ssh bridge@IP_VPS
claude            # poi:  /login
```

`claude` è headless: stampa un URL, lo apri in un browser qualsiasi, autorizzi e incolli
il codice. Si crea `/home/bridge/.claude/.credentials.json` (il blocco `claudeAiOauth`).

**Bring-up del refresh** (una volta): mentre fai login/una richiesta, osserva gli endpoint:

```bash
ANTHROPIC_LOG=debug claude -p "ciao" 2>&1 | grep -iE 'oauth|token|client_id'
```

Individua l'URL del token e il client_id, poi mettili in `/etc/bridge-broker.env`
(`BRIDGE_OAUTH_TOKEN_URL`, `BRIDGE_OAUTH_CLIENT_ID`) e conferma i campi in
`src/credentials.mjs → mapRefreshResponse`. Finché restano vuoti, il broker funziona
finché l'access token è valido, poi il refresh fallisce con errore esplicito.

## 5. Deploy del codice del broker

Dal tuo PC (ora le credenziali esistono, quindi il servizio parte pulito):

```bash
broker/deploy/deploy-broker.sh bridge@IP_VPS     # o bridge@broker.tuodominio
```

## 6a. Genera un CAP

```bash
ssh bridge@IP_VPS
node /opt/bridge-broker/src/cap-admin.mjs add --label laptop-ufficio --scope full --days 90
#   → stampa UNA volta  cap_...   (copialo subito)
sudo systemctl restart bridge-broker
systemctl status bridge-broker --no-pager
```

## 6b. Solo senza dominio: copia la CA interna di Caddy

```bash
# sulla VPS:
sudo cat /var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt
```

Salva il contenuto in un file sul PC Windows (es. `caddy-root.crt`) e al passo 7 imposta
`BRIDGE_CA` su quel percorso.

## 7. Dal client Windows

```powershell
$env:BRIDGE_URL = "https://broker.tuodominio"   # o  https://IP_VPS  se senza dominio
$env:BRIDGE_CAP = "cap_...";  # $env:BRIDGE_CA = "C:\percorso\caddy-root.crt"  # solo 6b
.\broker\client\claude-via-broker.ps1
```

Se su Windows avevi già fatto login senza broker, prima `claude` → `/logout`.
Verifica dalla VPS che le richieste passino:

```bash
journalctl -u bridge-broker -f
#  [broker] CAP "laptop-ufficio" POST /v1/messages -> 200
```

## Gestione

```bash
node /opt/bridge-broker/src/cap-admin.mjs list
node /opt/bridge-broker/src/cap-admin.mjs revoke --label laptop-ufficio
broker/deploy/deploy-broker.sh bridge@IP_VPS      # per aggiornare il codice
```

## (Opzionale) Tunnel WireGuard, in coesistenza col broker

Il tunnel instrada **tutto** il traffico del PC dalla VPS: sulla rete non si vede
nemmeno `broker.example.com`. Coesiste col broker — broker su `443/tcp`, WireGuard su
`443/udp` (liberata disattivando HTTP/3 di Caddy). Usali a scelta: tunnel acceso =
massima privacy di rete; tunnel spento = broker.

Richiede **una** azione da root (installare WireGuard tocca kernel e firewall): è
l'unico passo dalla console web Aruba. Dopo, tutto da Windows.

1. **Windows** — WireGuard → *Aggiungi tunnel vuoto* (nome `bridge`) → copia la **chiave
   pubblica** mostrata in alto.
2. Metti quella chiave in **`/home/bridge/wg-client.pub`** sulla VPS (via SSH), oppure
   passala all'assistente che la mette lì.
3. **Console web Aruba**, login `root`, una volta:
   ```
   bash /home/bridge/add-wireguard.sh
   ```
   Stampa la **server public key** e il blocco `[Peer]` già pronto.
4. **Windows** — nel tunnel `bridge`, sotto la riga `PrivateKey`, incolla `Address`,
   `DNS` e il blocco `[Peer]` (vedi [`broker/client/wireguard-peer.windows.conf.example`](../client/wireguard-peer.windows.conf.example)),
   con `Endpoint = <IP_VPS>:443`. Tieni il **kill switch** (compare con `AllowedIPs = 0.0.0.0/0, ::/0`).
5. **Attiva** il tunnel. Per lanciare Claude solo a tunnel attivo usa
   `windows/claude-bridge.ps1`; a tunnel spento usi il wrapper del broker.

Aggiungere altri dispositivi in futuro = ripetere i passi 1-3 con la loro chiave (e
un IP `10.66.0.x` diverso nel peer).
