import type { FastifyInstance } from 'fastify';
import { answerInputSchema, profileUpdateSchema } from '@learning-labs/contracts';
import { ApiError } from '../errors';
import { ownedProject, type Ctx } from '../app';
import { answerQuestion, savePlan } from '../services';

export function registerLearningRoutes(app: FastifyInstance, ctx: Ctx) {
  const { profiles, questions, plans } = ctx.repos;
  const pid = (req: any) => ownedProject(ctx, req.user.id, req.params.id);

  // ----- Profil (préférences déclarées) -----
  app.get('/projects/:id/profile', async (req) => {
    const p = pid(req);
    return { profile: profiles.get(p.id), hypotheses: profiles.listHypotheses(p.id) };
  });
  app.patch('/projects/:id/profile', async (req) => {
    const p = pid(req);
    if (p.state === 'archive') throw new ApiError(409, 'INVALID_STATE', 'Projet archivé');
    const patch = profileUpdateSchema.parse(req.body);
    const profile = profiles.update(p.id, patch);
    // Les préférences (ton, style, densité…) suivent la personne : elles préremplissent ses prochains projets.
    ctx.repos.preferences.save(req.user.id, patch);
    return { profile };
  });
  app.get('/preferences', async (req) => ({ preferences: ctx.repos.preferences.get(req.user.id) }));

  // ----- Questions / réponses -----
  app.get('/projects/:id/questions', async (req) => ({ questions: questions.list(pid(req).id) }));
  app.put('/projects/:id/questions/:qid/answer', async (req) => {
    const { answer } = answerInputSchema.parse(req.body);
    return answerQuestion(ctx, req.user.id, (req.params as any).id, (req.params as any).qid, answer);
  });

  // ----- Plan pédagogique manuel -----
  app.get('/projects/:id/plan', async (req) => ({ plan: plans.latest(pid(req).id) ?? null }));
  app.get('/projects/:id/plan/versions', async (req) => ({ versions: plans.list(pid(req).id) }));
  app.put('/projects/:id/plan', async (req) => ({ plan: savePlan(ctx, req.user.id, (req.params as any).id, req.body) }));
}
