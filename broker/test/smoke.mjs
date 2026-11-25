// Smoke test del broker, senza rete esterna: finto upstream + finto endpoint di refresh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, writeFile, rm, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Credentials } from '../src/credentials.mjs';
import { Registry, hashCap } from '../src/registry.mjs';
import { createBroker } from '../src/server.mjs';

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

// Finto api.anthropic.com: accetta solo "Bearer NEW"; registra cosa vede.
function fakeUpstream() {
  const seen = { auths: [], paths: [], allHeaderValues: [] };
  const srv = http.createServer((req, res) => {
    seen.auths.push(req.headers.authorization);
    seen.paths.push(req.url);
    seen.allHeaderValues.push(...Object.values(req.headers));
    if (req.headers.authorization !== 'Bearer NEW') {
      res.writeHead(401); return res.end('{"error":"stale"}');
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: uno\n\n');
    setTimeout(() => { res.write('data: due\n\n'); res.end(); }, 15);
  });
  return { srv, seen };
}

function fakeOAuth({ omitExpiresIn = false } = {}) {
  let calls = 0;
  const srv = http.createServer((req, res) => {
    calls++;
    const body = { access_token: 'NEW', refresh_token: 'R2' };
    if (!omitExpiresIn) body.expires_in = 3600;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  return { srv, calls: () => calls };
}

async function writeCreds(dir, { accessToken, expiresAt }) {
  const p = path.join(dir, 'creds.json');
  await writeFile(p, JSON.stringify({
    altroBlocco: { preservami: true },
    claudeAiOauth: { accessToken, refreshToken: 'R1', expiresAt, refreshTokenExpiresAt: Date.now() + 9e9 },
  }));
  return p;
}

function cfg(credentialsPath, upPort, oaPort) {
  return {
    headerOverrides: {},
    maxBodyBytes: 32 * 1024 * 1024,
    upstream: { protocol: 'http', host: '127.0.0.1', port: upPort },
    credentialsPath,
    tokenSkewMs: 60_000,
    oauthTokenUrl: `http://127.0.0.1:${oaPort}/token`,
    oauthClientId: 'test-client',
  };
}

// Registro in memoria (le prove di policy non hanno bisogno di un file).
function memRegistry(map) { return { current: () => map }; }

function call(port, { method = 'POST', pathname = '/v1/messages', token, body = '{}' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: pathname,
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' } },
      (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, body: d })); },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// Helper: avvia un broker completo e restituisce tutto il necessario per il teardown.
async function harness(dir, { creds, registry, configTweak, oauthOpts }) {
  const up = fakeUpstream(); const oa = fakeOAuth(oauthOpts);
  const [upPort, oaPort] = [await listen(up.srv), await listen(oa.srv)];
  const credsPath = await writeCreds(dir, creds);
  const config = cfg(credsPath, upPort, oaPort);
  if (configTweak) configTweak(config);
  const credentials = await new Credentials(config).load();
  const broker = createBroker({ config, credentials, registry });
  const port = await listen(broker);
  const close = () => { broker.close(); up.srv.close(); oa.srv.close(); };
  return { port, up, oa, credsPath, close };
}

const FRESH = () => ({ accessToken: 'NEW', expiresAt: Date.now() + 9e8 });

test('auth: CAP mancante → 401, sconosciuto → 403, nessun upstream', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  const reg = memRegistry({ [hashCap('cap_BUONO')]: { label: 'laptop', scope: 'full' } });
  const h = await harness(dir, { creds: FRESH(), registry: reg });
  try {
    assert.equal((await call(h.port, { token: undefined })).status, 401);
    assert.equal((await call(h.port, { token: 'cap_FINTO' })).status, 403);
    assert.equal(h.up.seen.auths.length, 0);
  } finally { h.close(); await rm(dir, { recursive: true, force: true }); }
});

test('scadenza: CAP scaduto → 403, nessun upstream', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  const reg = memRegistry({
    [hashCap('cap_VECCHIO')]: { label: 'vecchio', scope: 'full', expiresAt: new Date(Date.now() - 1000).toISOString() },
  });
  const h = await harness(dir, { creds: FRESH(), registry: reg });
  try {
    const r = await call(h.port, { token: 'cap_VECCHIO' });
    assert.equal(r.status, 403);
    assert.match(r.body, /scaduta/);
    assert.equal(h.up.seen.auths.length, 0);
  } finally { h.close(); await rm(dir, { recursive: true, force: true }); }
});

