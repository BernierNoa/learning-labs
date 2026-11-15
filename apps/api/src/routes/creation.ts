import type { FastifyInstance } from 'fastify';
import { runResultSchema } from '@learning-labs/contracts';
import { transaction } from '@learning-labs/database';
import { z } from 'zod';
import { ownedProject, type Ctx } from '../app';
import { ApiError } from '../errors';
import { prepareRun, writableProject } from '../services';

function creation(ctx: Ctx, id: string) {
  const row = ctx.repos.db.prepare('SELECT run_id, approved_profile FROM learning_creation WHERE project_id = ?')
    .get(id) as { run_id: string; approved_profile: string | null } | undefined;
  const profile = ctx.repos.profiles.get(id);
  return {
    run: row ? ctx.repos.runs.get(row.run_id) ?? null : null,
    profileVersion: profile.updatedAt,
    profileApproved: row?.approved_profile === JSON.stringify(profile),
  };
}

export function registerCreationRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, runs, profiles } = ctx.repos;

  app.get<{ Params: { id: string } }>('/projects/:id/creation', async ({ user, params }) => {
    const { id } = ownedProject(ctx, user.id, params.id);
    const current = creation(ctx, id);
    const result = runResultSchema.safeParse(current.run && runs.getResult(current.run.id));
    return { ...current, summary: result.success ? result.data.summary : null };
  });

  app.post<{ Params: { id: string } }>('/projects/:id/creation/analyse', async ({ user, params }) => {
    const { id } = writableProject(ctx, user.id, params.id);
    const prepared = await prepareRun(ctx, { step: 'analyse' });
    return transaction(db, () => {
      const current = creation(ctx, id);
      if (current.run?.step === 'analyse' && !['echouee', 'annulee'].includes(current.run.state)) return current;
      const run = runs.enqueue({ projectId: id, step: 'analyse', ...prepared });
      db.prepare(`INSERT INTO learning_creation (project_id, run_id) VALUES (?, ?)
        ON CONFLICT(project_id) DO UPDATE SET run_id = excluded.run_id, approved_profile = NULL`).run(id, run.id);
      return creation(ctx, id);
    });
  });

  app.post<{ Params: { id: string } }>('/projects/:id/creation/approve-profile', async ({ user, params, body }) => {
    const { id } = writableProject(ctx, user.id, params.id);
    const input = z.object({ runId: z.string(), profileVersion: z.string().nullable() }).parse(body);
    return transaction(db, () => {
      const current = creation(ctx, id);
      if (current.run?.id !== input.runId || current.run.step !== 'analyse' || current.run.state !== 'reussie' || current.profileVersion !== input.profileVersion) {
        throw new ApiError(409, 'INVALID_STATE', 'Le profil ou l’analyse a changé. Recharge cette étape.');
      }
      db.prepare('UPDATE learning_creation SET approved_profile = ? WHERE project_id = ?')
        .run(JSON.stringify(profiles.get(id)), id);
      return creation(ctx, id);
    });
  });
}
