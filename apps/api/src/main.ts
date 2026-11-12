import { resolve } from 'node:path';
import { ConfigError, loadPlatformConfig } from '@learning-labs/contracts';
import { migrate, openDatabase, createRepositories } from '@learning-labs/database';
import { buildApp } from './app';

// Charge .env s'il existe (les variables déjà définies dans l'environnement priment).
try { process.loadEnvFile('.env'); } catch { /* pas de .env */ }

try {
  const config = loadPlatformConfig();
  const db = openDatabase(resolve(config.databasePath));
  migrate(db);
  const app = await buildApp({
    config,
    repos: createRepositories(db),
    webDist: resolve(process.env.WEB_DIST ?? 'apps/web/dist'),
    logger: true,
  });
  await app.listen({ host: config.host, port: config.apiPort });
  const close = async () => { await app.close(); db.close(); process.exit(0); };
  process.on('SIGINT', close);
  process.on('SIGTERM', close);
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(`[learning-labs] ${err.message}`);
    process.exit(1);
  }
  throw err;
}
