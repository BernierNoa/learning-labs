import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadPlatformConfig, runResultSchema, type AgentEvent } from '@learning-labs/contracts';
import { FAKE_CLAUDE_SCRIPT as FAKE } from '../src/testing';
import { ClaudeCodeAdapter, buildPrompt, lookupUser, normalizeResult, type AgentEventSink, type AgentStartRequest } from '../src';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'll-cc-')); dirs.push(d); return d; };
afterEach(() => { vi.unstubAllEnvs(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });


function setup(extra: Record<string, string> = {}, env: Record<string, string> = {}) {
  const root = tmp();
  const bin = join(root, 'claude');
  writeFileSync(bin, FAKE); chmodSync(bin, 0o755);
  const cfg = loadPlatformConfig({ NODE_ENV: 'test', DATA_DIR: root, AGENT_PROVIDER: 'claude_code', CLAUDE_BIN: bin, ...env });
  const adapter = new ClaudeCodeAdapter(cfg, { allowRoot: true, extraEnv: extra, pollMs: 50 });
  const workspaceDir = join(root, 'ws'); mkdirSync(workspaceDir);
  const src = join(root, 'cours.md'); writeFileSync(src, '# Cours');
  const events: AgentEvent[] = []; const sessions: string[] = [];
  const sink: AgentEventSink = { emit: (e) => { events.push(e); }, recordSession: (s) => { sessions.push(s); } };
  const ac = new AbortController();
  const req: AgentStartRequest = {
    runId: 'r1', step: 'analyse', workspaceDir, guide: { version: 'v1', digest: null }, signal: ac.signal,
    context: { projectId: 'p', projectName: 'P', profile: {} as never, documents: [], answeredQuestions: [], currentPlan: null },
    documentFiles: [{ id: 'abcdef12-0000', originalName: '../cours.md', sourcePath: src }],
  };
  return { adapter, req, sink, events, sessions, ac, workspaceDir, root };
}

describe('ClaudeCodeAdapter', () => {
  it('est indisponible tant que AGENT_PROVIDER n\'est pas claude_code', async () => {
    const cfg = loadPlatformConfig({ NODE_ENV: 'test' });
    expect((await new ClaudeCodeAdapter(cfg).checkAvailability())).toMatchObject({ available: false, reason: 'Connecteur non configuré' });
  });

  it('détecte l\'absence de connexion et la connexion valide', async () => {
    expect(await setup({ FAKE_LOGGED_IN: '0' }).adapter.checkAvailability()).toMatchObject({ available: false, reason: expect.stringContaining('claude login') });
    expect(await setup().adapter.checkAvailability()).toMatchObject({ available: true, reason: null });
  });

  it('refuse de lancer un agent en root sans utilisateur dédié', async () => {
    const root = tmp();
    const cfg = loadPlatformConfig({ NODE_ENV: 'test', AGENT_PROVIDER: 'claude_code', CLAUDE_BIN: join(root, 'x') });
    if (process.getuid?.() === 0) {
      const res = await new ClaudeCodeAdapter(cfg).checkAvailability();
      expect(res.available).toBe(false);
      expect(res.reason).toContain('AGENT_RUN_AS_USER');
    }
    const bad = loadPlatformConfig({ NODE_ENV: 'test', AGENT_PROVIDER: 'claude_code', AGENT_RUN_AS_USER: 'root' });
    expect((await new ClaudeCodeAdapter(bad).checkAvailability()).reason).toContain('root');
  });

  it('exécute, enregistre la session, copie les sources et renvoie le résultat', async () => {
    const t = setup({ FAKE_SCENARIO: 'complete' });
    const out = await t.adapter.start(t.req, t.sink);
    expect(out).toMatchObject({ kind: 'completed', result: { summary: 'analyse faite' } });
    expect(t.sessions).toContain('sess-42');
    expect(existsSync(join(t.workspaceDir, 'sources', 'abcdef12-cours.md'))).toBe(true); // nom d'origine assaini
    const args = JSON.parse(readFileSync(join(t.workspaceDir, 'args.txt'), 'utf8')) as string[];
    expect(args).toContain('--allowedTools');
    expect(args.join(' ')).not.toContain('Bash');
    expect(args).not.toContain('--dangerously-skip-permissions');
  });

  it('transforme une question en événement puis attend l\'utilisateur', async () => {
    const t = setup({ FAKE_SCENARIO: 'question' });
    expect(await t.adapter.start(t.req, t.sink)).toEqual({ kind: 'awaiting_user' });
    expect(t.events.map((e) => e.type)).toEqual(['question.requested']);
  });

  it('reprend la session avec les réponses', async () => {
    const t = setup({ FAKE_SCENARIO: 'complete' });
    const out = await t.adapter.resume({ ...t.req, externalSessionId: 'sess-42', newAnswers: [{ questionId: 'q1', answer: 'x' }] }, t.sink);
    expect(out.kind).toBe('completed');
    expect(JSON.parse(readFileSync(join(t.workspaceDir, 'args.txt'), 'utf8'))).toEqual(expect.arrayContaining(['--resume', 'sess-42']));
    expect(JSON.parse(readFileSync(join(t.workspaceDir, 'context.json'), 'utf8')).newAnswers).toHaveLength(1);
  });

  it('rejette un événement hors contrat, un code de sortie non nul et l\'absence de résultat', async () => {
    const bad = setup({ FAKE_SCENARIO: 'bad-event' });
    expect(await bad.adapter.start(bad.req, bad.sink)).toMatchObject({ kind: 'failed', code: 'PROTOCOL_ERROR' });
    const fail = setup({ FAKE_SCENARIO: 'fail' });
    expect(await fail.adapter.start(fail.req, fail.sink)).toMatchObject({ kind: 'failed', code: 'AGENT_ERROR', message: 'boum' });
    const none = setup({ FAKE_SCENARIO: 'nothing' });
    expect(await none.adapter.start(none.req, none.sink)).toMatchObject({ kind: 'failed', code: 'NO_RESULT' });
  });

function seedMinimalSkill(root: string) {
  const home = join(root, 'home');
  const starter = join(home, '.claude', 'skills', 'build-learning-sites', 'assets', 'starter');
  mkdirSync(starter, { recursive: true });
  writeFileSync(join(starter, 'index.html'), '<!doctype html><title>x</title>');
  writeFileSync(join(starter, 'course.json'), '{"title":"T","modules":[]}');
  vi.stubEnv('HOME', home);
}

  it('indexe les modules de la version précédente sans les dupliquer dans le contexte', async () => {
    const t = setup({ FAKE_SCENARIO: 'complete' });
    seedMinimalSkill(t.root);
    const module = {
      moduleId: 'm1', lessons: [{ title: 'Leçon', paragraphs: ['Exemple'] }], activities: [], recap: 'Synthèse',
    };
    await t.adapter.start({
      ...t.req, step: 'generation', context: {
        ...t.req.context,
        previousCourse: { title: 'Cours', introduction: 'Introduction', theme: 'sauge', modules: [module] },
      },
    }, t.sink);
    const readJson = (path: string) => JSON.parse(readFileSync(join(t.workspaceDir, path), 'utf8'));
    const context = readJson('context.json');
    expect(context.context.previousCourse).toBeUndefined();
    expect(readJson(context.previousCourseFile).modules).toEqual([{ moduleId: 'm1', file: 'previous-modules/1.json' }]);
    expect(readJson('previous-modules/1.json')).toEqual(module);
  });

  it('récupère le résultat écrit avant la limite de quota lors de la génération', async () => {
    const t = setup({ FAKE_SCENARIO: 'quota' });
    seedMinimalSkill(t.root);
    expect(await t.adapter.start({ ...t.req, step: 'generation' }, t.sink)).toMatchObject({ kind: 'completed' });
    expect(await t.adapter.start(t.req, t.sink)).toMatchObject({ kind: 'failed', code: 'QUOTA_EXCEEDED' });
    const empty = setup({ FAKE_SCENARIO: 'quota-nothing' });
    seedMinimalSkill(empty.root);
    expect(await empty.adapter.start({ ...empty.req, step: 'generation' }, empty.sink)).toMatchObject({ kind: 'failed', code: 'QUOTA_EXCEEDED' });
    expect(await setup({ FAKE_SCENARIO: 'fail' }).adapter.start(t.req, t.sink)).toMatchObject({ kind: 'failed', code: 'AGENT_ERROR' });
  });

  it('relance une fois dans la même session quand l\'agent oublie d\'écrire result.json', async () => {
    const t = setup({ FAKE_SCENARIO: 'forgot-once' });
    expect(await t.adapter.start(t.req, t.sink)).toMatchObject({ kind: 'completed', result: { summary: 'analyse faite' } });
    expect(readFileSync(join(t.workspaceDir, 'args.txt'), 'utf8')).toContain('--resume');
    expect(await setup({ FAKE_SCENARIO: 'nothing' }).adapter.start(t.req, t.sink)).toMatchObject({ kind: 'failed', code: 'NO_RESULT' });
  });

  it('relance l\'agent quand une ligne d\'événement est invalide et prend la correction ajoutée à la fin', async () => {
    const t = setup({ FAKE_SCENARIO: 'bad-json-once' });
    expect(await t.adapter.start(t.req, t.sink)).toMatchObject({ kind: 'awaiting_user' });
    expect(readFileSync(join(t.workspaceDir, 'args.txt'), 'utf8')).toContain('--resume');
    expect(t.events.map((e) => e.type)).toEqual(['question.requested']);
    expect(buildPrompt({ step: 'plan', guide: { version: null, digest: null } }, false)).toContain('UNE seule ligne');
  });

  it('relance une fois quand result.json ne respecte pas le contrat (résumé trop long)', async () => {
    const t = setup({ FAKE_SCENARIO: 'long-summary-once' });
    expect(await t.adapter.start(t.req, t.sink)).toMatchObject({ kind: 'completed', result: { summary: 'court' } });
    expect(readFileSync(join(t.workspaceDir, 'args.txt'), 'utf8')).toContain('--resume');
    expect(buildPrompt({ step: 'analyse', guide: { version: null, digest: null } }, false)).toContain('3000 caractères');
  });

  describe('contrôle de chaque sortie (génération de site)', () => {
    /** Faux skill : starter minimal et validateur qui refuse un theme.css contenant « BAD ». */
    function siteSetup(scenario: string) {
      const t = setup({ FAKE_SCENARIO: scenario });
      const skill = join(t.root, 'home', '.claude', 'skills', 'build-learning-sites');
      mkdirSync(join(skill, 'assets', 'starter'), { recursive: true }); mkdirSync(join(skill, 'scripts'), { recursive: true });
      writeFileSync(join(skill, 'SKILL.md'), '# skill');
      writeFileSync(join(skill, 'assets', 'starter', 'index.html'), '<!doctype html><title>x</title>');
      writeFileSync(join(skill, 'assets', 'starter', 'course.json'), '{"title":"T","modules":[]}');
      writeFileSync(join(skill, 'scripts', 'validate_course.py'), [
        'import json, sys, pathlib',
        "css = pathlib.Path(sys.argv[1]).parent / 'theme.css'",
        "bad = css.exists() and 'BAD' in css.read_text()",
        "print(json.dumps({'errors': ['theme.css : BAD']}) if bad else '{}'); sys.exit(1 if bad else 0)", ''].join('\n'));
      vi.stubEnv('HOME', join(t.root, 'home'));
      const plan = { modules: [{ id: 'm1', title: 'M1', objective: '', prerequisites: [], sources: [], activities: [] }] };
      return { ...t, req: { ...t.req, step: 'generation' as const, context: { ...t.req.context, currentPlan: plan } } };
    }
    const passes = (dir: string) => Number(readFileSync(join(dir, 'n.txt'), 'utf8'));

    it('répare le site puis accepte un résultat dont les checks sont des phrases (cas réel agy)', async () => {
      const t = siteSetup('site-flow');
      expect(await t.adapter.start(t.req, t.sink)).toMatchObject({ kind: 'completed', result: { validation: { checks: [{ name: 'contrôle a', passed: true }, { name: 'contrôle b', passed: true }] } } });
      expect(passes(t.workspaceDir)).toBe(2);
    });

    it('revérifie le contrat APRÈS la réparation du site (résumé trop long corrigé à la passe suivante)', async () => {
      const t = siteSetup('site-flow-long');
      expect(await t.adapter.start(t.req, t.sink)).toMatchObject({ kind: 'completed', result: { summary: 'site' } });
      expect(passes(t.workspaceDir)).toBe(3);
    });

    it('échoue avec le défaut constaté quand le site reste refusé après les corrections permises', async () => {
      const t = siteSetup('site-flow');
      writeFileSync(join(t.root, 'home', '.claude', 'skills', 'build-learning-sites', 'scripts', 'validate_course.py'), 'import json; print(json.dumps({"errors": ["toujours refusé"]})); raise SystemExit(1)\n');
      expect(await t.adapter.start(t.req, t.sink)).toMatchObject({ kind: 'failed', code: 'INVALID_SITE', message: expect.stringContaining('après 2 correction(s) : toujours refusé') });
      expect(passes(t.workspaceDir)).toBe(3);
    });
  });

  it('normalise les checks en phrases sans masquer un résultat réellement invalide', () => {
    expect(normalizeResult({ validation: { passed: true, checks: ['a', { name: 'b', passed: false }] } })).toEqual({ validation: { passed: true, checks: [{ name: 'a', passed: true }, { name: 'b', passed: false }] } });
    expect(runResultSchema.safeParse(normalizeResult({ summary: 's', validation: { passed: false, checks: ['a'] } })).success).toBe(false);
    expect(normalizeResult(null)).toBeNull();
    expect(normalizeResult({ summary: 's' })).toEqual({ summary: 's' });
  });

  it('donne à l\'agent le chemin exact de chaque document dans context.json', async () => {
    const t = setup({ FAKE_SCENARIO: 'complete' });
    t.req.context.documents = [{ id: 'abcdef12-0000', originalName: '../cours.md', type: 'md', sha256: 'x' }, { id: 'zzzzzzzz-1', originalName: 'absent.md', type: 'md', sha256: 'y' }];
    await t.adapter.start(t.req, t.sink);
    const ctx = JSON.parse(readFileSync(join(t.workspaceDir, 'context.json'), 'utf8'));
    expect(ctx.context.documents[0].file).toBe('sources/abcdef12-cours.md');
    expect(existsSync(join(t.workspaceDir, ctx.context.documents[0].file))).toBe(true);
    expect(ctx.context.documents[1].file).toBeNull();
    expect(buildPrompt({ step: 'analyse', guide: { version: null, digest: null } }, false)).toContain('chemin exact');
  });

  it('ajoute la consigne de relais au prompt', () => {
    expect(buildPrompt({ step: 'generation', guide: { version: null, digest: null }, continuation: { previousAgent: 'Claude Code' } }, false)).toContain('RELAIS');
    expect(buildPrompt({ step: 'generation', guide: { version: null, digest: null } }, false)).not.toContain('RELAIS');
  });

  it('refuse explicitement une étape non prise en charge, sans lancer l\'agent', async () => {
    const t = setup({ FAKE_SCENARIO: 'complete' });
    expect(await t.adapter.start({ ...t.req, step: 'verification' }, t.sink)).toMatchObject({ kind: 'failed', code: 'STEP_NOT_SUPPORTED' });
    expect(existsSync(join(t.workspaceDir, 'args.txt'))).toBe(false);
  });

  it('interrompt l\'agent à l\'annulation', async () => {
    const t = setup({ FAKE_SCENARIO: 'hang' });
    const p = t.adapter.start(t.req, t.sink);
    setTimeout(() => t.ac.abort(), 300);
    expect(await p).toMatchObject({ kind: 'failed', code: 'CANCELLED' });
  });

  it('arrête l\'agent au délai maximal', async () => {
    const t = setup({ FAKE_SCENARIO: 'hang' }, { AGENT_TIMEOUT_MS: '1000' });
    expect(await t.adapter.start(t.req, t.sink)).toMatchObject({ kind: 'failed', code: 'TIMEOUT' });
  });

  it('ensureSkill : présent = rien à télécharger ; absent sans source = signalé', async () => {
    const t = setup({ HOME: '/nope' });
    const home = tmp();
    mkdirSync(join(home, '.claude/skills/build-learning-sites'), { recursive: true });
    writeFileSync(join(home, '.claude/skills/build-learning-sites/SKILL.md'), '# skill');
    const withSkill = new ClaudeCodeAdapter(loadPlatformConfig({ NODE_ENV: 'test', AGENT_PROVIDER: 'claude_code' }), { allowRoot: true });
    const prev = process.env.HOME; process.env.HOME = home;
    try {
      expect(await withSkill.ensureSkill({ skillName: 'build-learning-sites', source: null, workspaceDir: t.workspaceDir, signal: t.ac.signal })).toEqual({ present: true, installed: false });
      expect(await withSkill.ensureSkill({ skillName: 'autre-skill', source: null, workspaceDir: t.workspaceDir, signal: t.ac.signal })).toMatchObject({ present: false, installed: false });
    } finally { process.env.HOME = prev; }
  });
});

describe('utilitaires', () => {
  it('lookupUser lit /etc/passwd sans shell et refuse les noms invalides', async () => {
    const f = join(tmp(), 'passwd');
    writeFileSync(f, 'root:x:0:0::/root:/bin/bash\nalice:x:1001:1001::/home/alice:/bin/bash\n');
    expect(await lookupUser('alice', f)).toEqual({ name: 'alice', uid: 1001, gid: 1001, home: '/home/alice' });
    expect(await lookupUser('inconnu', f)).toBeNull();
    expect(await lookupUser('alice; rm -rf /', f)).toBeNull();
  });
  it('le prompt cite le skill, le guide et interdit les questions en conversation', () => {
    const p = buildPrompt({ step: 'analyse', guide: { version: 'v1', digest: 'abc' } }, false);
    expect(p).toContain('build-learning-sites'); expect(p).toContain('empreinte abc'); expect(p).toContain('Ne pose JAMAIS de question');
  });
});

describe('normalizeEvent', () => {
  it('ramène un événement sans enveloppe payload au format attendu', async () => {
    const { normalizeEvent } = await import('../src');
    expect(normalizeEvent({ type: 'plan.proposed', plan: { modules: [] }, rationale: 'x' })).toEqual({ type: 'plan.proposed', payload: { plan: { modules: [] }, rationale: 'x' } });
    const full = { type: 'run.failed', payload: { code: 'a', message: 'b' } };
    expect(normalizeEvent(full)).toBe(full);
  });
});

describe('consigne', () => {
  it('liste les valeurs autorisées du contrat (types d\'activité, genres de question)', () => {
    const p = buildPrompt({ step: 'plan', guide: { version: null, digest: null } }, false);
    for (const v of ['lecture', 'exercice', 'quiz', 'experience', 'projet', 'choix_unique', 'choix_multiple', 'texte_libre']) expect(p).toContain(v);
    expect(p).toContain('"payload"');
    expect(p).not.toContain('quiz_series');
    const resumed = buildPrompt({ step: 'plan', guide: { version: null, digest: null } }, true);
    expect(resumed.length).toBeLessThan(p.length / 3);
    expect(resumed).toContain('newAnswers');
  });
});
