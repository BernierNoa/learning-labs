import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AdapterRegistry, createDefaultRegistry, type AgentOutcome } from '@learning-labs/agent-adapters';
import { ScriptedAdapter } from '@learning-labs/agent-adapters/testing';
import { loadPlatformConfig } from '@learning-labs/contracts';
import { createRepositories, migrate, openDatabase } from '@learning-labs/database';
import { tick, siteProgress } from '../src/worker';
import { mkdirSync, writeFileSync } from 'node:fs';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function setup(script?: ConstructorParameters<typeof ScriptedAdapter>[1]) {
  const dataDir = mkdtempSync(join(tmpdir(), 'll-worker-')); dirs.push(dataDir);
  const config = loadPlatformConfig({ NODE_ENV: 'test', DATA_DIR: dataDir, WORKER_HEARTBEAT_MS: '50', RUN_STALE_AFTER_MS: '1000' });
  const db = openDatabase(':memory:'); migrate(db);
  const repos = createRepositories(db);
  const user = repos.users.upsert('t:u', 'u@t', 'U');
  const project = repos.projects.create(user.id, 'P', '');
  const adapters = script ? new AdapterRegistry([new ScriptedAdapter('codex', script)]) : createDefaultRegistry();
  const deps = { config, repos, adapters, workerId: 'w-test' };
  return { repos, user, project, deps };
}
function setupTwo(first: ConstructorParameters<typeof ScriptedAdapter>[1], second: ConstructorParameters<typeof ScriptedAdapter>[1], env: Record<string, string> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'll-worker-')); dirs.push(dataDir);
  const config = loadPlatformConfig({ NODE_ENV: 'test', DATA_DIR: dataDir, WORKER_HEARTBEAT_MS: '50', RUN_STALE_AFTER_MS: '1000', AGENT_PROVIDER: 'claude_code', AGENT_ENABLED_PROVIDERS: 'antigravity', ...env });
  const db = openDatabase(':memory:'); migrate(db);
  const repos = createRepositories(db);
  const user = repos.users.upsert('t:u', 'u@t', 'U');
  const project = repos.projects.create(user.id, 'P', '');
  const a = new ScriptedAdapter('claude_code', first); const b = new ScriptedAdapter('antigravity', second);
  return { repos, project, a, b, deps: { config, repos, adapters: new AdapterRegistry([a, b]), workerId: 'w-test' } };
}
const ok = { summary: 'ok', validation: { passed: true, checks: [{ name: 'c', passed: true }] } };

describe('relais entre agents (quota)', () => {
  const quota = async (): Promise<AgentOutcome> => ({ kind: 'failed', code: 'QUOTA_EXCEEDED', message: 'usage limit' });

  it('confie la tâche à l\'autre agent disponible, avec la consigne de relais, et enregistre le changement', async () => {
    const seen: (string | undefined)[] = [];
    const t = setupTwo(quota, async (req) => { seen.push(req.continuation?.previousAgent); return { kind: 'completed', result: ok }; });
    const r = t.repos.runs.enqueue({ projectId: t.project.id, step: 'analyse', provider: 'claude_code' });
    await tick(t.deps);
    expect(t.repos.runs.get(r.id)).toMatchObject({ state: 'reussie', provider: 'antigravity' });
    expect(seen).toEqual(['Scripted (tests)']);
    expect(t.repos.events.latest(r.id, 'run.provider_switched')?.payload).toMatchObject({ from: 'claude_code', to: 'antigravity', reason: 'usage limit' });
  });

  it('échoue avec le message de quota quand aucun autre agent n\'est disponible ou si le relais est désactivé', async () => {
    const t = setupTwo(quota, async () => ({ kind: 'completed', result: ok }), { AGENT_FALLBACK: '0' });
    const r = t.repos.runs.enqueue({ projectId: t.project.id, step: 'analyse', provider: 'claude_code' });
    await tick(t.deps);
    expect(t.repos.runs.get(r.id)).toMatchObject({ state: 'echouee', provider: 'claude_code' });
    expect(t.repos.runs.get(r.id)?.error).toContain('QUOTA_EXCEEDED');
    const alone = setupTwo(quota, quota, { AGENT_ENABLED_PROVIDERS: '' });
    const r2 = alone.repos.runs.enqueue({ projectId: alone.project.id, step: 'analyse', provider: 'claude_code' });
    await tick(alone.deps);
    expect(alone.repos.runs.get(r2.id)?.state).toBe('echouee');
  });

  it('ne boucle pas quand les deux agents sont à court de quota', async () => {
    const t = setupTwo(quota, quota);
    const r = t.repos.runs.enqueue({ projectId: t.project.id, step: 'analyse', provider: 'claude_code' });
    await tick(t.deps);
    expect(t.repos.runs.get(r.id)).toMatchObject({ state: 'echouee', provider: 'antigravity' });
    expect(t.repos.events.list(r.id).filter((e) => e.type === 'run.provider_switched')).toHaveLength(1);
  });

  it('ne relaie pas une autre erreur', async () => {
    const t = setupTwo(async () => ({ kind: 'failed', code: 'AGENT_ERROR', message: 'boum' }), async () => ({ kind: 'completed', result: ok }));
    const r = t.repos.runs.enqueue({ projectId: t.project.id, step: 'analyse', provider: 'claude_code' });
    await tick(t.deps);
    expect(t.repos.runs.get(r.id)).toMatchObject({ state: 'echouee', provider: 'claude_code' });
  });
});

