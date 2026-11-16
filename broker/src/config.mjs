// Configurazione da ambiente. Nessun segreto hardcoded.
import os from 'node:os';
import path from 'node:path';

const env = process.env;
const int = (v, d) => (v != null && /^\d+$/.test(v) ? Number(v) : d);

function parseJsonEnv(v, where) {
  if (!v) return {};
  try { return JSON.parse(v); }
  catch { throw new Error(`${where}: JSON non valido`); }
}

export const config = {
  host: env.BRIDGE_HOST ?? '127.0.0.1',
  port: int(env.BRIDGE_PORT, 8787),

  credentialsPath:
    env.BRIDGE_CREDENTIALS_PATH ?? path.join(os.homedir(), '.claude', '.credentials.json'),

  // Registro dei CAP (mappa hash->policy). Lo si popola con cap-admin.
  capRegistryPath:
    env.BRIDGE_CAP_REGISTRY ?? path.join(os.homedir(), '.bridge', 'caps.json'),

  tokenSkewMs: int(env.BRIDGE_TOKEN_SKEW_MS, 60_000),

  // Tetto al body della richiesta (il body viene bufferizzato per il retry su 401).
  maxBodyBytes: int(env.BRIDGE_MAX_BODY_BYTES, 32 * 1024 * 1024),

  // Costanti pubbliche del client Claude Code (confermate 2026-11-13, estratte dal
  // binario ufficiale e verificate contro l'endpoint). Override via env se cambiano.
  // Uso di || così una env vuota ricade sul default invece di rompere il refresh.
  oauthTokenUrl: env.BRIDGE_OAUTH_TOKEN_URL || 'https://platform.claude.com/v1/oauth/token',
  oauthClientId: env.BRIDGE_OAUTH_CLIENT_ID || '9d1c250a-e61b-44d9-88ed-5944d1962f5e',

  headerOverrides: parseJsonEnv(env.BRIDGE_HEADER_OVERRIDES, 'BRIDGE_HEADER_OVERRIDES'),

  upstream: {
    protocol: env.BRIDGE_UPSTREAM_PROTOCOL ?? 'https',
    host: env.BRIDGE_UPSTREAM_HOST ?? 'api.anthropic.com',
    port: int(env.BRIDGE_UPSTREAM_PORT, 443),
  },
};
