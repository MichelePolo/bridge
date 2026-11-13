#!/usr/bin/env node
// Entrypoint: carica config + credenziali + registro CAP e avvia il broker.
import { config } from './config.mjs';
import { Credentials } from './credentials.mjs';
import { Registry } from './registry.mjs';
import { createBroker } from './server.mjs';

const credentials = await new Credentials(config).load();
const registry = new Registry(config.capRegistryPath);

if (Object.keys(registry.current()).length === 0) {
  console.error(
    `attenzione: nessun CAP in ${config.capRegistryPath} → ` +
    'creane uno con:  node src/cap-admin.mjs add --label <nome>',
  );
}

const server = createBroker({ config, credentials, registry });
server.listen(config.port, config.host, () => {
  console.log(`bridge-broker in ascolto su http://${config.host}:${config.port}`);
  console.log(`upstream: ${config.upstream.protocol}://${config.upstream.host}:${config.upstream.port}`);
  console.log(`registro CAP: ${config.capRegistryPath}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
