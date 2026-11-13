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

  // Da riempire in bring-up (vedi DESIGN): senza questi, forceRefresh() fallisce apposta.
  oauthTokenUrl: env.BRIDGE_OAUTH_TOKEN_URL ?? null,
  oauthClientId: env.BRIDGE_OAUTH_CLIENT_ID ?? null,

  headerOverrides: parseJsonEnv(env.BRIDGE_HEADER_OVERRIDES, 'BRIDGE_HEADER_OVERRIDES'),

  upstream: {
    protocol: env.BRIDGE_UPSTREAM_PROTOCOL ?? 'https',
    host: env.BRIDGE_UPSTREAM_HOST ?? 'api.anthropic.com',
    port: int(env.BRIDGE_UPSTREAM_PORT, 443),
  },
};
