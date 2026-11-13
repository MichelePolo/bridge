// Registro dei CAP: mappa  "sha256:<hex>" -> { label, scope?, expiresAt? }.
// Nel file vive solo l'HASH del CAP, mai il valore in chiaro (decisione 2026-11-13).
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

export function hashCap(cap) {
  return 'sha256:' + createHash('sha256').update(cap, 'utf8').digest('hex');
}

// Cache con reload automatico: rilegge il file solo se cambia l'mtime, così un CAP
// appena creato con cap-admin è visto senza riavviare il broker.
export class Registry {
  #path; #mtimeMs = -1; #map = {};
  constructor(registryPath) { this.#path = registryPath; }

  current() {
    let st;
    try { st = statSync(this.#path); }
    catch { this.#map = {}; this.#mtimeMs = -1; return this.#map; } // file assente = nessun CAP
    if (st.mtimeMs !== this.#mtimeMs) {
      this.#map = JSON.parse(readFileSync(this.#path, 'utf8'));
      this.#mtimeMs = st.mtimeMs;
    }
    return this.#map;
  }
}
