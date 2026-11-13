// Custodia e rinnovo del blocco claudeAiOauth.
// Access token = credenziale derivata, a vita breve, l'unica spedita a monte.
// Refresh token = segreto durevole; quando l'access scade, lo si usa per rinnovare.
import { readFile, writeFile, rename, chmod } from 'node:fs/promises';
import path from 'node:path';

export class Credentials {
  #path; #skewMs; #tokenUrl; #clientId;
  #doc = null;        // il JSON completo del file (preserviamo mcpOAuth ecc.)
  #refreshing = null; // latch single-flight

  constructor({ credentialsPath, tokenSkewMs, oauthTokenUrl, oauthClientId }) {
    this.#path = credentialsPath;
    this.#skewMs = tokenSkewMs;
    this.#tokenUrl = oauthTokenUrl;
    this.#clientId = oauthClientId;
  }

  async load() {
    this.#doc = JSON.parse(await readFile(this.#path, 'utf8'));
    if (!this.#doc.claudeAiOauth?.accessToken) {
      throw new Error(`manca claudeAiOauth in ${this.#path}: fai prima /login su questa macchina`);
    }
    return this;
  }

  get #oauth() { return this.#doc.claudeAiOauth; }

  #fresh() {
    return Date.now() < this.#oauth.expiresAt - this.#skewMs;
  }

  // L'access token pronto all'uso: rinnova in modo proattivo se sta per scadere.
  async accessToken() {
    if (!this.#fresh()) await this.forceRefresh();
    return this.#oauth.accessToken;
  }

  // Rinnovo single-flight: più 401 concorrenti condividono una sola richiesta.
  forceRefresh() {
    if (!this.#refreshing) {
      this.#refreshing = this.#doRefresh().finally(() => { this.#refreshing = null; });
    }
    return this.#refreshing;
  }

  async #doRefresh() {
    if (!this.#tokenUrl || !this.#clientId) {
      throw new Error(
        'refresh impossibile: imposta BRIDGE_OAUTH_TOKEN_URL e BRIDGE_OAUTH_CLIENT_ID ' +
        '(vedi DESIGN.md → bring-up)',
      );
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
  }
}

// UNICO punto che conosce la forma della risposta di refresh.
// Conferma i nomi dei campi col flusso reale in bring-up e aggiorna solo qui.
export function mapRefreshResponse(j) {
  if (!j.access_token) throw new Error('risposta di refresh senza access_token (vedi mapRefreshResponse)');
  return {
    accessToken: j.access_token,
    refreshToken: j.refresh_token, // assente => non ruota
    expiresAt: Date.now() + (Number(j.expires_in) || 0) * 1000,
  };
}
