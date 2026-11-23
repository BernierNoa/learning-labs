import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ConnectorNotConfiguredError, publishSiteFiles, validateSite, type AdapterRegistry, type AgentAdapter, type AgentContext, type AgentEventSink, type AgentOutcome, type AgentStartRequest } from '@learning-labs/agent-adapters';
import { CONNECTOR_NOT_CONFIGURED_MESSAGE, type Course, type PlanContent, type PlatformConfig, type ProfileDto, type RunDto } from '@learning-labs/contracts';
import type { Repositories } from '@learning-labs/database';

export type WorkerDeps = {
  config: PlatformConfig;
  repos: Repositories;
  adapters: AdapterRegistry;
  workerId: string;
  log?: (msg: string) => void;
};

function buildContext(repos: Repositories, run: RunDto): AgentContext {
  const { projectId } = run;
  const input = repos.runs.getInput(run.id) as { approvedProfile?: ProfileDto; approvedPlan?: PlanContent; analysisSummary?: string; feedback?: string; previousCourse?: Course };
  const { id: _id, ...rest } = repos.db.prepare('SELECT id, name FROM projects WHERE id = ?').get(projectId) as { id: string; name: string };
  const { projectId: _p, updatedAt: _u, ...profile } = input.approvedProfile ?? repos.profiles.get(projectId);
  return {
    projectId,
    projectName: rest.name,
    profile,
    analysisSummary: input.analysisSummary,
    feedback: input.feedback,
    previousCourse: input.previousCourse,
    documents: repos.documents.list(projectId).map((d) => ({ id: d.id, originalName: d.originalName, type: d.type, sha256: d.sha256 })),
    answeredQuestions: repos.questions.list(projectId).filter((q) => q.status === 'repondue').map((q) => ({ id: q.id, prompt: q.prompt, answer: q.answer })),
    currentPlan: input.approvedPlan ?? repos.plans.latest(projectId)?.content ?? null,
  };
}

/** Retouche : dossier de la version précédente du site, s'il s'agit d'un site statique. */
function previousSiteDir(deps: WorkerDeps, run: RunDto): string | undefined {
  const input = deps.repos.runs.getInput(run.id) as { previousSiteLocation?: string };
  return run.step === 'generation' && input.previousSiteLocation ? resolve(deps.config.dataDir, input.previousSiteLocation) : undefined;
}

/** Génération d'un site : contrôle final du dossier de l'agent, puis copie dans DATA_DIR/sites/<tâche>. */
async function ingestSite(deps: WorkerDeps, run: RunDto, adapter: AgentAdapter, workspaceDir: string, plan: AgentContext['currentPlan'], result: unknown): Promise<unknown> {
  const site = (result as { site?: { dir?: string } } | null)?.site;
  if (!site?.dir || !/^[A-Za-z0-9_-]{1,40}$/.test(site.dir)) return result; // ancien format : cours en JSON
  const skillDir = await adapter.skillDir?.();
  if (!skillDir) { deps.repos.runs.fail(run.id, 'INVALID_SITE', 'Skill introuvable : le site ne peut pas être contrôlé.'); return null; }
  const source = join(workspaceDir, site.dir);
  const check = await validateSite(source, { skillDir, planModuleIds: (plan?.modules ?? []).map((m) => m.id) });
  if (!check.ok || !check.summary) { deps.repos.runs.fail(run.id, 'INVALID_SITE', `Site refusé : ${check.errors.slice(0, 6).join(' | ').slice(0, 1500)}`); return null; }
  const location = join('sites', run.id);
  await publishSiteFiles(source, resolve(deps.config.dataDir, location));
  return { ...(result as object), site: { dir: site.dir, location, title: check.summary.title, moduleIds: check.summary.moduleIds, fileCount: check.summary.fileCount } };
}

