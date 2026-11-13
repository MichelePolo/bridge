// La politica del CAP: dato il token presentato, decide se la richiesta passa.
// Attenuazioni scelte (2026-11-13): etichetta (audit), scadenza propria, scope a ruoli.
// Niente rate limit → policy statica, nessun contatore a runtime.
import { hashCap } from './registry.mjs';

// Cosa concede ogni ruolo. `null` = nessun limite. Per cambiare la policy di scope,
// si tocca SOLO questa tabella. Match: metodo esatto + path per prefisso.
export const ROLES = {
  full: null,
  readonly: [
    { method: 'GET', path: '/v1/models' },
    { method: 'POST', path: '/v1/messages/count_tokens' },
  ],
};

const pathOnly = (url) => { const i = url.indexOf('?'); return i === -1 ? url : url.slice(0, i); };

// Rifiuta path non canonici: aprirebbero un differenziale tra il nostro match e la
// normalizzazione del server a monte (es. /v1/messages/count_tokens/../ che a monte
// diventa /v1/messages → un CAP readonly raggiungerebbe l'endpoint caro). Il traffico
// vero di Claude Code non usa mai questi path.
function suspiciousPath(url) {
  const p = pathOnly(url);
  if (!p.startsWith('/')) return true; // non origin-form
  if (p.includes('\\') || p.includes('//')) return true;
  if (/%2e|%2f|%5c/i.test(p)) return true; // ., /, \ codificati
  return p.split('/').some((seg) => seg === '.' || seg === '..');
}

function scopeAllows(role, method, url) {
  const rules = ROLES[role];
  if (rules === undefined) return false; // ruolo sconosciuto → fail closed
  if (rules === null) return true; // full
  const p = pathOnly(url);
  return rules.some((r) => r.method === method && p === r.path); // match esatto, non per prefisso
}

/**
 * @param {string|null} presented  il CAP da "Authorization: Bearer ..."
 * @param {{registry:object, method:string, path:string, now?:number}} ctx
 * @returns {{ok:boolean, status?:number, reason?:string, label?:string}}
 */
export function authorizeCapability(presented, { registry, method, path, now = Date.now() }) {
  if (!presented) return { ok: false, status: 401, reason: 'capability mancante' };

  // Lookup per hash: niente confronto byte-a-byte sul segreto (come le API key).
  const entry = registry[hashCap(presented)];
  if (!entry) return { ok: false, status: 403, reason: 'capability non valida' };

  const label = entry.label ?? '(senza etichetta)';

  if (entry.expiresAt != null) {
    const exp = Date.parse(entry.expiresAt);
    if (Number.isNaN(exp)) {
      return { ok: false, status: 500, reason: `expiresAt non valido nel registro per "${label}"`, label };
    }
    if (now >= exp) return { ok: false, status: 403, reason: 'capability scaduta', label };
  }

  if (suspiciousPath(path)) {
    return { ok: false, status: 400, reason: 'path non canonico', label };
  }

  const role = entry.scope ?? 'full';
  if (!scopeAllows(role, method, path)) {
    return { ok: false, status: 403, reason: `scope '${role}' nega ${method} ${pathOnly(path)}`, label };
  }

  return { ok: true, label };
}