describe('progression de la génération', () => {
  it('compte les modules déjà écrits, dans l\'ordre du plan', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'll-prog-')); dirs.push(dir);
    const plan = { modules: ['a', 'b', 'c'].map((id) => ({ id, title: `Module ${id}`, objective: '', prerequisites: [], sources: [], activities: [] })) };
    expect(await siteProgress(dir, plan)).toEqual({ done: 0, total: 3, current: 'Module a' });
    mkdirSync(join(dir, 'site', 'modules'), { recursive: true });
    writeFileSync(join(dir, 'site', 'modules', '01-a.json'), '{}'); writeFileSync(join(dir, 'site', 'modules', '02-b.json'), '{}');
    expect(await siteProgress(dir, plan)).toEqual({ done: 2, total: 3, current: 'Module c' });
    writeFileSync(join(dir, 'site', 'modules', '03-c.json'), '{}');
    expect(await siteProgress(dir, plan)).toEqual({ done: 3, total: 3, current: null });
    expect(await siteProgress(dir, null)).toBeNull();
    // Après le contrôle, la plateforme assemble les modules dans course.json et supprime modules/ : la progression ne retombe pas à 0.
    const assembled = mkdtempSync(join(tmpdir(), 'll-prog-')); dirs.push(assembled);
    mkdirSync(join(assembled, 'site'), { recursive: true });
    writeFileSync(join(assembled, 'site', 'course.json'), JSON.stringify({ modules: [{ id: 'a' }, { id: 'b' }] }));
    expect(await siteProgress(assembled, plan)).toEqual({ done: 2, total: 3, current: 'Module c' });
    writeFileSync(join(assembled, 'site', 'course.json'), '{ pas du json');
    expect(await siteProgress(assembled, plan)).toEqual({ done: 0, total: 3, current: 'Module a' });
  });
});

describe('progression pendant une génération', () => {
  it('publie un événement run.progress quand l\'agent écrit des modules', async () => {
    const t = setup(async (req) => {
      mkdirSync(join(req.workspaceDir, 'site', 'modules'), { recursive: true });
      writeFileSync(join(req.workspaceDir, 'site', 'modules', '01-m1.json'), '{}');
      await new Promise((r) => setTimeout(r, 300));
      return { kind: 'failed', code: 'X', message: 'arrêt du test' };
    });
    const plan = { modules: ['m1', 'm2'].map((id) => ({ id, title: `T-${id}`, objective: '', prerequisites: [], sources: [], activities: [] })) };
    t.repos.projects.setState(t.project.id, 'plan_a_valider');
    const r = t.repos.runs.enqueue({ projectId: t.project.id, step: 'generation', provider: 'codex', input: { approvedPlan: plan } });
    await tick(t.deps);
    expect(t.repos.events.latest(r.id, 'run.progress')?.payload).toEqual({ done: 1, total: 2, current: 'T-m2' });
  });
});

