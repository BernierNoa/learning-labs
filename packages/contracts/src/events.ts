import { z } from 'zod';
import { courseSchema } from './course';
import { questionOptionSchema, planContentSchema, QUESTION_KINDS } from './schemas';

/** Événements structurés émis par un agent. */
export const questionRequestedSchema = z.object({
  type: z.literal('question.requested'),
  payload: z.object({
    /** Identifiant stable choisi par l'agent (unique par projet) : rend l'ingestion idempotente. */
    questionId: z.string().min(1).max(100),
    kind: z.enum(QUESTION_KINDS),
    prompt: z.string().min(1).max(2000),
    options: z.array(questionOptionSchema).max(30).default([]),
  }).superRefine((p, ctx) => {
    if (p.kind !== 'texte_libre' && p.options.length < 2) {
      ctx.addIssue({ code: 'custom', message: 'Une question à choix exige au moins deux options', path: ['options'] });
    }
  }),
});

export const planProposedSchema = z.object({
  type: z.literal('plan.proposed'),
  payload: z.object({ plan: planContentSchema, rationale: z.string().max(5000).default('') }),
});

export const designProposedSchema = z.object({
  type: z.literal('design.proposed'),
  payload: z.object({
    summary: z.string().min(1).max(5000),
    palette: z.array(z.string().max(40)).max(12).default([]),
    typography: z.string().max(500).default(''),
  }),
});

export const artifactReadySchema = z.object({
  type: z.literal('artifact.ready'),
  payload: z.object({
    kind: z.enum(['module', 'site', 'rapport']),
    path: z.string().min(1).max(500).refine((p) => !p.startsWith('/') && !p.split('/').includes('..'), 'Chemin relatif attendu'),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
});

export const validationCompletedSchema = z.object({
  type: z.literal('validation.completed'),
  payload: z.object({
    passed: z.boolean(),
    checks: z.array(z.object({ name: z.string().min(1).max(200), passed: z.boolean(), detail: z.string().max(2000).optional() })).max(200),
  }),
});

export const runFailedSchema = z.object({
  type: z.literal('run.failed'),
  payload: z.object({ code: z.string().max(100), message: z.string().max(5000) }),
});

export const agentEventSchema = z.discriminatedUnion('type', [
  questionRequestedSchema,
  planProposedSchema,
  designProposedSchema,
  artifactReadySchema,
  validationCompletedSchema,
  runFailedSchema,
]);
export type AgentEvent = z.infer<typeof agentEventSchema>;
export const AGENT_EVENT_TYPES = agentEventSchema.options.map((o) => o.shape.type.value);

/** Événements de plateforme (jamais émis par un agent). */
export const PLATFORM_EVENT_TYPES = ['run.queued', 'run.started', 'run.skill_checked', 'run.awaiting_user', 'run.resumed', 'run.succeeded', 'run.cancelled', 'run.interrupted', 'run.progress', 'run.provider_switched'] as const;
export const platformEventSchema = z.object({
  type: z.enum(PLATFORM_EVENT_TYPES),
  payload: z.record(z.unknown()).default({}),
});
export type PlatformEvent = z.infer<typeof platformEventSchema>;

/** Contrat de résultat : un succès exige un résultat conforme, pas seulement un processus terminé. */
export const runResultSchema = z.object({
  summary: z.string().min(1).max(5000),
  validation: z.object({
    passed: z.literal(true),
    checks: z.array(z.object({ name: z.string().min(1).max(200), passed: z.boolean(), detail: z.string().max(2000).optional() })).min(1),
  }).refine((v) => v.checks.every((c) => c.passed), 'Tous les contrôles de validation doivent réussir'),
  artifacts: z.array(artifactReadySchema.shape.payload).default([]),
  course: courseSchema.optional(),
  /** Site statique produit avec le skill : `dir` est écrit par l'agent, le reste est ajouté par le worker après contrôle. */
  site: z.object({
    dir: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
    location: z.string().max(300).optional(),
    title: z.string().max(200).optional(),
    moduleIds: z.array(z.string().max(100)).max(200).optional(),
    fileCount: z.number().int().min(0).optional(),
  }).optional(),
});
export type RunResult = z.infer<typeof runResultSchema>;