/** Modules du plan déjà écrits par l'agent (`site/modules/NN-<id>.json`), dans l'ordre du plan. */
export async function siteProgress(workspaceDir: string, plan: AgentContext['currentPlan']): Promise<{ done: number; total: number; current: string | null } | null> {
  const modules = plan?.modules ?? [];
  if (modules.length === 0) return null;
  const files = await readdir(join(workspaceDir, 'site', 'modules')).catch(() => [] as string[]);
  const written = new Set(files.filter((f) => /^\d{2,}-.+\.json$/.test(f)).map((f) => f.slice(f.indexOf('-') + 1, -'.json'.length)));
  // Après le contrôle de la plateforme, les modules sont assemblés dans course.json et le dossier modules/ disparaît.
  const assembled = await readFile(join(workspaceDir, 'site', 'course.json'), 'utf8').then((t) => {
    try { return (JSON.parse(t) as { modules?: { id?: string }[] }).modules ?? []; } catch { return []; } // fichier en cours d'écriture
  }, () => []);
  for (const m of assembled) if (typeof m?.id === 'string') written.add(m.id);
  const done = modules.filter((m) => written.has(m.id)).length;
  return { done, total: modules.length, current: modules.find((m) => !written.has(m.id))?.title ?? null };
}

/** Autre agent disponible pouvant poursuivre la tâche (quota atteint), hors agents déjà essayés. */
async function fallbackAdapter(deps: WorkerDeps, run: RunDto, tried: Set<string>): Promise<AgentAdapter | undefined> {
  if (!deps.config.agent.fallback) return undefined;
  for (const id of deps.config.enabledProviders) {
    const candidate = deps.adapters.get(id);
    if (!candidate || tried.has(candidate.id) || !candidate.supportedSteps.includes(run.step)) continue;
    if ((await candidate.checkAvailability()).available) return candidate;
  }
  return undefined;
}

