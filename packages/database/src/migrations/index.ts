import * as m0001 from './0001_init';
import * as m0002 from './0002_run_resume';
import * as m0003 from './0003_api_tokens';
import * as m0004 from './0004_learning_creation';
import * as m0005 from './0005_approved_learning_plan';
import * as m0006 from './0006_approved_learning_site';
import * as m0007 from './0007_provider_antigravity';
import * as m0008 from './0008_user_preferences';

/** `sql` fixe l'empreinte ; `apply`, s'il existe, remplace son exécution brute (cas qui exigent du code, ex. recharger le schéma). */
export type Migration = { id: string; sql: string; apply?: (db: import('node:sqlite').DatabaseSync) => void };

/** Liste ordonnée et append-only : ne jamais modifier une migration déjà appliquée. */
export const MIGRATIONS: readonly Migration[] = [m0001, m0002, m0003, m0004, m0005, m0006, m0007, m0008];
