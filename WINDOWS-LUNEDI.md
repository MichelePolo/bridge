# Lunedì su Windows — guida passo per passo

Obiettivo: far girare **Claude Code sul PC Windows facendolo passare dal tuo broker**
(`https://broker.womy.tech`). Sul PC non vive la credenziale del piano Max: solo il
**CAP** `laptop-windows`, un permesso verso casa tua, revocabile.

> Il **tunnel non serve** per questo. Il broker è la soluzione completa. Una sezione
> opzionale sul tunnel WireGuard è in fondo, con lo stato reale (richiede setup extra
> sulla VPS, oggi non presente).

## Cosa ti serve prima di iniziare

- Il **CAP** `laptop-windows` (il `cap_…` che hai salvato). Se non lo trovi → vedi
  "Rigenerare il CAP" in fondo.
- Accesso SSH alla VPS: `ssh bridge@80.211.58.213` con la tua chiave (`id_ed25519`).
- Questo repo: `https://github.com/MichelePolo/bridge` (privato).

---

## 1. Installazioni

Apri **PowerShell** (come utente normale va bene).

### 1a. Git (se manca)
```powershell
winget install --id Git.Git -e
```

### 1b. Node.js 22 LTS (serve a Claude Code)
```powershell
winget install --id OpenJS.NodeJS.LTS -e
```
Chiudi e riapri PowerShell, poi verifica:
```powershell
node -v    # atteso v22.x
npm -v
```

### 1c. Claude Code
```powershell
npm install -g @anthropic-ai/claude-code
claude --version
```
> Le versioni recenti di Claude Code girano su Windows **nativo** (niente WSL). Se
> incontri problemi strani, in alternativa si può usare WSL, ma parti da nativo.

---

## 2. Clona il repo

```powershell
cd ~\Documents
git clone git@github.com:MichelePolo/bridge.git
cd bridge
```
(se non hai la chiave SSH su GitHub: `git clone https://github.com/MichelePolo/bridge.git`)

---

## 3. Configura ed esegui (il percorso broker)

### 3a. Imposta le variabili (sessione corrente)
```powershell
$env:BRIDGE_URL = "https://broker.womy.tech"
$env:BRIDGE_CAP = "cap_...(incolla qui il tuo laptop-windows)"
```