test('scope readonly: nega POST /v1/messages, consente count_tokens', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  const reg = memRegistry({ [hashCap('cap_CI')]: { label: 'ci', scope: 'readonly' } });
  const h = await harness(dir, { creds: FRESH(), registry: reg });
  try {
    const nega = await call(h.port, { token: 'cap_CI', pathname: '/v1/messages' });
    assert.equal(nega.status, 403);
    assert.match(nega.body, /scope 'readonly'/);
    assert.equal(h.up.seen.auths.length, 0, 'bloccato prima dell’upstream');

    const ok = await call(h.port, { token: 'cap_CI', pathname: '/v1/messages/count_tokens' });
    assert.equal(ok.status, 200);
    assert.deepEqual(h.up.seen.paths, ['/v1/messages/count_tokens']);
  } finally { h.close(); await rm(dir, { recursive: true, force: true }); }
});

test('path non canonico → 400, niente upstream (no bypass dello scope)', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  const reg = memRegistry({ [hashCap('cap_FULL')]: { label: 'laptop', scope: 'full' } });
  const h = await harness(dir, { creds: FRESH(), registry: reg });
  try {
    for (const bad of ['/v1/messages/count_tokens/../', '/v1/%2e%2e/messages', '//v1/messages']) {
      assert.equal((await call(h.port, { token: 'cap_FULL', pathname: bad })).status, 400, `atteso 400 per ${bad}`);
    }
    assert.equal(h.up.seen.auths.length, 0, 'nessun path sospetto deve raggiungere l’upstream');
  } finally { h.close(); await rm(dir, { recursive: true, force: true }); }
});

test('full: scambio auth, refresh proattivo, streaming; il CAP non trapela', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  const reg = memRegistry({ [hashCap('cap_FULL')]: { label: 'laptop', scope: 'full' } });
  // access token GIÀ scaduto → rinnovo prima di inoltrare.
  const h = await harness(dir, { creds: { accessToken: 'OLD', expiresAt: Date.now() - 1 }, registry: reg });
  try {
    const r = await call(h.port, { token: 'cap_FULL' });
    assert.equal(r.status, 200);
    assert.match(r.body, /data: uno/);
    assert.match(r.body, /data: due/, 'stream completo (due chunk)');
    assert.equal(h.oa.calls(), 1);
    assert.deepEqual(h.up.seen.auths, ['Bearer NEW'], 'a monte va l’OAuth, mai il CAP');
    assert.ok(!h.up.seen.allHeaderValues.includes('Bearer cap_FULL'), 'il CAP non trapela');
    const saved = JSON.parse(await readFile(h.credsPath, 'utf8'));
    assert.equal(saved.claudeAiOauth.accessToken, 'NEW');
    assert.equal(saved.claudeAiOauth.refreshToken, 'R2');
    assert.equal(saved.altroBlocco.preservami, true);
  } finally { h.close(); await rm(dir, { recursive: true, force: true }); }
});

test('upstream 401 → refresh e retry una volta → 200', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  const reg = memRegistry({ [hashCap('cap_FULL')]: { label: 'laptop', scope: 'full' } });
  const h = await harness(dir, { creds: { accessToken: 'STALE', expiresAt: Date.now() + 9e8 }, registry: reg });
  try {
    const r = await call(h.port, { token: 'cap_FULL' });
    assert.equal(r.status, 200);
    assert.deepEqual(h.up.seen.auths, ['Bearer STALE', 'Bearer NEW']);
    assert.equal(h.oa.calls(), 1);
  } finally { h.close(); await rm(dir, { recursive: true, force: true }); }
});

test('healthz → 200 senza auth', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  const h = await harness(dir, { creds: FRESH(), registry: memRegistry({}) });
  try {
    assert.equal((await call(h.port, { method: 'GET', pathname: '/healthz', body: '' })).status, 200);
  } finally { h.close(); await rm(dir, { recursive: true, force: true }); }
});

test('Registry da file: carica, e file assente → mappa vuota', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  const p = path.join(dir, 'caps.json');
  await writeFile(p, JSON.stringify({ [hashCap('cap_X')]: { label: 'x', scope: 'full' } }));
  const reg = new Registry(p);
  assert.ok(hashCap('cap_X') in reg.current());
  await rm(p);
  assert.deepEqual(new Registry(p).current(), {});
  await rm(dir, { recursive: true, force: true });
});

