import type { ProjectState, RunState } from '@learning-labs/contracts';

export const PROJECT_STATE_LABELS: Record<ProjectState, string> = {
  brouillon: 'Brouillon', analyse: 'Analyse en cours', questions_en_attente: 'Questions en attente',
  plan_a_valider: 'Plan à valider', prototype: 'Prototype', generation: 'Génération en cours',
  verification: 'Vérification', apercu_pret: 'Aperçu prêt', publie: 'Publié', erreur: 'Erreur', archive: 'Archivé',
};
export const RUN_STATE_LABELS: Record<RunState, string> = {
  en_attente: 'En attente', active: 'Active', attente_utilisateur: 'Attente de ta réponse',
  reussie: 'Réussie', echouee: 'Échouée', annulee: 'Annulée',
};
export const STEP_LABELS: Record<string, string> = {
  analyse: 'Analyse', plan: 'Plan', prototype: 'Prototype', generation: 'Génération', verification: 'Vérification', revision: 'Retouche',
};
export const TONE_LABELS = { neutre: 'Neutre', chaleureux: 'Chaleureux', direct: 'Direct', formel: 'Formel', decontracte: 'Décontracté' } as const;
export const DENSITY_LABELS = { concis: 'Concis', equilibre: 'Équilibré', detaille: 'Détaillé' } as const;
export const STYLE_LABELS = {
  exemples_d_abord: 'Exemples d’abord', theorie_d_abord: 'Théorie d’abord', pas_a_pas: 'Pas à pas',
  schemas: 'Schémas', analogies: 'Analogies', pratique_immediate: 'Pratique immédiate',
} as const;
export const ASSESSMENT_LABELS = { aucune: 'Aucune', par_module: 'Par module', bilan_final: 'Bilan final' } as const;
export const PROGRESSION_LABELS = { libre: 'Libre', conseille: 'Conseillé', obligatoire: 'Obligatoire' } as const;
export const ACTIVITY_LABELS = { lecture: 'Lecture', exercice: 'Exercice', quiz: 'Quiz', experience: 'Expérience', projet: 'Projet' } as const;

export const formatBytes = (n: number) => (n < 1024 ? `${n} o` : n < 1048576 ? `${(n / 1024).toFixed(1)} Ko` : `${(n / 1048576).toFixed(1)} Mo`);
export const ANALYSIS_LABELS = { en_attente: 'Analyse en attente de l’agent', en_cours: 'Analyse en cours', analyse: 'Analysé', erreur: 'Erreur d’analyse' } as const;

export function projectNextStep(project: { state: ProjectState; documentCount: number }) {
  switch (project.state) {
    case 'questions_en_attente': return { path: 'apprentissage', label: 'Répondre aux questions' };
    case 'analyse': return { path: 'site', label: 'Suivre l’analyse' };
    case 'plan_a_valider': return { path: 'plan', label: 'Ouvrir le plan' };
    case 'prototype':
    case 'generation':
    case 'verification':
    case 'apercu_pret':
    case 'publie': return { path: 'site', label: 'Ouvrir le site' };
    case 'erreur': return { path: 'site', label: 'Voir l’activité' };
    default: return project.documentCount
      ? { path: 'apprentissage', label: 'Ouvrir le profil' }
      : { path: 'documents', label: 'Ajouter des documents' };
  }
}

const PROJECT_ORDER: ProjectState[] = ['brouillon', 'analyse', 'questions_en_attente', 'plan_a_valider', 'prototype', 'generation', 'verification', 'apercu_pret', 'publie'];
export type StepStatus = 'done' | 'current' | 'todo';
export const PROJECT_STEPS = [
  { key: 'documents', label: 'Documents', path: 'documents' },
  { key: 'profil', label: 'Profil', path: 'apprentissage' },
  { key: 'plan', label: 'Plan', path: 'plan' },
  { key: 'site', label: 'Site', path: 'site' },
] as const;

/** Avancement d'un projet en quatre étapes, déduit de son état (sans appel réseau). */
export function projectProgress(project: { state: ProjectState; documentCount: number }) {
  const at = PROJECT_ORDER.indexOf(project.state);
  const known = at >= 0;
  const done = [project.documentCount > 0, known && at >= 3, known && at >= 4, known && at >= 7];
  const current = done.findIndex((d) => !d);
  const steps = PROJECT_STEPS.map((step, i) => ({ ...step, status: (done[i] ? 'done' : i === current ? 'current' : 'todo') as StepStatus }));
  const complete = current === -1;
  return { steps, complete, caption: complete ? 'Parcours prêt' : `Étape ${current + 1} sur ${steps.length} · ${steps[current]!.label}` };
}

export type StatusTone = 'ok' | 'busy' | 'warn' | 'err' | 'muted';
export function stateTone(state: ProjectState): StatusTone {
  if (state === 'erreur') return 'err';
  if (state === 'apercu_pret' || state === 'publie') return 'ok';
  if (['analyse', 'prototype', 'generation', 'verification'].includes(state)) return 'busy';
  if (state === 'archive') return 'muted';
  return 'warn';
}