### 3b. Permetti l'esecuzione dello script (una volta)
```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

### 3c. Lancia Claude Code via broker
```powershell
.\broker\client\claude-via-broker.ps1
```
Il wrapper imposta `ANTHROPIC_BASE_URL` e `ANTHROPIC_AUTH_TOKEN` e avvia `claude`.
Con il dominio reale + Let's Encrypt **non** serve `NODE_EXTRA_CA_CERTS`.

### 3d. Prova
Dentro Claude Code, fai una domanda qualsiasi. Dovrebbe rispondere normalmente.
> Se avevi già fatto un login locale senza broker: `/logout`, poi riprova.

### 3e. (Comodo) Non reimpostare il CAP ogni volta

**Consigliato — CAP cifrato con DPAPI** (legato al tuo utente Windows, non in chiaro).
Una volta sola, salvi il CAP in un file cifrato:
```powershell
Read-Host "CAP" -AsSecureString | Export-Clixml $HOME\.bridge-cap.xml
setx BRIDGE_URL "https://broker.womy.tech"
setx BRIDGE_CAP_FILE "$HOME\.bridge-cap.xml"
```
Il wrapper legge il CAP dal file cifrato (`BRIDGE_CAP_FILE`) se `BRIDGE_CAP` non è
impostato. Da lì in poi, in una nuova finestra:
```powershell
cd ~\Documents\bridge
.\broker\client\claude-via-broker.ps1
```

**Alternativa rapida ma meno sicura — `setx` in chiaro.** Comoda, ma salva il CAP in
chiaro nel registro utente. Accettabile perché il CAP è revocabile, ma preferisci la
via DPAPI sopra.
```powershell
setx BRIDGE_URL "https://broker.womy.tech"
setx BRIDGE_CAP "cap_...(il tuo)"
```

---

## 4. Verifica che passi davvero dal broker

Da un'altra finestra (o da Linux), **segui** l'audit del broker mentre usi Claude:
```bash
ssh bridge@80.211.58.213 'tail -f ~/.bridge/audit.log'
```
Dovresti vedere scorrere righe tipo:
```
2026-11-20T20:44:58.171Z [broker] CAP "laptop-windows" POST /v1/messages -> 200
```
Significa: la richiesta è arrivata al broker, che ha scambiato il CAP con l'OAuth e
inoltrato ad Anthropic.

> Il broker scrive l'audit sia su journald sia su `~/.bridge/audit.log`, leggibile da
> `bridge` **senza privilegi** (per questo `tail -f` basta, niente console Aruba). Il
> file cresce di una riga per richiesta: per svuotarlo, `: > ~/.bridge/audit.log`.
> Alternative: `journalctl -u bridge-broker -f` (se `bridge` è in `systemd-journal`),
> o `sudo systemctl status bridge-broker` per un colpo d'occhio.

> **Cosa passa dal broker (e cosa no).** Con `ANTHROPIC_BASE_URL` il broker inoltra
> **solo le chiamate API** (`/v1/...`). Telemetria, error-reporting (sentry) e
> auto-update di Claude Code uscirebbero *diritti* dal PC verso Anthropic — per questo
> il wrapper imposta `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, così sulla rete
> resta davvero solo il traffico verso `broker.womy.tech`. (Il tunnel WireGuard, se un
> giorno lo userai, instrada *tutto* a livello di rete e rende la cosa automatica.)

---

## 5. Troubleshooting

| Sintomo | Causa / fix |
|---|---|
| `claude-via-broker.ps1` non parte | `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`, o lancia `powershell -ExecutionPolicy Bypass -File .\broker\client\claude-via-broker.ps1` |
| "imposta BRIDGE_URL/BRIDGE_CAP" | le variabili non sono nella sessione: rifai 3a (o usa `setx` + nuova finestra) |
| 401/403 dal broker | CAP errato o revocato → rigeneralo (sotto) |
| 502 dal broker | il servizio broker è giù → `ssh bridge@… 'sudo systemctl restart bridge-broker'` |
| errore certificato TLS | il dominio deve essere `https://broker.womy.tech` (non l'IP) |
| `node`/`claude` non trovati | chiudi e riapri PowerShell dopo l'installazione |

---

## Rigenerare il CAP (se smarrito)

Sulla VPS:
```bash
ssh bridge@80.211.58.213
node /opt/bridge-broker/src/cap-admin.mjs revoke --label laptop-windows   # revoca il vecchio
node /opt/bridge-broker/src/cap-admin.mjs add --label laptop-windows --scope full --days 90
#   → stampa UNA volta il nuovo cap_…  → usalo al punto 3a
```

---

## (Opzionale) Tunnel WireGuard — stato reale

Il tunnel WireGuard è un approccio **alternativo**: invece di far passare solo le
chiamate di Claude dal broker, instrada **tutto** il traffico del PC (a livello di
rete) attraverso la VPS. Con il broker già funzionante **non ti serve**.

Se un giorno lo vuoi, sappi che:
- La VPS attuale è configurata **solo per il broker**: non ha il server WireGuard.
  Andrebbe aggiunto (c'è già il materiale in `server/` e `scripts/`, pensato per una
  VPS dedicata al tunnel).
- Lato Windows: client WireGuard ufficiale + il wrapper `windows/claude-bridge.ps1`
  (quello di cui stavi completando il controllo `Test-TunnelActive`).
- Dettagli nel `README.md` principale.

Decisione consigliata: per lunedì, **solo broker**. Il tunnel lo valutiamo dopo, se
e quando vuoi instradare anche altro traffico oltre a Claude.
