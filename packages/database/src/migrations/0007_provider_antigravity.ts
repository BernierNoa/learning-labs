import type { DatabaseSync } from 'node:sqlite';

export const id = '0007_provider_antigravity';

/**
 * Élargit le CHECK de `runs.provider` à « antigravity ».
 * SQLite ne sait pas modifier une contrainte ; reconstruire `runs` supprimerait en cascade
 * ses événements, questions et résultats (clés étrangères). On réécrit donc le texte du schéma (voir `apply`).
 */
export const sql = `
UPDATE sqlite_master
  SET sql = replace(sql, 'CHECK (provider IN (''codex'',''claude_code''))', 'CHECK (provider IN (''codex'',''claude_code'',''antigravity''))')
  WHERE type = 'table' AND name = 'runs';
`;

/**
 * Le texte du schéma seul ne suffit pas : la connexion courante et les autres processus (API, worker)
 * gardent l'ancien CHECK tant que le numéro de version du schéma ne change pas.
 */
export function apply(db: DatabaseSync): void {
  const { schema_version: version } = db.prepare('PRAGMA schema_version').get() as { schema_version: number };
  db.exec('PRAGMA writable_schema = ON');
  db.exec(sql);
  db.exec(`PRAGMA schema_version = ${Number(version) + 1}`);
  db.exec('PRAGMA writable_schema = RESET');
}
