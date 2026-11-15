import type { FastifyInstance } from 'fastify';
import { courseSchema, planContentSchema, runResultSchema } from '@learning-labs/contracts';
import { transaction } from '@learning-labs/database';
import { z } from 'zod';
import { ownedProject, type Ctx } from '../app';
import { ApiError } from '../errors';
import { prepareRun, writableProject } from '../services';

function getCreation(ctx: Ctx, id: string) {
  const row = ctx.repos.db.prepare('SELECT * FROM learning_creation WHERE project_id = ?')
    .get(id) as { run_id: string; approved_profile: string | null; approved_plan_version: number | null; approved_site_id: string | null } | undefined;
  const profile = ctx.repos.profiles.get(id);
  const run = row ? ctx.repos.runs.get(row.run_id) ?? null : null;
  const result = runResultSchema.safeParse(run && ctx.repos.runs.getResult(run.id));
  const plan = ctx.repos.plans.latest(id);
  const profileApproved = row?.approved_profile === JSON.stringify(profile);
  const planApproved = profileApproved && plan !== undefined && row?.approved_plan_version === plan.version;
  const site = planApproved && run?.state === 'reussie' && run.step === 'generation'
    ? ctx.repos.siteVersions.forRun(run.id)
    : null;
  return {
    run,
    profileVersion: profile.updatedAt,
    profileApproved,
    planVersion: plan?.version ?? null,
    planApproved,
    site,
    approvedSiteId: planApproved ? row?.approved_site_id ?? null : null,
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
        ON CONFLICT(project_id) DO UPDATE SET run_id = excluded.run_id, approved_profile = NULL, approved_plan_version = NULL, approved_site_id = NULL`).run(id, run.id);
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
      if (input.useExistingPlan && (!current.planVersion || ctx.repos.projects.hasOpenRun(id))) {
        throw new ApiError(409, 'INVALID_STATE', 'Enregistre un plan et attends la fin de la tâche en cours avant de le reprendre.');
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
      const previousInput = runs.getInput(previous.id) as { analysisSummary?: string; feedback?: string };
      const run = runs.enqueue({
        projectId: id, step: 'plan', ...prepared,
        input: {
          approvedProfile: profiles.get(id),
          analysisSummary: previous.step === 'analyse' ? current.summary : previousInput.analysisSummary,
          feedback: input.feedback || (previous.step === 'plan' ? previousInput.feedback : undefined),
        },
      });
      db.prepare('UPDATE learning_creation SET run_id = ?, approved_plan_version = NULL, approved_site_id = NULL WHERE project_id = ?').run(run.id, id);
      return getCreation(ctx, id);
    });
  });

  app.post<{ Params: { id: string } }>('/projects/:id/creation/approve-plan', async ({ user, params, body }) => {
    const { id } = writableProject(ctx, user.id, params.id);
    const input = z.object({ runId: z.string(), planVersion: z.number().int().positive() }).parse(body);
    const prepared = await prepareRun(ctx, { step: 'generation' });
    return transaction(db, () => {
      const current = getCreation(ctx, id);
      const previous = requireCurrentRun(current, input.runId);
      const plan = ctx.repos.plans.latest(id);
      if (!current.profileApproved || !plan?.content.modules.length || plan.version !== input.planVersion
        || !['reussie', 'echouee', 'annulee'].includes(previous.state)
        || (previous.step === 'plan' && previous.state !== 'reussie')) {
        throw new ApiError(409, 'INVALID_STATE', 'Le profil ou le plan a changé. Vérifie le plan avant de le valider.');
      }
      if (plan.content.modules.some((module) => new Set(module.activities.map((activity) => activity.id)).size !== module.activities.length)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Chaque activité doit avoir un identifiant distinct dans son module.');
      }
      const previousInput = runs.getInput(previous.id) as { analysisSummary?: string };
      const run = runs.enqueue({
        projectId: id, step: 'generation', ...prepared,
        input: {
          approvedProfile: profiles.get(id),
          approvedPlan: plan.content,
          analysisSummary: previous.step === 'analyse' ? current.summary : previousInput.analysisSummary,
        },
      });
      db.prepare('UPDATE learning_creation SET run_id = ?, approved_plan_version = ?, approved_site_id = NULL WHERE project_id = ?')
        .run(run.id, input.planVersion, id);
      return getCreation(ctx, id);
    });
  });

  app.post<{ Params: { id: string } }>('/projects/:id/creation/site', async ({ user, params, body }) => {
    const { id } = writableProject(ctx, user.id, params.id);
    const input = z.object({ runId: z.string(), feedback: z.string().trim().max(5000).default('') }).parse(body);
    const prepared = await prepareRun(ctx, { step: 'generation' });
    return transaction(db, () => {
      const current = getCreation(ctx, id);
      const previous = requireCurrentRun(current, input.runId);
      if (!current.planApproved || previous.step !== 'generation' || !['reussie', 'echouee', 'annulee'].includes(previous.state)) {
        throw new ApiError(409, 'INVALID_STATE', 'Valide le plan et attends la fin de la tâche en cours.');
      }
      const previousInput = runs.getInput(previous.id) as { feedback?: string; previousCourse?: unknown };
      const previousSiteId = current.site?.id ?? current.approvedSiteId;
      const previousSite = previousSiteId ? ctx.repos.siteVersions.get(previousSiteId) : undefined;
      const run = runs.enqueue({
        projectId: id, step: 'generation', ...prepared,
        input: { ...previousInput, feedback: input.feedback || previousInput.feedback, previousCourse: previousSite?.manifest.course ?? previousInput.previousCourse },
      });
      db.prepare('UPDATE learning_creation SET run_id = ? WHERE project_id = ?').run(run.id, id);
      return getCreation(ctx, id);
    });
  });

  app.post<{ Params: { id: string } }>('/projects/:id/creation/approve-site', async ({ user, params, body }) => {
    const { id } = writableProject(ctx, user.id, params.id);
    const input = z.object({ siteId: z.string() }).parse(body);
    return transaction(db, () => {
      const current = getCreation(ctx, id);
      if (current.site?.id !== input.siteId || ctx.repos.projects.hasOpenRun(id)) {
        throw new ApiError(409, 'INVALID_STATE', 'Cette version a changé. Ouvre le dernier aperçu avant de le valider.');
      }
      db.prepare('UPDATE learning_creation SET approved_site_id = ? WHERE project_id = ?').run(input.siteId, id);
      return getCreation(ctx, id);
    });
  });

  app.get<{ Params: { id: string; siteId: string } }>('/projects/:id/creation/site/:siteId', async ({ user, params }, reply) => {
    const { id } = ownedProject(ctx, user.id, params.id);
    const current = getCreation(ctx, id);
    const site = ctx.repos.siteVersions.get(params.siteId);
    if (!site || site.projectId !== id || (current.site?.id !== site.id && current.approvedSiteId !== site.id)) {
      throw new ApiError(404, 'NOT_FOUND', 'Aperçu introuvable');
    }
    reply.header('Cache-Control', 'private, no-store');
    return {
      id: site.id,
      version: site.version,
      approved: current.approvedSiteId === site.id,
      course: courseSchema.parse(site.manifest.course),
      plan: planContentSchema.parse(site.manifest.plan),
    };
  });
}
