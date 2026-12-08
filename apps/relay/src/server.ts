import { createServer, type Server } from 'node:http';
import { importRelayKey } from '@th/core/relayEnvelope';
import { createRelayHandler, type RelayOptions } from './relay.js';

export interface RelayConfig {
  key: CryptoKey;
  port: number;
}

/**
 * Reads RELAY_KEY (base64 of 32 bytes) and PORT. Rejects, without echoing the key, if the key is missing
 * or invalid.
 */
export async function loadConfig(env: Record<string, string | undefined>): Promise<RelayConfig> {
  const raw = env.RELAY_KEY ?? '';
  if (raw.trim() === '') throw new Error('RELAY_KEY is missing');
  let key: CryptoKey;
  try {
    key = await importRelayKey(raw);
  } catch {
    throw new Error('RELAY_KEY is invalid (must be base64 of 32 bytes)');
  }
  const port = env.PORT ? Number(env.PORT) : 8080;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT is not a valid port');
  return { key, port };
}

export function createRelayServer(options: RelayOptions): Server {
  const server = createServer(createRelayHandler(options));
  // Keep-alive longer than Cloud Run's front end idles connections.
  server.keepAliveTimeout = 65_000;
  server.requestTimeout = 60_000;
  return server;
}

/** Stops accepting connections on SIGTERM/SIGINT, lets in-flight requests finish, then exits. */
export function installGracefulShutdown(server: Server, log: (line: string) => void, graceMs = 10_000): void {
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log(`${signal} received, shutting down`);
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), graceMs).unref();
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}
