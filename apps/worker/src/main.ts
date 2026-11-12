import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createDefaultRegistry } from '@learning-labs/agent-adapters';
import { ConfigError, loadPlatformConfig } from '@learning-labs/contracts';
import { createRepositories, migrate, openDatabase } from '@learning-labs/database';
import { runLoop } from './worker';

// Charge .env s'il existe (les variables déjà définies dans l'environnement priment).
try { process.loadEnvFile('.env'); } catch { /* pas de .env */ }

try {
  const config = loadPlatformConfig();
  const db = openDatabase(resolve(config.databasePath));
  migrate(db);
  const workerId = `worker-${process.pid}-${randomUUID().slice(0, 8)}`;
  const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);
  const ac = new AbortController();
  for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => ac.abort());
  log(`Worker démarré (${workerId})`);
  await runLoop({ config, repos: createRepositories(db), adapters: createDefaultRegistry(config), workerId, log }, ac.signal);
  db.close();
} catch (err) {
  if (err instanceof ConfigError) { console.error(`[learning-labs] ${err.message}`); process.exit(1); }
  throw err;
}
