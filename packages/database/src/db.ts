import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { MIGRATIONS, type Migration } from './migrations';

export type Db = DatabaseSync;

export function openDatabase(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA synchronous = NORMAL');
  return db;
}

const depth = new WeakMap<Db, number>();

/** Transaction immédiate (verrou d'écriture dès le début). Réentrante : les appels imbriqués rejoignent la transaction externe. */
export function transaction<T>(db: Db, fn: () => T): T {
  const d = depth.get(db) ?? 0;
  if (d > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth.set(db, 1);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* transaction déjà terminée */
    }
    throw err;
  } finally {
    depth.set(db, 0);
  }
}

const checksum = (m: Migration) => createHash('sha256').update(m.sql).digest('hex');

export function migrate(db: Db, migrations: readonly Migration[] = MIGRATIONS): string[] {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`);
  const applied = new Map(
    (db.prepare('SELECT id, checksum FROM schema_migrations').all() as { id: string; checksum: string }[]).map((r) => [r.id, r.checksum]),
  );
  const newlyApplied: string[] = [];
  for (const m of migrations) {
    const known = applied.get(m.id);
    if (known !== undefined) {
      if (known !== checksum(m)) throw new Error(`Migration ${m.id} modifiée après application (empreinte différente)`);
      continue;
    }
    transaction(db, () => {
      if (m.apply) m.apply(db); else db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (id, checksum, applied_at) VALUES (?, ?, ?)').run(m.id, checksum(m), new Date().toISOString());
    });
    newlyApplied.push(m.id);
  }
  return newlyApplied;
}

export const now = (): string => new Date().toISOString();