describe('worker', () => {
  it('échoue explicitement une tâche dont le connecteur n\'est pas configuré (aucun faux succès)', async () => {
    const { repos, project, deps, user } = setup();
    const r = repos.runs.enqueue({ projectId: project.id, step: 'analyse', provider: 'codex' });
    expect(await tick(deps)).toBe('processed');
    const after = repos.runs.get(r.id)!;
    expect(after.state).toBe('echouee');
    expect(after.error).toContain('Connecteur non configuré');
    expect(repos.projects.get(user.id, project.id)?.state).toBe('erreur');
  });

  it('réussit avec un résultat conforme, journalise les événements agent', async () => {
    const { repos, project, deps, user } = setup(async (_req, sink): Promise<AgentOutcome> => {
      await sink.recordSession('sess-1');
      await sink.emit({ type: 'plan.proposed', payload: { plan: { modules: [{ id: 'm1', title: 'Intro', objective: '', prerequisites: [], sources: [], activities: [] }] }, rationale: '' } });
      return { kind: 'completed', result: ok };
    });
    const r = repos.runs.enqueue({ projectId: project.id, step: 'plan', provider: 'codex' });
    await tick(deps);
    expect(repos.runs.get(r.id)).toMatchObject({ state: 'reussie', externalSessionId: 'sess-1' });
    expect(repos.plans.latest(project.id)).toMatchObject({ author: 'agent', status: 'propose' });
    expect(repos.projects.get(user.id, project.id)?.state).toBe('plan_a_valider');
    expect(repos.events.list(r.id).map((e) => e.type)).toEqual(['run.queued', 'run.started', 'run.skill_checked', 'plan.proposed', 'run.succeeded']);
  });

  it('un processus terminé sans résultat conforme n\'est pas un succès', async () => {
    const { repos, project, deps } = setup(async () => ({ kind: 'completed', result: { summary: 'fini' } }));
    const r = repos.runs.enqueue({ projectId: project.id, step: 'analyse', provider: 'codex' });
    await tick(deps);
    expect(repos.runs.get(r.id)?.state).toBe('echouee');
    expect(repos.runs.get(r.id)?.error).toContain('CONTRACT_VIOLATION');
  });

  it('attente utilisateur après une question', async () => {
    const { repos, project, deps } = setup(async (_r, sink) => {
      await sink.emit({ type: 'question.requested', payload: { questionId: 'q', kind: 'texte_libre', prompt: 'Objectif ?', options: [] } });
      return { kind: 'awaiting_user' };
    });
    const r = repos.runs.enqueue({ projectId: project.id, step: 'analyse', provider: 'codex' });
    await tick(deps);
    expect(repos.runs.get(r.id)?.state).toBe('attente_utilisateur');
    expect(repos.questions.list(project.id)).toHaveLength(1);
  });

  it('exception de l\'adaptateur : échec explicite', async () => {
    const { repos, project, deps } = setup(async () => { throw new Error('boum'); });
    const r = repos.runs.enqueue({ projectId: project.id, step: 'analyse', provider: 'codex' });
    await tick(deps);
    expect(repos.runs.get(r.id)).toMatchObject({ state: 'echouee' });
    expect(repos.runs.get(r.id)?.error).toContain('boum');
  });

  it('annulation demandée pendant l\'exécution', async () => {
    let adapterRef!: ScriptedAdapter;
    const { repos, project, deps } = setup(async (req) => {
      await new Promise<void>((resolve) => req.signal.addEventListener('abort', () => resolve()));
      return { kind: 'completed', result: ok };
    });
    adapterRef = deps.adapters.get('codex') as ScriptedAdapter;
    const r = repos.runs.enqueue({ projectId: project.id, step: 'analyse', provider: 'codex' });
    const pending = tick(deps);
    await new Promise((res) => setTimeout(res, 30));
    repos.runs.cancel(r.id);
    await pending;
    expect(repos.runs.get(r.id)?.state).toBe('annulee');
    expect(adapterRef.cancelled).toContain(r.id);
  });

  it('au redémarrage, une tâche active orpheline est détectée puis déclarée échouée', async () => {
    const { repos, project, deps } = setup(async () => ({ kind: 'completed', result: ok }));
    const r = repos.runs.enqueue({ projectId: project.id, step: 'analyse', provider: 'codex' });
    repos.runs.claimNext('ancien-worker'); // le worker « meurt » ici
    repos.db.prepare(`UPDATE runs SET heartbeat_at = ? WHERE id = ?`).run(new Date(Date.now() - 5000).toISOString(), r.id);
    await tick(deps);
    expect(repos.runs.get(r.id)?.state).toBe('echouee');
    expect(repos.runs.get(r.id)?.error).toContain('RUN_INTERRUPTED');
  });
});

describe('skill de l\'agent', () => {
  it('échoue explicitement si le skill est absent et sans source de téléchargement', async () => {
    const { repos, project, deps } = setup(async () => ({ kind: 'completed', result: ok }));
    (deps.adapters.get('codex') as ScriptedAdapter).skillPresent = false;
    deps.config.skill.source = null;
    const r = repos.runs.enqueue({ projectId: project.id, step: 'analyse', provider: 'codex' });
    await tick(deps);
    expect(repos.runs.get(r.id)?.state).toBe('echouee');
    expect(repos.runs.get(r.id)?.error).toContain('SKILL_UNAVAILABLE');
  });

  it('vérifie toujours le skill et le télécharge s\'il manque', async () => {
    const { repos, project, deps } = setup(async () => ({ kind: 'completed', result: ok }));
    const a = deps.adapters.get('codex') as ScriptedAdapter;
    a.skillPresent = false;
    deps.config.skill.source = 'https://exemple.invalid/skill';
    const r = repos.runs.enqueue({ projectId: project.id, step: 'analyse', provider: 'codex' });
    await tick(deps);
    expect(a.skillChecks).toEqual(['build-learning-sites']);
    expect(repos.runs.get(r.id)?.state).toBe('reussie');
  });
});

