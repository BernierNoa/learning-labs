import { CONNECTOR_NOT_CONFIGURED_MESSAGE, planSaveSchema, type ProviderId, type RunCreateInput } from '@learning-labs/contracts';
import { ApiError } from './errors';
import { ownedProject, type Ctx } from './app';

/** Règles métier partagées par l'API HTTP et par le serveur MCP (une seule implémentation). */

export function writableProject(ctx: Ctx, userId: string, projectId: string) {
  const p = ownedProject(ctx, userId, projectId);
  if (p.state === 'archive') throw new ApiError(409, 'INVALID_STATE', 'Projet archivé');
  return p;
}

export async function requestRun(ctx: Ctx, userId: string, projectId: string, input: RunCreateInput) {
  const p = writableProject(ctx, userId, projectId);
  if (input.step === 'generation') throw new ApiError(409, 'INVALID_STATE', 'Valide le plan dans le parcours IA pour générer le site.');
  const prepared = await prepareRun(ctx, input);
  return ctx.repos.runs.enqueue({ projectId: p.id, step: input.step, ...prepared });
}

export async function prepareRun(ctx: Ctx, input: RunCreateInput) {
  const provider: ProviderId | undefined = input.provider ?? (ctx.config.agentProvider === 'none' ? undefined : ctx.config.agentProvider);
  const adapter = provider ? ctx.adapters.get(provider) : undefined;
  const status = adapter ? await adapter.checkAvailability() : undefined;
  if (!provider || !adapter || !status?.available) {
    throw new ApiError(409, 'CONNECTOR_NOT_CONFIGURED', CONNECTOR_NOT_CONFIGURED_MESSAGE, { provider: provider ?? null, reason: status?.reason ?? null });
  }
  if (!adapter.supportedSteps.includes(input.step)) {
    throw new ApiError(409, 'STEP_NOT_SUPPORTED', `Étape « ${input.step} » non disponible avec ce connecteur`, { provider, supported: adapter.supportedSteps });
  }
  return { provider, guide: await ctx.guide() };
}

export function savePlan(ctx: Ctx, userId: string, projectId: string, body: unknown) {
  const p = writableProject(ctx, userId, projectId);
  if (ctx.repos.projects.hasOccupyingRun(p.id)) throw new ApiError(409, 'RUN_ALREADY_ACTIVE', 'Une tâche modifie ce projet');
  const input = planSaveSchema.parse(body);
  const known = new Set(ctx.repos.documents.list(p.id).map((d) => d.id));
  for (const m of input.plan.modules) {
    for (const s of m.sources) {
      if (!known.has(s.documentId)) throw new ApiError(400, 'VALIDATION_ERROR', `Source inconnue dans le module « ${m.title} »`);
    }
  }
  return ctx.repos.plans.save(p.id, input.plan, 'utilisateur', input.baseVersion);
}

/** Enregistre une réponse ; si elle clôt les questions d'une tâche en attente, la tâche repart dans la file. */
export function answerQuestion(ctx: Ctx, userId: string, projectId: string, questionId: string, answer: string | string[]) {
  const p = ownedProject(ctx, userId, projectId);
  const question = ctx.repos.questions.answer(p.id, questionId, answer);
  const resumed = question.runId ? ctx.repos.runs.requestResume(question.runId) : undefined;
  return { question, resumedRunId: resumed?.id ?? null };
}
