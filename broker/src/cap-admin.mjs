#!/usr/bin/env node
// Gestione dei CAP: crea / elenca / revoca. Nel registro va solo l'hash;
// il CAP in chiaro si vede UNA volta, al momento della creazione.
//
//   node src/cap-admin.mjs add --label laptop [--scope full|readonly] [--days 90]
//   node src/cap-admin.mjs list
//   node src/cap-admin.mjs revoke (--label <nome> | --hash sha256:<hex>)
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, mkdirSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { config } from './config.mjs';
import { hashCap } from './registry.mjs';
import { ROLES } from './capability.mjs';

const REG = config.capRegistryPath;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[++i] ?? true;
  }
  return out;
}

function loadRegistry() {
  try { return JSON.parse(readFileSync(REG, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
}

function saveRegistry(map) {
  mkdirSync(path.dirname(REG), { recursive: true });
  const tmp = `${REG}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(map, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, REG);
}

function die(msg) { console.error(`errore: ${msg}`); process.exit(1); }

function add(args) {
  const label = args.label;
  if (!label || label === true) die('serve --label <nome>');
  const scope = args.scope && args.scope !== true ? args.scope : 'full';
  if (!(scope in ROLES)) die(`scope sconosciuto: ${scope} (validi: ${Object.keys(ROLES).join(', ')})`);

  const entry = { label, scope };
  if (args.days != null && args.days !== true) {
    const days = Number(args.days);
    if (!Number.isFinite(days) || days <= 0) die('--days dev’essere un numero > 0');
    entry.expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
  }

  const cap = 'cap_' + randomBytes(32).toString('base64url');
  const map = loadRegistry();
  map[hashCap(cap)] = entry;
  saveRegistry(map);

  console.log(`CAP creato — etichetta "${label}", scope ${scope}${entry.expiresAt ? `, scade ${entry.expiresAt}` : ', senza scadenza'}`);
  console.log('\n  ' + cap + '\n');
  console.log('Copialo ORA: nel registro c’è solo il suo hash, non è più recuperabile.');
}

function list() {
  const map = loadRegistry();
  const rows = Object.entries(map);
  if (rows.length === 0) return console.log('(registro vuoto)');
  for (const [hash, e] of rows) {
    const exp = e.expiresAt ?? '∞';
    const stale = e.expiresAt && Date.parse(e.expiresAt) <= Date.now() ? ' [SCADUTO]' : '';
    console.log(`${(e.label ?? '?').padEnd(20)} ${(e.scope ?? 'full').padEnd(9)} scade:${exp}${stale}  ${hash.slice(0, 18)}…`);
  }
}

function revoke(args) {
  const map = loadRegistry();
  let keys;
  if (args.hash && args.hash !== true) keys = [args.hash];
  else if (args.label && args.label !== true) keys = Object.keys(map).filter((k) => map[k].label === args.label);
  else return die('serve --label <nome> oppure --hash sha256:<hex>');

  const found = keys.filter((k) => k in map);
  if (found.length === 0) die('nessun CAP corrisponde');
  for (const k of found) delete map[k];
  saveRegistry(map);
  console.log(`revocati ${found.length} CAP`);
}

const [cmd, ...rest] = process.argv.slice(2);
const args = parseArgs(rest);
switch (cmd) {
  case 'add': add(args); break;
  case 'list': list(); break;
  case 'revoke': revoke(args); break;
  default:
    console.log('uso: cap-admin.mjs <add|list|revoke> [opzioni]');
    process.exit(cmd ? 1 : 0);
}
