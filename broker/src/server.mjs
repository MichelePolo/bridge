// Il forwarder: autentica il CAP, scambia l'auth, inoltra a monte streammando la
// risposta, e su 401 rinnova il token e riprova una volta.
import http from 'node:http';
import https from 'node:https';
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

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': body.length });
  res.end(body);
}

export function createBroker({ config, credentials, registry }) {
  const transport = config.upstream.protocol === 'http' ? http : https;
  const pathOnly = (url) => { const i = url.indexOf('?'); return i === -1 ? url : url.slice(0, i); };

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

  function forward(req, res, body, accessToken, { allowRefresh, label }) {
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
            .then((/* done */) => credentials.accessToken())
            .then((fresh) => forward(req, res, body, fresh, { allowRefresh: false, label }))
            .catch((err) => sendJson(res, 502, { error: `refresh fallito: ${err.message}` }));
          return;
        }
        // Audit: QUALE CAP (etichetta) ha fatto cosa, e con quale esito a monte.
        console.log('[broker] CAP %j %s %s -> %d', label, req.method, pathOnly(req.url), up.statusCode);
        const headers = {};
        for (const [k, v] of Object.entries(up.headers)) {
          if (!STRIP_RESPONSE.has(k.toLowerCase())) headers[k] = v;
        }
        res.writeHead(up.statusCode, headers);
        up.pipe(res); // passthrough non bufferizzato: lo stream SSE arriva token-per-token
      },
    );
    upstreamReq.on('error', (err) => {
      if (!res.headersSent) sendJson(res, 502, { error: `upstream: ${err.message}` });
      else res.destroy(err);
    });
    if (body.length) upstreamReq.write(body);
    upstreamReq.end();
  }

  return http.createServer(async (req, res) => {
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
        if (grant.label) console.log('[broker] CAP %j negato: %s', grant.label, grant.reason);
        return sendJson(res, grant.status, { error: grant.reason });
      }

      const body = await readBody(req);
      const accessToken = await credentials.accessToken();
      forward(req, res, body, accessToken, { allowRefresh: true, label: grant.label });
    } catch (err) {
      if (!res.headersSent) sendJson(res, 500, { error: err.message });
    }
  });
}
