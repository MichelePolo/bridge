// Custodia e rinnovo del blocco claudeAiOauth.
// Access token = credenziale derivata, a vita breve, l'unica spedita a monte.
// Refresh token = segreto durevole; quando l'access scade, lo si usa per rinnovare.
import { readFile, writeFile, rename, chmod, stat } from 'node:fs/promises';
import path from 'node:path';

const FALLBACK_EXPIRES_IN = 3600; // riserva prudente se l'endpoint non manda expires_in

export class Credentials {
  #path; #skewMs; #tokenUrl; #clientId;
  #doc = null;        // il JSON completo del file (preserviamo mcpOAuth ecc.)
  #mtimeMs = -1;      // per rilevare rinnovi esterni (es. `claude` lanciato sulla VPS)
  #refreshing = null; // latch single-flight

  constructor({ credentialsPath, tokenSkewMs, oauthTokenUrl, oauthClientId }) {
    this.#path = credentialsPath;
    this.#skewMs = tokenSkewMs;
    this.#tokenUrl = oauthTokenUrl;
    this.#clientId = oauthClientId;
  }

  async load() {
    await this.#readFromDisk();
    if (!this.#doc.claudeAiOauth?.accessToken) {
      throw new Error(`manca claudeAiOauth in ${this.#path}: fai prima /login su questa macchina`);
    }
    return this;
  }

  get #oauth() { return this.#doc.claudeAiOauth; }

  #fresh() {
    return Date.now() < this.#oauth.expiresAt - this.#skewMs;
  }

  async #readFromDisk() {
    const st = await stat(this.#path);
    this.#doc = JSON.parse(await readFile(this.#path, 'utf8'));
    this.#mtimeMs = st.mtimeMs;
  }

  // Rilegge il file solo se è cambiato sotto di noi (un altro processo ha rinnovato).
  async #reloadIfChanged() {
    const st = await stat(this.#path);
    if (st.mtimeMs !== this.#mtimeMs) await this.#readFromDisk();
  }

  // L'access token pronto all'uso: rinnova (o ricarica) se sta per scadere.
  async accessToken() {
    if (!this.#fresh()) await this.forceRefresh();
    return this.#oauth.accessToken;
  }

  // Single-flight: più richieste concorrenti condividono un solo rinnovo.
  forceRefresh() {
    if (!this.#refreshing) {
      this.#refreshing = this.#refreshFlow().finally(() => { this.#refreshing = null; });
    }
    return this.#refreshing;
  }

  async #refreshFlow() {
    // Prima di rinnovare, controlliamo se qualcun altro (es. `claude` sulla VPS) ha
    // già ruotato il token: rileggiamo il file. Se il refresh token è cambiato, quello
    // in memoria è ormai invalidato — usiamo il nuovo ed evitiamo di sovrascrivere il
    // file con dati vecchi. Altrimenti facciamo noi il refresh di rete.
    const before = this.#oauth.refreshToken;
    await this.#reloadIfChanged();
    if (this.#oauth.refreshToken !== before) return; // rinnovato da fuori: lo adottiamo
    await this.#doRefresh();
  }

  async #doRefresh() {
    if (!this.#tokenUrl || !this.#clientId) {
      throw new Error('refresh impossibile: manca OAUTH_TOKEN_URL o OAUTH_CLIENT_ID');
    }
    // platform.claude.com/v1/oauth/token vuole JSON (confermato 2026-11-13).
    const res = await fetch(this.#tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token: this.#oauth.refreshToken,
        client_id: this.#clientId,
      }),
    });
    if (!res.ok) {
      throw new Error(`refresh fallito: HTTP ${res.status} ${await res.text().catch(() => '')}`.trim());
    }
    this.#applyRefresh(mapRefreshResponse(await res.json()));
    await this.#persist();
  }

  #applyRefresh({ accessToken, refreshToken, expiresAt }) {
    this.#oauth.accessToken = accessToken;
    if (refreshToken) this.#oauth.refreshToken = refreshToken; // il refresh può ruotare
    this.#oauth.expiresAt = expiresAt;
  }

  // Riscrittura atomica, 0600, preservando il resto del documento.
  async #persist() {
    const tmp = path.join(path.dirname(this.#path), `.cred.${process.pid}.${Date.now()}.tmp`);
    await writeFile(tmp, JSON.stringify(this.#doc, null, 2), { mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, this.#path);
    this.#mtimeMs = (await stat(this.#path)).mtimeMs; // evita di auto-ricaricare il nostro stesso write
  }
}

// UNICO punto che conosce la forma della risposta di refresh.
export function mapRefreshResponse(j) {
  if (!j.access_token) throw new Error('risposta di refresh senza access_token (vedi mapRefreshResponse)');
  let expiresIn = Number(j.expires_in);
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
    console.error(`refresh: expires_in mancante/non valido, uso ${FALLBACK_EXPIRES_IN}s di riserva`);
    expiresIn = FALLBACK_EXPIRES_IN;
  }
  return {
    accessToken: j.access_token,
    refreshToken: j.refresh_token, // assente => non ruota
    expiresAt: Date.now() + expiresIn * 1000,
  };
}
