// Entry point, bundled (with @th/core/relayEnvelope inlined) to dist/server.mjs.
import { createRelayServer, installGracefulShutdown, loadConfig, type RelayConfig } from './server.js';

const log = (line: string) => console.log(line);

let config: RelayConfig;
try {
  config = await loadConfig(process.env);
} catch (err) {
  console.error(`relay: refusing to start: ${(err as Error).message}`);
  process.exit(1);
}

const server = createRelayServer({ key: config.key, log });
installGracefulShutdown(server, log);
server.listen(config.port, () => log(`relay listening on port ${config.port}`));