describe('reprise après réponses', () => {
  it('remet la tâche en file quand toutes les questions sont répondues, puis la reprend avec les réponses', async () => {
    let resumed: unknown = null;
    const { repos, project, deps, user } = setup(async (_r, sink) => {
      await sink.emit({ type: 'question.requested', payload: { questionId: 'q1', kind: 'texte_libre', prompt: 'Objectif ?', options: [] } });
      return { kind: 'awaiting_user' };
    });
    const adapter = deps.adapters.get('codex') as ScriptedAdapter;
    const r = repos.runs.enqueue({ projectId: project.id, step: 'analyse', provider: 'codex' });
    await tick(deps);
    expect(repos.runs.get(r.id)?.state).toBe('attente_utilisateur');
    expect(repos.runs.requestResume(r.id)).toBeUndefined(); // question sans réponse
    repos.questions.answer(project.id, 'q1', 'Réussir le partiel');
    expect(repos.runs.requestResume(r.id)).toMatchObject({ state: 'en_attente', resumeCount: 1 });
    adapter.resume = async (req) => { resumed = (req as any).newAnswers; return { kind: 'completed', result: ok }; };
    await tick(deps);
    expect(resumed).toEqual([{ questionId: 'q1', answer: 'Réussir le partiel' }]);
    expect(repos.runs.get(r.id)?.state).toBe('reussie');
    expect(repos.projects.get(user.id, project.id)?.state).toBe('plan_a_valider');
  });
});

describe('connecteur Claude Code (binaire simulé) de bout en bout', () => {
  it('analyse → question → réponse → reprise → succès', async () => {
    const { chmodSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { ClaudeCodeAdapter } = await import('@learning-labs/agent-adapters');
    const { FAKE_CLAUDE_SCRIPT } = await import('@learning-labs/agent-adapters/testing');
    const root = mkdtempSync(join(tmpdir(), 'll-e2e-')); dirs.push(root);
    const bin = join(root, 'claude'); writeFileSync(bin, FAKE_CLAUDE_SCRIPT); chmodSync(bin, 0o755);
    mkdirSync(join(root, 'home'));
    const config = loadPlatformConfig({ NODE_ENV: 'test', DATA_DIR: root, AGENT_PROVIDER: 'claude_code', CLAUDE_BIN: bin, WORKER_HEARTBEAT_MS: '100', RUN_STALE_AFTER_MS: '5000' });
    const db = openDatabase(':memory:'); migrate(db);
    const repos = createRepositories(db);
    const user = repos.users.upsert('t:u', 'u@t', 'U');
    const project = repos.projects.create(user.id, 'P', '');
    const scenario = { FAKE_SCENARIO: 'question', HOME: join(root, 'home') };
    const adapter = new ClaudeCodeAdapter(config, { allowRoot: true, extraEnv: scenario, pollMs: 50 });
    const deps = { config, repos, adapters: new AdapterRegistry([adapter]), workerId: 'w' };
    // le faux binaire a besoin d'un skill « présent » : on le pré-installe dans le HOME simulé
    mkdirSync(join(root, 'home/.claude/skills/build-learning-sites'), { recursive: true });
    writeFileSync(join(root, 'home/.claude/skills/build-learning-sites/SKILL.md'), '# skill');
    process.env.HOME = join(root, 'home');

    const r = repos.runs.enqueue({ projectId: project.id, step: 'analyse', provider: 'claude_code' });
    await tick(deps);
    expect(repos.runs.get(r.id)).toMatchObject({ state: 'attente_utilisateur', externalSessionId: 'sess-42' });
    expect(repos.questions.list(project.id)).toHaveLength(1);

    repos.questions.answer(project.id, 'q1', 'Réussir');
    repos.runs.requestResume(r.id);
    (adapter as unknown as { opts: { extraEnv: Record<string, string> } }).opts.extraEnv.FAKE_SCENARIO = 'complete';
    await tick(deps);
    expect(repos.runs.get(r.id)?.state).toBe('reussie');
    expect(repos.projects.get(user.id, project.id)?.state).toBe('plan_a_valider');
    expect(repos.events.list(r.id).map((e) => e.type)).toEqual(expect.arrayContaining(['run.skill_checked', 'question.requested', 'run.awaiting_user', 'run.resumed', 'run.succeeded']));
  });
});
