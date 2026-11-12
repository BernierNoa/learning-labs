import type { FastifyInstance } from 'fastify';
import { answerInputSchema, planSaveSchema, profileUpdateSchema } from '@learning-labs/contracts';
import { ApiError } from '../errors';
import { ownedProject, type Ctx } from '../app';

export function registerLearningRoutes(app: FastifyInstance, ctx: Ctx) {
  const { profiles, questions, plans, documents, projects } = ctx.repos;
  const pid = (req: any) => ownedProject(ctx, req.user.id, req.params.id);

  // ----- Profil (préférences déclarées) -----
  app.get('/projects/:id/profile', async (req) => {
    const p = pid(req);
    return { profile: profiles.get(p.id), hypotheses: profiles.listHypotheses(p.id) };
  });
  app.patch('/projects/:id/profile', async (req) => {
    const p = pid(req);
    if (p.state === 'archive') throw new ApiError(409, 'INVALID_STATE', 'Projet archivé');
    return { profile: profiles.update(p.id, profileUpdateSchema.parse(req.body)) };
  });

  // ----- Questions / réponses -----
  app.get('/projects/:id/questions', async (req) => ({ questions: questions.list(pid(req).id) }));
  app.put('/projects/:id/questions/:qid/answer', async (req) => {
    const p = pid(req);
    const { answer } = answerInputSchema.parse(req.body);
    const question = questions.answer(p.id, (req.params as any).qid, answer);
    // Si toutes les questions d'une exécution en attente ont leur réponse, elle repart dans la file.
    const resumed = question.runId ? ctx.repos.runs.requestResume(question.runId) : undefined;
    return { question, resumedRunId: resumed?.id ?? null };
  });

  // ----- Plan pédagogique manuel -----
  app.get('/projects/:id/plan', async (req) => ({ plan: plans.latest(pid(req).id) ?? null }));
  app.get('/projects/:id/plan/versions', async (req) => ({ versions: plans.list(pid(req).id) }));
  app.put('/projects/:id/plan', async (req) => {
    const p = pid(req);
    if (p.state === 'archive') throw new ApiError(409, 'INVALID_STATE', 'Projet archivé');
    if (projects.hasOccupyingRun(p.id)) throw new ApiError(409, 'RUN_ALREADY_ACTIVE', 'Une tâche modifie ce projet');
    const input = planSaveSchema.parse(req.body);
    const known = new Set(documents.list(p.id).map((d) => d.id));
    for (const m of input.plan.modules) {
      for (const s of m.sources) {
        if (!known.has(s.documentId)) throw new ApiError(400, 'VALIDATION_ERROR', `Source inconnue dans le module « ${m.title} »`);
      }
    }
    return { plan: plans.save(p.id, input.plan, 'utilisateur', input.baseVersion) };
  });
}
