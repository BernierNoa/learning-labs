import { z } from 'zod';
import { PROJECT_STATES, PROVIDERS, RUN_STATES, RUN_STEPS } from './states';

const id = z.string().min(1).max(100);
const isoDate = z.string().min(1).max(40);

export const visibilitySchema = z.enum(['prive', 'non_liste', 'public']);
export type Visibility = z.infer<typeof visibilitySchema>;

// ---------- Projets ----------
export const projectCreateSchema = z.object({
  name: z.string().trim().min(1, 'Le nom est requis').max(120),
  description: z.string().trim().max(2000).default(''),
});
export type ProjectCreateInput = z.infer<typeof projectCreateSchema>;

export const projectUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(2000).optional(),
    visibility: visibilitySchema.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Aucune modification fournie');
export type ProjectUpdateInput = z.infer<typeof projectUpdateSchema>;

export const projectSchema = z.object({
  id,
  name: z.string(),
  description: z.string(),
  state: z.enum(PROJECT_STATES),
  visibility: visibilitySchema,
  publishedVersionId: z.string().nullable(),
  documentCount: z.number().int(),
  createdAt: isoDate,
  updatedAt: isoDate,
  archivedAt: isoDate.nullable(),
});
export type ProjectDto = z.infer<typeof projectSchema>;

// ---------- Documents ----------
export const DOCUMENT_ANALYSIS_STATES = ['en_attente', 'en_cours', 'analyse', 'erreur'] as const;
export const ALLOWED_DOCUMENT_TYPES = ['pdf', 'markdown', 'texte'] as const;
export type DocumentType = (typeof ALLOWED_DOCUMENT_TYPES)[number];

export const documentSchema = z.object({
  id,
  projectId: id,
  originalName: z.string(),
  type: z.enum(ALLOWED_DOCUMENT_TYPES),
  sizeBytes: z.number().int(),
  sha256: z.string().length(64),
  analysisState: z.enum(DOCUMENT_ANALYSIS_STATES),
  createdAt: isoDate,
});
export type DocumentDto = z.infer<typeof documentSchema>;

// ---------- Profil pédagogique ----------
export const ASSESSMENT_MODES = ['aucune', 'par_module', 'bilan_final'] as const;
export const PROGRESSION_MODES = ['libre', 'conseille', 'obligatoire'] as const;
export const TONES = ['neutre', 'chaleureux', 'direct', 'formel', 'decontracte'] as const;
export const DENSITIES = ['concis', 'equilibre', 'detaille'] as const;
export const EXPLANATION_STYLES = [
  'exemples_d_abord',
  'theorie_d_abord',
  'pas_a_pas',
  'schemas',
  'analogies',
  'pratique_immediate',
] as const;

const shortList = (max = 20) => z.array(z.string().trim().min(1).max(200)).max(max);

export const profileInputSchema = z
  .object({
    objective: z.string().trim().max(2000),
    declaredLevel: z.string().trim().max(500),
    difficulties: z.string().trim().max(2000),
    deadline: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ')
      .nullable(),
    weeklyMinutes: z.number().int().min(0).max(10080).nullable(),
    analogyInterests: shortList(),
    explanationStyles: z.array(z.enum(EXPLANATION_STYLES)).max(EXPLANATION_STYLES.length),
    tone: z.enum(TONES),
    density: z.enum(DENSITIES),
    visualPreferences: z.string().trim().max(2000),
    assessmentMode: z.enum(ASSESSMENT_MODES),
    progressionMode: z.enum(PROGRESSION_MODES),
  })
  .strict();
export type ProfileInput = z.infer<typeof profileInputSchema>;

export const profileUpdateSchema = profileInputSchema.partial();

/** Préférences propres à la personne (valables pour tous ses projets) ; le reste du profil est propre au projet. */
export const PROFILE_PREFERENCE_KEYS = [
  'weeklyMinutes', 'analogyInterests', 'explanationStyles', 'tone', 'density', 'visualPreferences', 'assessmentMode', 'progressionMode',
] as const;
export type ProfilePreferences = Partial<Pick<ProfileInput, (typeof PROFILE_PREFERENCE_KEYS)[number]>>;
export const profilePreferencesSchema = profileInputSchema.pick(Object.fromEntries(PROFILE_PREFERENCE_KEYS.map((k) => [k, true])) as Record<(typeof PROFILE_PREFERENCE_KEYS)[number], true>).partial();

export const DEFAULT_PROFILE: ProfileInput = {
  objective: '',
  declaredLevel: '',
  difficulties: '',
  deadline: null,
  weeklyMinutes: null,
  analogyInterests: [],
  explanationStyles: [],
  tone: 'neutre',
  density: 'equilibre',
  visualPreferences: '',
  assessmentMode: 'par_module',
  progressionMode: 'conseille',
};

export type ProfileDto = ProfileInput & { projectId: string; updatedAt: string | null };

/** Hypothèse formulée par l'IA : jamais mélangée aux préférences déclarées. */
export const hypothesisSchema = z.object({
  id,
  field: z.string(),
  value: z.string(),
  status: z.enum(['proposee', 'acceptee', 'rejetee']),
  runId: z.string().nullable(),
  createdAt: isoDate,
});
export type HypothesisDto = z.infer<typeof hypothesisSchema>;

