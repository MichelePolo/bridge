# Broker — contratto

Reverse proxy personale che **detiene l'OAuth del piano Max** e lo presta al client
sotto forma di un token-capability revocabile. Modello mentale: il KeyVault di Aether
+ la capability attenuata di Yggdrasil, ridotti a un provider solo.

```
  claude  ──Bearer CAP──>  broker (VPS)  ──Bearer accessToken──>  api.anthropic.com
   (PC)                     detiene e rinnova claudeAiOauth
```

Il client non possiede mai la credenziale Anthropic: possiede **CAP**, un permesso
verso casa tua, che puoi revocare/ruotare senza toccare l'account.

## Confine di onestà (vale per tutto il progetto)

- Il broker fa una richiesta **autenticata legittima** con le tue credenziali: inoltra
  ciò che serve perché `api.anthropic.com` accetti la chiamata. Niente di più.
- **Non** costruiamo trucchi per impedire ad Anthropic di capire che c'è un proxy
  (spoofing di fingerprint, mascheramento anti-enforcement). Quello sarebbe eludere
  l'applicazione dei *loro* termini, non proteggere la *tua* rete. Fuori perimetro.
- **Rischio prodotto, accettato:** il Max è licenziato per uso interattivo. Usarne il
  token come backend può essere rate-limitato o **revocato** se rilevato. Uso singolo,
  personale, interattivo: rischio basso ma reale. Niente servizio condiviso.
- Il broker **non** rende Claude invisibile agli agent sull'host: è un processo come
  gli altri. Migliora l'igiene delle credenziali e la pulizia di rete, non l'host.

## Il contratto client ↔ broker

Il wrapper imposta due variabili e lancia `claude` invariato:

| Variabile | Valore |
|---|---|
| `ANTHROPIC_BASE_URL` | `https://<broker>` |
| `ANTHROPIC_AUTH_TOKEN` | il token-capability **CAP** (lo emetti tu) |

Con `ANTHROPIC_AUTH_TOKEN` Claude Code manda `Authorization: Bearer CAP`. Il broker:

1. **Autentica CAP** (confronto a tempo costante; più token, ognuno revocabile).
2. **Toglie** l'header del client e **mette** `Authorization: Bearer <accessToken>`.
3. **Inoltra** metodo/path/query/body a `api.anthropic.com`, **streammando** la
   risposta SSE senza bufferizzarla.
4. Su `401` dall'upstream: **rinnova** l'access token e **riprova una volta**.

Il broker inoltra qualunque path `/v1/...` genericamente (messages, count_tokens,
models): non serve una whitelist. `GET /healthz` è locale e senza auth.

## Credenziali e rinnovo (il cuore stateful)

Fonte di verità: il file che `claude` scrive sulla VPS dopo il `/login`, blocco
`claudeAiOauth` (`accessToken`, `refreshToken`, `expiresAt`, `refreshTokenExpiresAt`).

- `accessToken` è l'unico valore spedito a monte; scade (`expiresAt`, con uno scarto
  di sicurezza).
- Quando scade, `POST` all'endpoint OAuth con il `refreshToken` → nuovo access token
  (e, se ruota, nuovo refresh token). Riscrittura **atomica** del file (temp+rename,
  `0600`), preservando il resto (`mcpOAuth`).
- Rinnovo **single-flight**: una sola richiesta in volo, le altre aspettano.
- **Tollera i rinnovi esterni**: prima di rinnovare, il broker rilegge il file se è
  cambiato l'mtime (come `Registry`). Se un altro processo — es. `claude` lanciato sulla
  VPS — ha già ruotato il token, il broker lo adotta invece di usare un refresh token
  ormai invalidato. Quindi usare `claude` sulla VPS dopo il bootstrap è sicuro.

### Bring-up risolto (2026-11-13)

Valori confermati (estratti dal binario ufficiale e verificati contro l'endpoint),
ora default in `config.mjs`:

- `OAUTH_TOKEN_URL` = `https://platform.claude.com/v1/oauth/token`
- `OAUTH_CLIENT_ID` = `9d1c250a-e61b-44d9-88ed-5944d1962f5e`
- corpo della richiesta: **JSON** (`{grant_type, refresh_token, client_id}`)
- risposta: `access_token`, `refresh_token`, `expires_in` (+ extra ignorati) →
  parsing isolato in `mapRefreshResponse`.

### Header a monte

Strategia: **passthrough** degli header del client (`anthropic-version`,
`anthropic-beta`, user agent…), si sostituisce solo l'auth e si rimuove `x-api-key`.
Se i test mostrano che il percorso subscription pretende un `anthropic-beta`
specifico che il client in gateway-mode non manda, lo si aggiunge via
`HEADER_OVERRIDES` (config), senza toccare il codice.

## Bootstrap (come il token arriva sul server)

1. Sulla VPS: `claude` → `/login` (il client ufficiale fa l'OAuth; scrive il file).
2. Il broker legge quel file e **da lì in poi è lui a possederlo e rinnovarlo**
   (unica fonte di verità, per non desincronizzare il refresh token che ruota).
3. Segreti a riposo: v1 = file `0600`, utente dedicato, VPS chiusa. Hardening =
   envelope encryption come in Yggdrasil (passo successivo).

## Config (env)

| Env | Default | Nota |
|---|---|---|
| `BRIDGE_HOST` / `BRIDGE_PORT` | `127.0.0.1` / `8787` | dietro TLS (reverse proxy o il tuo terminatore) |
| `BRIDGE_CREDENTIALS_PATH` | `~/.claude/.credentials.json` | fonte di verità OAuth |
| `BRIDGE_CAP_REGISTRY` | `~/.bridge/caps.json` | registro CAP (hash→policy), gestito da `cap-admin` |
| `BRIDGE_TOKEN_SKEW_MS` | `60000` | anticipo sul rinnovo |
| `BRIDGE_OAUTH_TOKEN_URL` | — | **bring-up** |
| `BRIDGE_OAUTH_CLIENT_ID` | — | **bring-up** |
| `BRIDGE_HEADER_OVERRIDES` | — | JSON di header extra verso l'upstream |
| `BRIDGE_UPSTREAM_PROTOCOL/HOST/PORT` | `https`/`api.anthropic.com`/`443` | override per i test |

## Capability: registro e policy (decisioni 2026-11-13)

Il CAP è una **capability attenuata** alla Yggdrasil: autorità minima, revocabile.

- **A riposo solo l'hash.** Il registro mappa `sha256:<hex> → { label, scope?, expiresAt? }`.
  Il CAP in chiaro si vede una volta sola, alla creazione (`cap-admin add`). Se il
  registro trapela, i CAP non sono riutilizzabili.
- **Lookup per hash** (non confronto byte-a-byte): il broker calcola l'hash del CAP
  presentato e lo cerca nel registro — robusto ai tempi come la custodia di una API key.
- **Attenuazioni:** `label` (audit: i log dicono *quale* CAP ha fatto cosa), `expiresAt`
  (scadenza propria, per ruotare il permesso senza toccare l'OAuth Max), `scope` a
  **ruoli**: `full` = tutto, `readonly` = solo `GET /v1/models` e
  `POST /v1/messages/count_tokens` (niente `POST /v1/messages`). Default = `full`.
  Fail-closed: ruolo sconosciuto o `expiresAt` malformato ⇒ negato.
- **Niente rate limit** ⇒ policy statica, nessun contatore a runtime.

I ruoli sono una tabella sola in `src/capability.mjs` (`ROLES`): per cambiare la policy
di scope si tocca solo quella. Creazione/revoca dei CAP via `src/cap-admin.mjs`.
