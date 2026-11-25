// Il forwarder: autentica il CAP, scambia l'auth, inoltra a monte streammando la
// risposta, e su 401 rinnova il token e riprova una volta.
import http from 'node:http';
import https from 'node:https';
import { createWriteStream } from 'node:fs';
import { authorizeCapability } from './capability.mjs';

// Header hop-by-hop + quelli che ricalcoliamo o sostituiamo noi: non vanno a monte.
const STRIP_REQUEST = new Set([
  'host', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length',
  'authorization', 'x-api-key',
]);
// Dalla risposta togliamo il framing: lo rigenera Node (lo streaming SSE resta chunked).
const STRIP_RESPONSE = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-length']);

const bearer = (h) => (typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7) : null);

// Accumula il body con un tetto: oltre `maxBytes` rigetta (il resto viene scartato
// da req.resume() nel chiamante), così un client con CAP valido non esaurisce la RAM.
function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (c) => {
      if (done) return; // già oltre il limite: scarta
      size += c.length;
      if (size > maxBytes) {
        done = true;
        const e = new Error('body troppo grande');
        e.code = 'BODY_TOO_LARGE';
        reject(e);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!done) resolve(Buffer.concat(chunks)); });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}

function sendJson(res, status, obj) {
  if (res.writableEnded || res.destroyed) return;
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': body.length });
  res.end(body);
}

export function createBroker({ config, credentials, registry }) {
  const transport = config.upstream.protocol === 'http' ? http : https;
  const pathOnly = (url) => { const i = url.indexOf('?'); return i === -1 ? url : url.slice(0, i); };

  // Audit: su console (→ journald) e, se configurato, anche su file leggibile da
  // `bridge` con `tail -f` (così si segue il log senza permessi di journald).
  const auditStream = config.auditLogPath ? createWriteStream(config.auditLogPath, { flags: 'a', mode: 0o600 }) : null;
  auditStream?.on('error', (e) => console.error('audit log non scrivibile, resto su console:', e.message));
  const audit = (line) => {
    const stamped = `${new Date().toISOString()} ${line}`;
    console.log(stamped);
    if (auditStream) auditStream.write(stamped + '\n');
  };

  function buildHeaders(clientHeaders, accessToken, bodyLen) {
    const out = {};
    for (const [k, v] of Object.entries(clientHeaders)) {
      if (!STRIP_REQUEST.has(k.toLowerCase())) out[k] = v;
    }
    out['host'] = config.upstream.host;
    out['authorization'] = `Bearer ${accessToken}`;
    out['content-length'] = String(bodyLen);
    Object.assign(out, config.headerOverrides); // es. un anthropic-beta richiesto dal percorso OAuth
    return out;
  }

  // `abort` è un holder condiviso tra i tentativi: la chiusura del client distrugge
  // la richiesta a monte CORRENTE (anche dopo un retry su 401).
  function forward(req, res, body, accessToken, { allowRefresh, label, abort }) {
    if (res.writableEnded || res.destroyed) return; // client già andato
    const upstreamReq = transport.request(
      {
        protocol: `${config.upstream.protocol}:`,
        host: config.upstream.host,
        port: config.upstream.port,
        method: req.method,
        path: req.url,
        headers: buildHeaders(req.headers, accessToken, body.length),
      },
      (up) => {
        if (up.statusCode === 401 && allowRefresh) {
          up.resume(); // scarta il corpo del 401
          credentials.forceRefresh()
            .then(() => credentials.accessToken())
            .then((fresh) => forward(req, res, body, fresh, { allowRefresh: false, label, abort }))
            .catch((err) => sendJson(res, 502, { error: `refresh fallito: ${err.message}` }));
          return;
        }
        // Audit: QUALE CAP (etichetta) ha fatto cosa, e con quale esito a monte.
        audit(`[broker] CAP ${JSON.stringify(label)} ${req.method} ${pathOnly(req.url)} -> ${up.statusCode}`);

        // Diagnostica di fine-stream: durata + byte, così uno stallo (header ricevuti,
        // poi silenzio) si distingue da uno stream completato o interrotto.
        const t0 = Date.now();
        let bytes = 0;
        let logged = false;
        const finish = (how) => {
          if (logged) return;
          logged = true;
          audit(`[broker] fine CAP ${JSON.stringify(label)} ${pathOnly(req.url)} ${how} ${bytes}B ${Date.now() - t0}ms`);
        };
        up.on('data', (c) => { bytes += c.length; });
        res.on('close', () => finish(res.writableFinished ? 'ok' : 'interrotto'));
        up.on('error', (e) => finish(`errore:${e.code || e.message}`));

        const headers = {};
        for (const [k, v] of Object.entries(up.headers)) {
          if (!STRIP_RESPONSE.has(k.toLowerCase())) headers[k] = v;
        }
        res.writeHead(up.statusCode, headers);
        up.pipe(res); // passthrough non bufferizzato: lo stream SSE arriva token-per-token
      },
    );
    abort.upstream = upstreamReq; // registra la richiesta corrente per l'eventuale annullamento
    // Keepalive TCP: se la connessione verso Anthropic cade in silenzio, la rileviamo
    // in ~30s invece di restare appesi fino al watchdog del client.
    upstreamReq.on('socket', (s) => s.setKeepAlive(true, 30_000));
    upstreamReq.on('error', (err) => {
      if (res.writableEnded || res.destroyed) return; // client già chiuso: niente da rispondere
      if (!res.headersSent) sendJson(res, 502, { error: `upstream: ${err.message}` });
      else res.destroy(err);
    });
    if (body.length) upstreamReq.write(body);
    upstreamReq.end();
  }

  const server = http.createServer(async (req, res) => {
    // Se il client molla (CTRL+C, stream SSE interrotto) annulliamo la richiesta a
    // monte corrente: altrimenti la generazione prosegue e consuma quota Max.
    const abort = { upstream: null };
    res.on('close', () => {
      if (!res.writableFinished && abort.upstream) abort.upstream.destroy();
    });

    try {
      if (req.method === 'GET' && req.url === '/healthz') {
        return sendJson(res, 200, { ok: true });
      }

      const grant = authorizeCapability(bearer(req.headers.authorization), {
        registry: registry.current(),
        method: req.method,
        path: req.url,
      });
      if (!grant.ok) {
        if (grant.label) audit(`[broker] CAP ${JSON.stringify(grant.label)} negato: ${grant.reason}`);
        return sendJson(res, grant.status, { error: grant.reason });
      }

      let body;
      try {
        body = await readBody(req, config.maxBodyBytes);
      } catch (err) {
        if (err.code === 'BODY_TOO_LARGE') {
          req.resume(); // scarta il resto senza accumularlo
          return sendJson(res, 413, { error: 'body troppo grande' });
        }
        throw err;
      }

      const accessToken = await credentials.accessToken();
      forward(req, res, body, accessToken, { allowRefresh: true, label: grant.label, abort });
    } catch (err) {
      if (!res.headersSent) sendJson(res, 500, { error: err.message });
    }
  });

  if (auditStream) server.on('close', () => auditStream.end());
  return server;
}