/** Exécute une tâche réservée jusqu'à son état final. */
export async function processRun(deps: WorkerDeps, run: RunDto): Promise<void> {
  const { repos, adapters, config, workerId } = deps;
  const adapter = adapters.get(run.provider);
  const status = adapter ? await adapter.checkAvailability() : undefined;
  if (!adapter || !status?.available) {
    repos.runs.fail(run.id, 'CONNECTOR_NOT_CONFIGURED', CONNECTOR_NOT_CONFIGURED_MESSAGE);
    return;
  }

  const abort = new AbortController();
  let lostLease = false;
  const workspaceDir = resolve(config.workspacesDir, run.id);
  const progressPlan = buildContext(repos, run).currentPlan;
  let lastProgress = '';
  const beat = setInterval(() => {
    if (!repos.runs.heartbeat(run.id, workerId)) { lostLease = true; abort.abort(); return; }
    if (repos.runs.cancelRequested(run.id)) abort.abort();
    if (run.step === 'generation') {
      // Avancement visible dans l'interface : modules déjà écrits par l'agent (événement seulement s'il change).
      void siteProgress(workspaceDir, progressPlan).then((p) => {
        const key = JSON.stringify(p);
        if (!p || key === lastProgress || lostLease) return;
        lastProgress = key;
        repos.ingest.platformEvent(run.id, { type: 'run.progress', payload: p });
      }).catch(() => undefined);
    }
  }, config.worker.heartbeatMs);

  const sink: AgentEventSink = {
    emit: (event) => { repos.ingest.agentEvent(run.id, event); },
    recordSession: (sessionId) => repos.runs.recordSession(run.id, sessionId),
  };

  try {
    await mkdir(workspaceDir, { recursive: true, mode: 0o700 }); // l'adaptateur en transfère la propriété à l'utilisateur de l'agent
    const skill = await adapter.ensureSkill({ skillName: config.skill.name, source: config.skill.source, workspaceDir, signal: abort.signal });
    repos.ingest.platformEvent(run.id, { type: 'run.skill_checked', payload: { skill: config.skill.name, present: skill.present, installed: skill.installed, detail: skill.detail ?? null } });
    if (!skill.present && !skill.installed) {
      repos.runs.fail(run.id, 'SKILL_UNAVAILABLE', config.skill.source ? `Skill « ${config.skill.name} » non installé` : `Skill « ${config.skill.name} » absent et aucune source de téléchargement configurée (AGENT_SKILL_SOURCE)`);
      return;
    }
    const startReq: AgentStartRequest = {
      runId: run.id,
      step: run.step,
      workspaceDir: join(workspaceDir),
      context: buildContext(repos, run),
      documentFiles: repos.documents.list(run.projectId).flatMap((d) => {
        const rel = repos.documents.getStoragePath(run.projectId, d.id);
        return rel ? [{ id: d.id, originalName: d.originalName, sourcePath: resolve(config.dataDir, rel) }] : [];
      }),
      guide: { version: run.guideVersion, digest: run.guideDigest },
      previousSiteDir: previousSiteDir(deps, run),
      signal: abort.signal,
    };
    // Reprise : contexte explicite (réponses de l'utilisateur), jamais la seule mémoire de l'agent.
    let current = adapter;
    let outcome: AgentOutcome = run.resumeCount > 0
      ? await adapter.resume({ ...startReq, externalSessionId: run.externalSessionId, newAnswers: repos.runs.answersForRun(run.id) }, sink)
      : await adapter.start(startReq, sink);

    // Quota atteint : un autre agent disponible reprend le même espace de travail (travail partiel conservé).
    const tried = new Set<string>([adapter.id]);
    while (outcome.kind === 'failed' && outcome.code === 'QUOTA_EXCEEDED' && !abort.signal.aborted && !lostLease) {
      const next = await fallbackAdapter(deps, run, tried);
      if (!next) break;
      tried.add(next.id);
      const skillNext = await next.ensureSkill({ skillName: config.skill.name, source: config.skill.source, workspaceDir, signal: abort.signal });
      if (!skillNext.present && !skillNext.installed) break;
      repos.runs.switchProvider(run.id, next.id, outcome.message);
      deps.log?.(`Tâche ${run.id} : quota de ${current.label} atteint, relais par ${next.label}`);
      const previous = current;
      current = next;
      outcome = await next.start({ ...startReq, continuation: { previousAgent: previous.label } }, sink);
    }

    if (lostLease) return; // la tâche a été reprise/déclarée interrompue ailleurs
    if (repos.runs.cancelRequested(run.id) || abort.signal.aborted) {
      await current.cancel(run.id, repos.runs.get(run.id)?.externalSessionId ?? null);
      repos.runs.finalizeCancel(run.id);
    } else if (outcome.kind === 'completed') {
      const result = run.step === 'generation' ? await ingestSite(deps, run, current, workspaceDir, startReq.context.currentPlan, outcome.result) : outcome.result;
      if (result === null) return; // refus déjà enregistré
      repos.runs.complete(run.id, result); // conformité au contrat vérifiée ici
    } else if (outcome.kind === 'awaiting_user') {
      repos.runs.setAwaitingUser(run.id);
    } else {
      repos.runs.fail(run.id, outcome.code, outcome.message);
    }
  } catch (err) {
    if (lostLease) return;
    if (repos.runs.cancelRequested(run.id)) {
      repos.runs.finalizeCancel(run.id);
    } else if (err instanceof ConnectorNotConfiguredError) {
      repos.runs.fail(run.id, 'CONNECTOR_NOT_CONFIGURED', CONNECTOR_NOT_CONFIGURED_MESSAGE);
    } else {
      repos.runs.fail(run.id, 'ADAPTER_ERROR', err instanceof Error ? err.message : String(err));
    }
  } finally {
    clearInterval(beat);
  }
}

/** Un tour de boucle : détecte les tâches interrompues puis réserve et traite au plus une tâche. */
export async function tick(deps: WorkerDeps): Promise<'idle' | 'processed'> {
  for (const r of deps.repos.runs.reapStale(deps.config.worker.staleAfterMs)) {
    deps.log?.(`Tâche interrompue détectée : ${r.id}`);
  }
  const run = deps.repos.runs.claimNext(deps.workerId);
  if (!run) return 'idle';
  deps.log?.(`Tâche réservée : ${run.id} (${run.step}/${run.provider})`);
  await processRun(deps, run);
  return 'processed';
}

export async function runLoop(deps: WorkerDeps, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    let result: 'idle' | 'processed' = 'idle';
    try { result = await tick(deps); } catch (err) { deps.log?.(`Erreur du worker : ${(err as Error).message}`); }
    if (result === 'idle') await new Promise((r) => setTimeout(r, deps.config.worker.pollMs));
  }
}
