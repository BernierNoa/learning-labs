import { resolve } from 'node:path';
import { loadPlatformConfig } from '@learning-labs/contracts';
import { migrate, openDatabase } from '@learning-labs/database';

try { process.loadEnvFile('.env'); } catch { /* pas de .env */ }

const cfg = loadPlatformConfig();
const db = openDatabase(resolve(cfg.databasePath));
const applied = migrate(db);
console.log(applied.length ? `Migrations appliquées : ${applied.join(', ')}` : 'Base à jour.');
db.close();
