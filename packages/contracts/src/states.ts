export const PROJECT_STATES = [
  'brouillon',
  'analyse',
  'questions_en_attente',
  'plan_a_valider',
  'prototype',
  'generation',
  'verification',
  'apercu_pret',
  'publie',
  'erreur',
  'archive',
] as const;
export type ProjectState = (typeof PROJECT_STATES)[number];

export const RUN_STATES = [
  'en_attente',
  'active',
  'attente_utilisateur',
  'reussie',
  'echouee',
  'annulee',
] as const;
export type RunState = (typeof RUN_STATES)[number];

export const TERMINAL_RUN_STATES: readonly RunState[] = ['reussie', 'echouee', 'annulee'];
/** États d'exécution qui occupent le « créneau » de modification d'un projet. */
export const OCCUPYING_RUN_STATES: readonly RunState[] = ['active', 'attente_utilisateur'];

export const PROJECT_TRANSITIONS: Record<ProjectState, readonly ProjectState[]> = {
  brouillon: ['analyse', 'plan_a_valider', 'archive'],
  analyse: ['questions_en_attente', 'plan_a_valider', 'erreur', 'archive'],
  questions_en_attente: ['analyse', 'plan_a_valider', 'erreur', 'archive'],
  plan_a_valider: ['analyse', 'prototype', 'generation', 'erreur', 'archive'],
  prototype: ['plan_a_valider', 'generation', 'erreur', 'archive'],
  generation: ['verification', 'apercu_pret', 'erreur', 'archive'],
  verification: ['apercu_pret', 'generation', 'erreur', 'archive'],
  apercu_pret: ['publie', 'generation', 'plan_a_valider', 'analyse', 'archive'],
  publie: ['generation', 'apercu_pret', 'archive'],
  erreur: ['brouillon', 'analyse', 'plan_a_valider', 'prototype', 'generation', 'verification', 'archive'],
  // Le désarchivage est une opération dédiée (retour à l'état d'origine).
  archive: [],
};

export function canTransitionProject(from: ProjectState, to: ProjectState): boolean {
  return from === to || PROJECT_TRANSITIONS[from].includes(to);
}

export const RUN_TRANSITIONS: Record<RunState, readonly RunState[]> = {
  en_attente: ['active', 'annulee', 'echouee'],
  active: ['attente_utilisateur', 'reussie', 'echouee', 'annulee'],
  attente_utilisateur: ['active', 'en_attente', 'echouee', 'annulee'],
  reussie: [],
  echouee: [],
  annulee: [],
};

export function canTransitionRun(from: RunState, to: RunState): boolean {
  return RUN_TRANSITIONS[from].includes(to);
}

export const RUN_STEPS = ['analyse', 'plan', 'prototype', 'generation', 'verification', 'revision'] as const;
export type RunStep = (typeof RUN_STEPS)[number];

/** État du projet pendant l'exécution de l'étape, puis après succès. */
export const STEP_PROJECT_STATES: Record<RunStep, { working: ProjectState; success: ProjectState }> = {
  analyse: { working: 'analyse', success: 'questions_en_attente' },
  plan: { working: 'analyse', success: 'plan_a_valider' },
  prototype: { working: 'prototype', success: 'prototype' },
  generation: { working: 'generation', success: 'verification' },
  verification: { working: 'verification', success: 'apercu_pret' },
  revision: { working: 'generation', success: 'apercu_pret' },
};

export const PROVIDERS = ['codex', 'claude_code', 'antigravity'] as const;
export type ProviderId = (typeof PROVIDERS)[number];
