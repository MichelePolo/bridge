# bridge-broker

Reverse proxy personale che **custodisce l'OAuth del piano Max** e lo presta al client
come token-capability revocabile. Il PC esegue `claude` invariato, puntato al broker;
la credenziale Anthropic vive solo sulla VPS.

> **Cosa passa dal broker.** Solo le chiamate API (`/v1/...`). Telemetria,
> error-reporting (sentry) e auto-update di Claude Code uscirebbero *direttamente* dal
> PC: il wrapper client imposta `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` per
> spegnerli, così sulla rete resta solo il broker. Non è il tunnel WireGuard, che
> invece instrada *tutto* a livello di rete.

Contratto completo e confine di onestà: **[DESIGN.md](DESIGN.md)**.

## Com'è fatto

| File | Ruolo |
|---|---|
| `src/config.mjs` | Config da ambiente |
| `src/credentials.mjs` | Custodia + rinnovo di `claudeAiOauth` (single-flight, riscrittura atomica) |
| `src/registry.mjs` | Registro CAP (hash→policy) con reload su cambio file; `hashCap()` |
| `src/capability.mjs` | Policy CAP: lookup per hash, scadenza, ruoli di scope (tabella `ROLES`) |
| `src/cap-admin.mjs` | Crea / elenca / revoca CAP (salva solo l'hash, mostra il CAP una volta) |
| `src/server.mjs` | Forwarder: scambio auth, streaming SSE, 401→refresh→retry, log di audit |
| `src/index.mjs` | Entrypoint |
| `test/smoke.mjs` | Smoke test senza rete esterna |
| `client/claude-via-broker.sh` | Wrapper lato client (imposta le due env e lancia `claude`) |

## Provare in locale

```bash
node --test        # 4/4: auth, no-leak del CAP, refresh, 401-retry, streaming
```

## Emettere un CAP

```bash
node src/cap-admin.mjs add --label laptop-ufficio --scope full --days 90
#  → stampa UNA volta  cap_...   (nel registro va solo l'hash)
node src/cap-admin.mjs list
node src/cap-admin.mjs revoke --label laptop-ufficio
```

## Avviare (sulla VPS, dopo il /login di claude)

```bash
export BRIDGE_OAUTH_TOKEN_URL=...   # da bring-up (DESIGN)
export BRIDGE_OAUTH_CLIENT_ID=...   # da bring-up (DESIGN)
node src/index.mjs
```

Mettilo dietro TLS (il tuo terminatore/reverse proxy) e tieni il bind su `127.0.0.1`.

## Dal client

```bash
BRIDGE_URL=https://broker.tuodominio BRIDGE_CAP=<il CAP> ./client/claude-via-broker.sh
```

Su Windows il wrapper è lo stesso in tre righe PowerShell: `$env:ANTHROPIC_BASE_URL`,
`$env:ANTHROPIC_AUTH_TOKEN`, poi `claude @args`. Lo aggiungiamo quando il broker gira.

## Stato

- ✅ Forwarder, streaming, refresh, writeback atomico, no-leak del CAP (test verdi).
- ✅ Policy CAP: registro per-hash, scadenza, ruoli di scope, audit; `cap-admin`.
- ⏳ **Bring-up**: `BRIDGE_OAUTH_TOKEN_URL` + `BRIDGE_OAUTH_CLIENT_ID` dal flusso reale,
  e conferma dei campi in `mapRefreshResponse` (`src/credentials.mjs`).
