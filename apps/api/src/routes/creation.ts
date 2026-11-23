import type { FastifyInstance } from 'fastify';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { SITE_CONTENT_TYPES } from '@learning-labs/agent-adapters';
import { courseSchema, PROVIDERS, planContentSchema, runResultSchema } from '@learning-labs/contracts';
import { transaction } from '@learning-labs/database';
import { z } from 'zod';
import { ownedProject, type Ctx } from '../app';
import { ApiError } from '../errors';
import { prepareRun, writableProject } from '../services';

/** Connecteur choisi pour la tâche (facultatif : à défaut, fournisseur par défaut de la plateforme). */
const providerField = z.enum(PROVIDERS).optional();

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
  const progress = run?.step === 'generation' ? ctx.repos.events.latest(run.id, 'run.progress')?.payload as { done: number; total: number; current: string | null } | undefined : undefined;
  const handover = run ? ctx.repos.events.latest(run.id, 'run.provider_switched')?.payload as { from: string; to: string } | undefined : undefined;
  return {
    run,
    progress: run?.state === 'active' ? progress ?? null : null,
    handover: handover ?? null,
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

  app.post<{ Params: { id: string } }>('/projects/:id/creation/analyse', async ({ user, params, body }) => {
    const { id } = writableProject(ctx, user.id, params.id);
    const { provider } = z.object({ provider: providerField }).parse(body ?? {});
    const prepared = await prepareRun(ctx, { step: 'analyse', provider });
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
    const input = z.object({ runId: z.string(), profileVersion: z.string().nullable(), useExistingPlan: z.boolean().default(false), provider: providerField }).parse(body);
    const prepared = input.useExistingPlan ? null : await prepareRun(ctx, { step: 'plan', provider: input.provider });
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
    const input = z.object({ runId: z.string(), feedback: z.string().trim().max(5000).default(''), provider: providerField }).parse(body);
    const prepared = await prepareRun(ctx, { step: 'plan', provider: input.provider });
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
    const input = z.object({ runId: z.string(), planVersion: z.number().int().positive(), provider: providerField }).parse(body);
    const prepared = await prepareRun(ctx, { step: 'generation', provider: input.provider });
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
    const input = z.object({ runId: z.string(), feedback: z.string().trim().max(5000).default(''), provider: providerField }).parse(body);
    const prepared = await prepareRun(ctx, { step: 'generation', provider: input.provider });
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
        input: { ...previousInput, feedback: input.feedback || previousInput.feedback, previousCourse: previousSite?.manifest.course ?? previousInput.previousCourse, previousSiteLocation: previousSite?.location ?? undefined },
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
    const plan = planContentSchema.parse(site.manifest.plan);
    if (site.manifest.kind === 'static') {
      return {
        kind: 'static' as const, id: site.id, version: site.version, approved: current.approvedSiteId === site.id,
        title: String(site.manifest.title ?? 'Parcours'),
        modules: plan.modules.map((module) => ({ id: module.id, title: module.title, objective: module.objective })),
      };
    }
    return {
      id: site.id,
      version: site.version,
      approved: current.approvedSiteId === site.id,
      course: courseSchema.parse(site.manifest.course),
      plan,
    };
  });

  // Fichiers du site généré : servis derrière l'authentification, avec une politique de contenu stricte (aucun accès externe).
  const serveSiteFile = async ({ user, params }: { user: { id: string }; params: { id: string; siteId: string; '*'?: string } }, reply: import('fastify').FastifyReply) => {
    const { id } = ownedProject(ctx, user.id, params.id);
    const current = getCreation(ctx, id);
    const site = ctx.repos.siteVersions.get(params.siteId);
    if (!site || site.projectId !== id || site.manifest.kind !== 'static' || !site.location
      || (current.site?.id !== site.id && current.approvedSiteId !== site.id)) {
      throw new ApiError(404, 'NOT_FOUND', 'Site introuvable');
    }
    const rel = decodeURIComponent(params['*'] || 'index.html');
    if (rel.includes('\0') || rel.split('/').some((part) => part === '..' || part.startsWith('.'))) throw new ApiError(404, 'NOT_FOUND', 'Fichier introuvable');
    const root = ctx.storage.resolveStored(site.location);
    const file = resolve(root, rel);
    const type = SITE_CONTENT_TYPES[extname(file).toLowerCase()];
    if (!file.startsWith(root + sep) || !type) throw new ApiError(404, 'NOT_FOUND', 'Fichier introuvable');
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new ApiError(404, 'NOT_FOUND', 'Fichier introuvable');
    reply.header('Content-Type', type);
    reply.header('Cache-Control', 'private, no-store');
    reply.header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    return reply.send(createReadStream(file));
  };
  app.get<{ Params: { id: string; siteId: string } }>('/projects/:id/creation/site/:siteId/files', async (_request, reply) => reply.redirect('files/'));
  app.get<{ Params: { id: string; siteId: string; '*': string } }>('/projects/:id/creation/site/:siteId/files/*', serveSiteFile);
}
