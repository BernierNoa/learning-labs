import type { FastifyInstance } from 'fastify';
import { runResultSchema } from '@learning-labs/contracts';
import { transaction } from '@learning-labs/database';
import { z } from 'zod';
import { ownedProject, type Ctx } from '../app';
import { ApiError } from '../errors';
import { prepareRun, writableProject } from '../services';

function getCreation(ctx: Ctx, id: string) {
  const row = ctx.repos.db.prepare('SELECT * FROM learning_creation WHERE project_id = ?')
    .get(id) as { run_id: string; approved_profile: string | null; approved_plan_version: number | null } | undefined;
  const profile = ctx.repos.profiles.get(id);
  const run = row ? ctx.repos.runs.get(row.run_id) ?? null : null;
  const result = runResultSchema.safeParse(run && ctx.repos.runs.getResult(run.id));
  const plan = ctx.repos.plans.latest(id);
  const profileApproved = row?.approved_profile === JSON.stringify(profile);
  return {
    run,
    profileVersion: profile.updatedAt,
    profileApproved,
    planVersion: plan?.version ?? null,
    planApproved: profileApproved && plan !== undefined && row?.approved_plan_version === plan.version,
    summary: result.success ? result.data.summary : null,
  };
}

function requireCurrentRun(current: ReturnType<typeof getCreation>, runId: string) {
  if (current.run?.id !== runId) {
    throw new ApiError(409, 'INVALID_STATE', 'Cette étape a changé. Recharge le suivi.');
  }
  return current.run;
}

export function registerCreationRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, runs, profiles } = ctx.repos;

  app.get<{ Params: { id: string } }>('/projects/:id/creation', async ({ user, params }) => {
    const { id } = ownedProject(ctx, user.id, params.id);
    return getCreation(ctx, id);
  });

  app.post<{ Params: { id: string } }>('/projects/:id/creation/analyse', async ({ user, params }) => {
    const { id } = writableProject(ctx, user.id, params.id);
    const prepared = await prepareRun(ctx, { step: 'analyse' });
    return transaction(db, () => {
      const current = getCreation(ctx, id);
      if (current.run?.step === 'analyse' && !['echouee', 'annulee'].includes(current.run.state)) return current;
      if (current.profileApproved) throw new ApiError(409, 'INVALID_STATE', 'Le profil est déjà validé.');
      const run = runs.enqueue({ projectId: id, step: 'analyse', ...prepared });
      db.prepare(`INSERT INTO learning_creation (project_id, run_id) VALUES (?, ?)
        ON CONFLICT(project_id) DO UPDATE SET run_id = excluded.run_id, approved_profile = NULL, approved_plan_version = NULL`).run(id, run.id);
      return getCreation(ctx, id);
    });
  });

  app.post<{ Params: { id: string } }>('/projects/:id/creation/approve-profile', async ({ user, params, body }) => {
    const { id } = writableProject(ctx, user.id, params.id);
    const input = z.object({ runId: z.string(), profileVersion: z.string().nullable(), useExistingPlan: z.boolean().default(false) }).parse(body);
    const prepared = input.useExistingPlan ? null : await prepareRun(ctx, { step: 'plan' });
    return transaction(db, () => {
      const current = getCreation(ctx, id);
      const analysis = requireCurrentRun(current, input.runId);
      if (analysis.step !== 'analyse' || analysis.state !== 'reussie' || current.profileVersion !== input.profileVersion) {
        throw new ApiError(409, 'INVALID_STATE', 'Le profil ou l’analyse a changé. Recharge cette étape.');
      }
      if (input.useExistingPlan && !current.planVersion) {
        throw new ApiError(409, 'INVALID_STATE', 'Enregistre un plan avant de le reprendre.');
      }
      const approvedProfile = profiles.get(id);
      const runId = prepared ? runs.enqueue({
        projectId: id, step: 'plan', ...prepared,
        input: { approvedProfile, analysisSummary: current.summary },
      }).id : analysis.id;
      db.prepare('UPDATE learning_creation SET run_id = ?, approved_profile = ? WHERE project_id = ?')
        .run(runId, JSON.stringify(approvedProfile), id);
      return getCreation(ctx, id);
    });
  });

  app.post<{ Params: { id: string } }>('/projects/:id/creation/plan', async ({ user, params, body }) => {
    const { id } = writableProject(ctx, user.id, params.id);
    const input = z.object({ runId: z.string(), feedback: z.string().trim().max(5000).default('') }).parse(body);
    const prepared = await prepareRun(ctx, { step: 'plan' });
    return transaction(db, () => {
      const current = getCreation(ctx, id);
      const previous = requireCurrentRun(current, input.runId);
      if (!current.profileApproved || !['reussie', 'echouee', 'annulee'].includes(previous.state)) {
        throw new ApiError(409, 'INVALID_STATE', 'Valide le profil et attends la fin de la tâche en cours.');
      }
      const previousInput = runs.getInput(previous.id) as { analysisSummary?: string };
      const run = runs.enqueue({
        projectId: id, step: 'plan', ...prepared,
        input: {
          approvedProfile: profiles.get(id),
          analysisSummary: previous.step === 'analyse' ? current.summary : previousInput.analysisSummary,
          feedback: input.feedback,
        },
      });
      db.prepare('UPDATE learning_creation SET run_id = ?, approved_plan_version = NULL WHERE project_id = ?').run(run.id, id);
      return getCreation(ctx, id);
    });
  });

  app.post<{ Params: { id: string } }>('/projects/:id/creation/approve-plan', async ({ user, params, body }) => {
    const { id } = writableProject(ctx, user.id, params.id);
    const input = z.object({ runId: z.string(), planVersion: z.number().int().positive() }).parse(body);
    return transaction(db, () => {
      const current = getCreation(ctx, id);
      const run = requireCurrentRun(current, input.runId);
      if (!current.profileApproved || run.state !== 'reussie' || current.planVersion !== input.planVersion) {
        throw new ApiError(409, 'INVALID_STATE', 'Le profil ou le plan a changé. Vérifie la dernière version avant de valider.');
      }
      db.prepare('UPDATE learning_creation SET approved_plan_version = ? WHERE project_id = ?').run(input.planVersion, id);
      return getCreation(ctx, id);
    });
  });
}