// ---------- Questions / réponses ----------
export const QUESTION_KINDS = ['choix_unique', 'choix_multiple', 'texte_libre'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

export const questionOptionSchema = z.object({ id: z.string().min(1).max(100), label: z.string().min(1).max(300) });

export const questionSchema = z.object({
  id,
  projectId: id,
  runId: z.string().nullable(),
  kind: z.enum(QUESTION_KINDS),
  prompt: z.string(),
  options: z.array(questionOptionSchema),
  answer: z.union([z.string(), z.array(z.string())]).nullable(),
  status: z.enum(['en_attente', 'repondue']),
  createdAt: isoDate,
  answeredAt: isoDate.nullable(),
});
export type QuestionDto = z.infer<typeof questionSchema>;

export const answerInputSchema = z.object({
  answer: z.union([z.string().trim().min(1).max(5000), z.array(z.string().min(1).max(100)).min(1).max(50)]),
});
export type AnswerInput = z.infer<typeof answerInputSchema>;

// ---------- Plan pédagogique ----------
export const ACTIVITY_TYPES = ['lecture', 'exercice', 'quiz', 'experience', 'projet'] as const;

export const planActivitySchema = z.object({
  id: z.string().min(1).max(100),
  type: z.enum(ACTIVITY_TYPES),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).default(''),
});

export const sourceRefSchema = z.object({
  documentId: z.string().min(1).max(100),
  locator: z.string().trim().max(200).default(''),
});

export const planModuleSchema = z.object({
  id: z.string().min(1).max(100),
  title: z.string().trim().min(1, 'Le titre du module est requis').max(200),
  objective: z.string().trim().max(2000).default(''),
  prerequisites: z.array(z.string().min(1).max(100)).max(50).default([]),
  sources: z.array(sourceRefSchema).max(100).default([]),
  activities: z.array(planActivitySchema).max(100).default([]),
});
export type PlanModule = z.infer<typeof planModuleSchema>;

export const planContentSchema = z
  .object({ modules: z.array(planModuleSchema).max(200) })
  .superRefine((plan, ctx) => {
    const ids = new Set<string>();
    for (const [i, m] of plan.modules.entries()) {
      if (ids.has(m.id)) ctx.addIssue({ code: 'custom', message: `Identifiant de module en double : ${m.id}`, path: ['modules', i, 'id'] });
      ids.add(m.id);
    }
    const graph = new Map<string, string[]>();
    for (const [i, m] of plan.modules.entries()) {
      for (const p of m.prerequisites) {
        if (p === m.id) ctx.addIssue({ code: 'custom', message: 'Un module ne peut pas être son propre prérequis', path: ['modules', i, 'prerequisites'] });
        else if (!ids.has(p)) ctx.addIssue({ code: 'custom', message: `Prérequis inconnu : ${p}`, path: ['modules', i, 'prerequisites'] });
      }
      graph.set(m.id, m.prerequisites);
    }
    // Détection de cycle (DFS)
    const state = new Map<string, 1 | 2>();
    const visit = (n: string): boolean => {
      if (state.get(n) === 2) return false;
      if (state.get(n) === 1) return true;
      state.set(n, 1);
      for (const p of graph.get(n) ?? []) if (graph.has(p) && visit(p)) return true;
      state.set(n, 2);
      return false;
    };
    for (const n of graph.keys()) {
      if (visit(n)) {
        ctx.addIssue({ code: 'custom', message: 'Les prérequis forment un cycle', path: ['modules'] });
        break;
      }
    }
  });
export type PlanContent = z.infer<typeof planContentSchema>;

export const planSaveSchema = z.object({
  plan: planContentSchema,
  /** Version sur laquelle l'édition est basée (0 si aucun plan) : détecte les conflits. */
  baseVersion: z.number().int().min(0).optional(),
});

export type PlanVersionDto = {
  id: string;
  projectId: string;
  version: number;
  author: 'utilisateur' | 'agent';
  status: 'brouillon' | 'propose' | 'valide';
  content: PlanContent;
  createdAt: string;
};

// ---------- Exécutions / événements ----------
export const runCreateSchema = z.object({
  step: z.enum(RUN_STEPS),
  provider: z.enum(PROVIDERS).optional(),
});
export type RunCreateInput = z.infer<typeof runCreateSchema>;

export type RunDto = {
  id: string;
  projectId: string;
  step: (typeof RUN_STEPS)[number];
  provider: (typeof PROVIDERS)[number];
  state: (typeof RUN_STATES)[number];
  externalSessionId: string | null;
  resumeCount: number;
  guideVersion: string | null;
  guideDigest: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type EventDto = {
  runId: string;
  seq: number;
  type: string;
  payload: unknown;
  createdAt: string;
};

// ---------- Réglages et connecteurs ----------
export type ConnectorStatusDto = {
  id: (typeof PROVIDERS)[number];
  label: string;
  available: boolean;
  reason: string | null;
};

export type SettingsDto = {
  environment: string;
  authMode: 'dev' | 'proxy';
  maxUploadBytes: number;
  maxDocumentsPerProject: number;
  allowedDocumentTypes: readonly string[];
  webOrigins: string[];
  agentProvider: string;
  workerHeartbeatMs: number;
  runStaleAfterMs: number;
  connectors: ConnectorStatusDto[];
  user: { id: string; email: string; displayName: string };
};
