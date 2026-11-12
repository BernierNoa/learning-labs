import * as m0001 from './0001_init';
import * as m0002 from './0002_run_resume';
import * as m0003 from './0003_api_tokens';

export type Migration = { id: string; sql: string };

/** Liste ordonnée et append-only : ne jamais modifier une migration déjà appliquée. */
export const MIGRATIONS: readonly Migration[] = [m0001, m0002, m0003];