test('client si disconnette → richiesta a monte annullata (niente spreco di quota)', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  const reg = memRegistry({ [hashCap('cap_FULL')]: { label: 'laptop', scope: 'full' } });
  // upstream che inizia a streammare e NON chiude; segnala com'è caduta la connessione.
  let signalClosed;
  const upstreamClosed = new Promise((r) => { signalClosed = r; });
  const up = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: start\n\n');
    res.on('close', () => signalClosed(res.writableFinished)); // true solo se finita normalmente
  });
  const oa = fakeOAuth();
  const [upPort, oaPort] = [await listen(up), await listen(oa.srv)];
  const credsPath = await writeCreds(dir, FRESH());
  const config = cfg(credsPath, upPort, oaPort);
  const credentials = await new Credentials(config).load();
  const broker = createBroker({ config, credentials, registry: reg });
  const port = await listen(broker);
  try {
    await new Promise((resolve) => {
      const r = http.request(
        { host: '127.0.0.1', port, method: 'POST', path: '/v1/messages',
          headers: { authorization: 'Bearer cap_FULL', 'content-type': 'application/json' } },
        (res) => { res.once('data', () => { r.destroy(); resolve(); }); }, // ricevuto il primo chunk → abortisce
      );
      r.on('error', () => {});
      r.end('{}');
    });
    const finishedNormally = await Promise.race([
      upstreamClosed,
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout: upstream non chiuso')), 3000)),
    ]);
    assert.equal(finishedNormally, false, 'la connessione a monte deve chiudersi NON finita (annullata)');
  } finally { broker.close(); up.close(); oa.srv.close(); await rm(dir, { recursive: true, force: true }); }
});

test('body oltre il limite → 413, niente upstream', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  const reg = memRegistry({ [hashCap('cap_FULL')]: { label: 'laptop', scope: 'full' } });
  const h = await harness(dir, { creds: FRESH(), registry: reg, configTweak: (c) => { c.maxBodyBytes = 50; } });
  try {
    const r = await call(h.port, { token: 'cap_FULL', body: 'x'.repeat(500) });
    assert.equal(r.status, 413);
    assert.equal(h.up.seen.auths.length, 0, 'il body troppo grande non raggiunge l’upstream');
  } finally { h.close(); await rm(dir, { recursive: true, force: true }); }
});

test('refresh senza expires_in → token fresco per riserva, niente refresh ripetuto', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  const reg = memRegistry({ [hashCap('cap_FULL')]: { label: 'laptop', scope: 'full' } });
  const h = await harness(dir, {
    creds: { accessToken: 'OLD', expiresAt: Date.now() - 1 }, registry: reg, oauthOpts: { omitExpiresIn: true },
  });
  try {
    assert.equal((await call(h.port, { token: 'cap_FULL' })).status, 200);
    assert.equal((await call(h.port, { token: 'cap_FULL' })).status, 200);
    assert.equal(h.oa.calls(), 1, 'un solo refresh: la riserva ha reso il token fresco');
  } finally { h.close(); await rm(dir, { recursive: true, force: true }); }
});

test('rinnovo esterno del file → il broker lo rilegge, nessun refresh di rete', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  const reg = memRegistry({ [hashCap('cap_FULL')]: { label: 'laptop', scope: 'full' } });
  const h = await harness(dir, { creds: { accessToken: 'OLD', expiresAt: Date.now() - 1 }, registry: reg });
  try {
    // un altro processo (es. `claude` sulla VPS) rinnova il file: token fresco + refresh ruotato.
    await writeFile(h.credsPath, JSON.stringify({
      altroBlocco: { preservami: true },
      claudeAiOauth: { accessToken: 'NEW', refreshToken: 'RX', expiresAt: Date.now() + 9e8, refreshTokenExpiresAt: Date.now() + 9e9 },
    }));
    await utimes(h.credsPath, new Date(), new Date(Date.now() + 5000)); // garantisce mtime diverso
    const r = await call(h.port, { token: 'cap_FULL' });
    assert.equal(r.status, 200);
    assert.deepEqual(h.up.seen.auths, ['Bearer NEW'], 'ha usato il token riletto dal file');
    assert.equal(h.oa.calls(), 0, 'nessun refresh di rete: ha adottato quello esterno');
  } finally { h.close(); await rm(dir, { recursive: true, force: true }); }
});

test('audit su file: la richiesta compare in audit.log', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'broker-'));
  const auditPath = path.join(dir, 'audit.log');
  const reg = memRegistry({ [hashCap('cap_FULL')]: { label: 'laptop', scope: 'full' } });
  const h = await harness(dir, { creds: FRESH(), registry: reg, configTweak: (c) => { c.auditLogPath = auditPath; } });
  try {
    assert.equal((await call(h.port, { token: 'cap_FULL' })).status, 200);
    // il write su stream è bufferizzato: aspetta la riga di FINE (arriva dopo lo start)
    let content = '';
    for (let i = 0; i < 50 && !/fine CAP "laptop"/.test(content); i++) {
      content = await readFile(auditPath, 'utf8').catch(() => '');
      if (!/fine CAP "laptop"/.test(content)) await new Promise((r) => setTimeout(r, 20));
    }
    assert.match(content, /\[broker\] CAP "laptop" POST \/v1\/messages -> 200/);
    assert.match(content, /\[broker\] fine CAP "laptop" \/v1\/messages ok \d+B \d+ms/);
  } finally { h.close(); await rm(dir, { recursive: true, force: true }); }
});
