import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadPlatformConfig, ConfigError, type PlanContent } from '@learning-labs/contracts';
import { AdapterRegistry } from '@learning-labs/agent-adapters';
import { ScriptedAdapter } from '@learning-labs/agent-adapters/testing';
import { tick } from '../../worker/src/worker';
import { makeApp, multipart, PROXY_SECRET } from './helpers';

let current: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await current?.close(); current = undefined; });
const setup = async (env: Record<string, string> = {}, adapters?: AdapterRegistry) => (current = await makeApp(env, adapters));

const createProject = async (app: any, headers: Record<string, string> = {}) =>
  (await app.inject({ method: 'POST', url: '/api/projects', headers, payload: { name: 'Probas', description: 'Cours' } })).json().project;

describe('projets et profil (persistance)', () => {
  it('crée, lit, modifie, archive', async () => {
    const { app } = await setup();
    const p = await createProject(app);
    expect(p.state).toBe('brouillon');
    const patched = await app.inject({ method: 'PATCH', url: `/api/projects/${p.id}`, payload: { name: 'Probas 2' } });
    expect(patched.json().project.name).toBe('Probas 2');
    const list = await app.inject({ method: 'GET', url: '/api/projects' });
    expect(list.json().projects).toHaveLength(1);
    const arch = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/archive` });
    expect(arch.json().project.state).toBe('archive');
    expect((await app.inject({ method: 'GET', url: '/api/projects' })).json().projects).toHaveLength(0);
  });

  it('refuse un nom vide', async () => {
    const { app } = await setup();
    const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '  ' } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('enregistre le profil en brouillon et le retrouve', async () => {
    const { app } = await setup();
    const p = await createProject(app);
    const res = await app.inject({ method: 'PATCH', url: `/api/projects/${p.id}/profile`, payload: { objective: 'Partiel', density: 'concis', deadline: '2026-12-01', progressionMode: 'libre' } });
    expect(res.statusCode).toBe(200);
    const got = (await app.inject({ method: 'GET', url: `/api/projects/${p.id}/profile` })).json();
    expect(got.profile).toMatchObject({ objective: 'Partiel', density: 'concis', deadline: '2026-12-01', progressionMode: 'libre' });
    const bad = await app.inject({ method: 'PATCH', url: `/api/projects/${p.id}/profile`, payload: { density: 'énorme' } });
    expect(bad.statusCode).toBe(400);
  });
});

describe('accès entre utilisateurs (mode proxy)', () => {
  const env = { AUTH_MODE: 'proxy', PROXY_SHARED_SECRET: PROXY_SECRET };
  const as = (email: string) => ({ 'x-proxy-secret': PROXY_SECRET, 'x-forwarded-email': email });

  it('isole les projets par utilisateur', async () => {
    const { app } = await setup(env);
    const p = await createProject(app, as('alice@test.io'));
    for (const [method, url] of [['GET', `/api/projects/${p.id}`], ['GET', `/api/projects/${p.id}/documents`], ['GET', `/api/projects/${p.id}/plan`], ['POST', `/api/projects/${p.id}/archive`]] as const) {
      const res = await app.inject({ method, url, headers: as('bob@test.io') });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
    expect((await app.inject({ method: 'GET', url: '/api/projects', headers: as('bob@test.io') })).json().projects).toHaveLength(0);
    expect((await app.inject({ method: 'GET', url: `/api/projects/${p.id}`, headers: as('alice@test.io') })).statusCode).toBe(200);
  });

  it('un en-tête d\'identité seul (sans secret du proxy) ne suffit pas', async () => {
    const { app } = await setup(env);
    const res = await app.inject({ method: 'GET', url: '/api/projects', headers: { 'x-forwarded-email': 'alice@test.io' } });
    expect(res.statusCode).toBe(401);
    const wrong = await app.inject({ method: 'GET', url: '/api/projects', headers: { 'x-proxy-secret': 'faux', 'x-forwarded-email': 'alice@test.io' } });
    expect(wrong.statusCode).toBe(401);
  });

  it('en mode dev, les en-têtes d\'identité sont ignorés', async () => {
    const { app } = await setup();
    const p = await createProject(app);
    const res = await app.inject({ method: 'GET', url: `/api/projects/${p.id}`, headers: { 'x-forwarded-email': 'intrus@test.io' } });
    expect(res.statusCode).toBe(200);
  });

  it('rejette une origine non autorisée sur une écriture', async () => {
    const { app } = await setup();
    const res = await app.inject({ method: 'POST', url: '/api/projects', headers: { origin: 'https://evil.example' }, payload: { name: 'x' } });
    expect(res.statusCode).toBe(403);
  });
});

describe('configuration d\'authentification', () => {
  it('refuse le démarrage en production avec l\'identité locale', () => {
    expect(() => loadPlatformConfig({ NODE_ENV: 'production', AUTH_MODE: 'dev' })).toThrow(ConfigError);
  });
  it('refuse le mode proxy sans secret', () => {
    expect(() => loadPlatformConfig({ NODE_ENV: 'production', AUTH_MODE: 'proxy' })).toThrow(/PROXY_SHARED_SECRET/);
  });
  it('accepte production + proxy + secret', () => {
    expect(loadPlatformConfig({ NODE_ENV: 'production', AUTH_MODE: 'proxy', PROXY_SHARED_SECRET: PROXY_SECRET }).auth.mode).toBe('proxy');
  });
});

describe('documents', () => {
  const upload = (app: any, id: string, name: string, content: Buffer | string) => {
    const m = multipart(name, content);
    return app.inject({ method: 'POST', url: `/api/projects/${id}/documents`, payload: m.payload, headers: m.headers });
  };

  it('accepte Markdown, texte et PDF ; hash SHA-256 ; aucun chemin exposé', async () => {
    const { app, dataDir } = await setup();
    const p = await createProject(app);
    const md = await upload(app, p.id, 'cours.md', '# Titre\nContenu');
    expect(md.statusCode).toBe(201);
    const doc = md.json().document;
    expect(doc).toMatchObject({ type: 'markdown', originalName: 'cours.md', analysisState: 'en_attente', sizeBytes: 15 });
    expect(doc.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(md.json())).not.toMatch(/storage|\.bin|documents\//);
    expect((await upload(app, p.id, 'notes.txt', 'bonjour')).statusCode).toBe(201);
    expect((await upload(app, p.id, 'doc.pdf', '%PDF-1.4\n%%EOF')).statusCode).toBe(201);
    const list = (await app.inject({ method: 'GET', url: `/api/projects/${p.id}/documents` })).json().documents;
    expect(list).toHaveLength(3);
    expect((await app.inject({ method: 'GET', url: '/api/projects' })).json().projects[0].documentCount).toBe(3);
    // nom interne généré, sans le nom d'origine
    const files = readdirSync(join(dataDir, 'documents', p.id));
    expect(files).toHaveLength(3);
    expect(files.every((f) => /^[0-9a-f-]{36}\.bin$/.test(f))).toBe(true);
  });

  it('refuse les types et contenus invalides', async () => {
    const { app } = await setup();
    const p = await createProject(app);
    expect((await upload(app, p.id, 'virus.exe', 'MZ')).statusCode).toBe(415);
    expect((await upload(app, p.id, 'faux.pdf', 'pas un pdf')).statusCode).toBe(415);
    expect((await upload(app, p.id, 'bin.txt', Buffer.from([1, 2, 0, 3]))).statusCode).toBe(415);
    expect((await upload(app, p.id, 'latin1.txt', Buffer.from([0xe9, 0xe9, 0xff]))).statusCode).toBe(415);
    expect((await upload(app, p.id, 'vide.md', '')).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/projects/${p.id}/documents` })).json().documents).toHaveLength(0);
  });

  it('refuse les fichiers trop gros sans rien laisser sur disque', async () => {
    const { app, dataDir } = await setup({ MAX_UPLOAD_BYTES: '1024' });
    const p = await createProject(app);
    const res = await upload(app, p.id, 'gros.txt', 'a'.repeat(5000));
    expect(res.statusCode).toBe(413);
    expect(res.json().error.code).toBe('FILE_TOO_LARGE');
    const docs = join(dataDir, 'documents', p.id);
    expect(existsSync(docs) ? readdirSync(docs) : []).toHaveLength(0);
    expect(existsSync(join(dataDir, 'tmp')) ? readdirSync(join(dataDir, 'tmp')) : []).toHaveLength(0);
  });

  it('refuse les doublons et applique la limite par projet', async () => {
    const { app } = await setup({ MAX_DOCUMENTS_PER_PROJECT: '1' });
    const p = await createProject(app);
    expect((await upload(app, p.id, 'a.txt', 'un')).statusCode).toBe(201);
    expect((await upload(app, p.id, 'b.txt', 'deux')).json().error.code).toBe('TOO_MANY_DOCUMENTS');
  });

  it('neutralise un nom de fichier malveillant et supprime fichier + ligne', async () => {
    const { app, dataDir } = await setup();
    const p = await createProject(app);
    const res = await upload(app, p.id, '../../etc/passwd.txt', 'contenu');
    expect(res.statusCode).toBe(201);
    const doc = res.json().document;
    expect(doc.originalName).toBe('passwd.txt');
    const del = await app.inject({ method: 'DELETE', url: `/api/projects/${p.id}/documents/${doc.id}` });
    expect(del.statusCode).toBe(204);
    expect(readdirSync(join(dataDir, 'documents', p.id))).toHaveLength(0);
    expect((await app.inject({ method: 'DELETE', url: `/api/projects/${p.id}/documents/${doc.id}` })).statusCode).toBe(404);
  });

  it('aucune route ne sert les originaux', async () => {
    const { app } = await setup();
    const p = await createProject(app);
    const doc = (await upload(app, p.id, 'a.txt', 'x')).json().document;
    for (const url of [`/api/projects/${p.id}/documents/${doc.id}`, `/api/projects/${p.id}/documents/${doc.id}/download`, `/documents/${doc.id}`]) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
    }
  });
});

describe('génération sans connecteur', () => {
  it('refuse explicitement et ne crée aucune tâche', async () => {
    const { app, repos } = await setup();
    const p = await createProject(app);
    const res = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/runs`, payload: { step: 'analyse' } });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: 'CONNECTOR_NOT_CONFIGURED', message: 'Connecteur non configuré' });
    expect(repos.runs.listForProject(p.id)).toHaveLength(0);
    expect((await app.inject({ method: 'GET', url: `/api/projects/${p.id}` })).json().project.state).toBe('brouillon');
    // même en demandant explicitement un fournisseur prévu mais non implémenté
    const res2 = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/runs`, payload: { step: 'analyse', provider: 'codex' } });
    expect(res2.json().error.code).toBe('CONNECTOR_NOT_CONFIGURED');
  });

  it('indique les connecteurs comme indisponibles', async () => {
    const { app } = await setup();
    const c = (await app.inject({ method: 'GET', url: '/api/connectors' })).json().connectors;
    expect(c).toHaveLength(3);
    expect(c.every((x: any) => x.available === false && x.reason === 'Connecteur non configuré')).toBe(true);
  });

  it('met en file avec un connecteur disponible (adaptateur de test) et enregistre l\'empreinte du guide', async () => {
    const adapter = new ScriptedAdapter('codex', async () => ({ kind: 'failed', code: 'x', message: 'x' }));
    const { app, repos } = await setup({ AGENT_PROVIDER: 'codex', PEDAGOGY_GUIDE_VERSION: 'v-test' }, new AdapterRegistry([adapter]));
    const p = await createProject(app);
    const res = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/runs`, payload: { step: 'analyse' } });
    expect(res.statusCode).toBe(201);
    expect(res.json().run).toMatchObject({ state: 'en_attente', provider: 'codex', guideVersion: 'v-test' });
    expect(repos.runs.listForProject(p.id)).toHaveLength(1);
    const again = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/runs`, payload: { step: 'plan' } });
    expect(again.statusCode).toBe(409);
  });
});

describe('plan manuel et questions', () => {
  const mod = (id: string, extra: object = {}) => ({ id, title: `Module ${id}`, objective: '', prerequisites: [], sources: [], activities: [], ...extra });

  it('enregistre des versions de plan, détecte conflits et cycles', async () => {
    const { app } = await setup();
    const p = await createProject(app);
    expect((await app.inject({ method: 'GET', url: `/api/projects/${p.id}/plan` })).json().plan).toBeNull();
    const v1 = await app.inject({ method: 'PUT', url: `/api/projects/${p.id}/plan`, payload: { baseVersion: 0, plan: { modules: [mod('a'), mod('b', { prerequisites: ['a'] })] } } });
    expect(v1.statusCode).toBe(200);
    expect(v1.json().plan).toMatchObject({ version: 1, author: 'utilisateur' });
    expect((await app.inject({ method: 'GET', url: `/api/projects/${p.id}` })).json().project.state).toBe('plan_a_valider');
    const stale = await app.inject({ method: 'PUT', url: `/api/projects/${p.id}/plan`, payload: { baseVersion: 0, plan: { modules: [mod('a')] } } });
    expect(stale.statusCode).toBe(409);
    const cycle = await app.inject({ method: 'PUT', url: `/api/projects/${p.id}/plan`, payload: { plan: { modules: [mod('a', { prerequisites: ['b'] }), mod('b', { prerequisites: ['a'] })] } } });
    expect(cycle.statusCode).toBe(400);
    const badSource = await app.inject({ method: 'PUT', url: `/api/projects/${p.id}/plan`, payload: { plan: { modules: [mod('a', { sources: [{ documentId: 'inconnu' }] })] } } });
    expect(badSource.statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/projects/${p.id}/plan/versions` })).json().versions).toHaveLength(1);
  });

  it('enregistre les réponses selon le type de question', async () => {
    const { app, repos } = await setup();
    const p = await createProject(app);
    const opts = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }];
    repos.questions.create(p.id, null, { id: 'q1', kind: 'choix_unique', prompt: 'Un ?', options: opts });
    repos.questions.create(p.id, null, { id: 'q2', kind: 'choix_multiple', prompt: 'Plusieurs ?', options: opts });
    repos.questions.create(p.id, null, { id: 'q3', kind: 'texte_libre', prompt: 'Libre ?', options: [] });
    const put = (qid: string, answer: unknown) => app.inject({ method: 'PUT', url: `/api/projects/${p.id}/questions/${qid}/answer`, payload: { answer } });
    expect((await put('q1', 'z')).statusCode).toBe(400);
    expect((await put('q1', 'a')).json().question).toMatchObject({ answer: 'a', status: 'repondue' });
    expect((await put('q2', ['a', 'b'])).json().question.answer).toEqual(['a', 'b']);
    expect((await put('q3', 'du texte')).json().question.answer).toBe('du texte');
    expect((await put('nope', 'x')).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/projects/${p.id}/questions` })).json().questions).toHaveLength(3);
  });
});

describe('réglages', () => {
  it('n\'exposent aucun secret ni chemin serveur', async () => {
    const { app, dataDir } = await setup({ AUTH_MODE: 'proxy', PROXY_SHARED_SECRET: PROXY_SECRET }, undefined);
    const res = await app.inject({ method: 'GET', url: '/api/settings', headers: { 'x-proxy-secret': PROXY_SECRET, 'x-forwarded-email': 'a@b.io' } });
    expect(res.statusCode).toBe(200);
    const text = res.body;
    expect(text).not.toContain(PROXY_SECRET);
    expect(text).not.toContain(dataDir);
    expect(res.json().settings.authMode).toBe('proxy');
  });
});

describe('reprise et flux d\'événements', () => {
  it('une réponse qui clôt les questions remet la tâche en file', async () => {
    const { app, repos } = await setup();
    const p = await createProject(app);
    const run = repos.runs.enqueue({ projectId: p.id, step: 'analyse', provider: 'codex' });
    repos.runs.claimNext('w');
    repos.ingest.agentEvent(run.id, { type: 'question.requested', payload: { questionId: 'q1', kind: 'texte_libre', prompt: 'Objectif ?', options: [] } });
    repos.runs.setAwaitingUser(run.id);
    const res = await app.inject({ method: 'PUT', url: `/api/projects/${p.id}/questions/q1/answer`, payload: { answer: 'Le partiel' } });
    expect(res.json().resumedRunId).toBe(run.id);
    expect(repos.runs.get(run.id)).toMatchObject({ state: 'en_attente', resumeCount: 1 });
  });

  it('diffuse les événements en SSE avec numéro (Last-Event-ID)', async () => {
    const { app, repos } = await setup();
    const p = await createProject(app);
    const run = repos.runs.enqueue({ projectId: p.id, step: 'analyse', provider: 'codex' });
    repos.runs.claimNext('w');
    repos.runs.fail(run.id, 'X', 'fini');
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/projects/${p.id}/runs/${run.id}/events/stream`, { headers: { 'last-event-id': '1' } });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const text = await res.text(); // le flux se termine seul : la tâche est finie
    expect(text).not.toContain('event: run.queued'); // seq 1 déjà reçu
    expect(text).toContain('event: run.started');
    expect(text).toContain('event: run.failed');
    expect(text).toContain('event: end');
  });
});

describe('choix du connecteur', () => {
  it('lance la tâche avec le connecteur demandé, refuse un connecteur indisponible ou inconnu', async () => {
    const claude = new ScriptedAdapter('claude_code', async () => { throw new Error('unused'); });
    const agy = new ScriptedAdapter('antigravity', async () => { throw new Error('unused'); });
    const { app, repos } = await setup({ AGENT_PROVIDER: 'claude_code', AGENT_ENABLED_PROVIDERS: 'antigravity' }, new AdapterRegistry([claude, agy]));
    const project = await createProject(app);
    const analyse = (payload?: unknown) => app.inject({ method: 'POST', url: `/api/projects/${project.id}/creation/analyse`, payload: payload as object });
    expect((await analyse({ provider: 'nimporte' })).statusCode).toBe(400);
    expect((await analyse({ provider: 'codex' })).statusCode).toBe(409);
    const withAgy = await analyse({ provider: 'antigravity' });

    expect(withAgy.json().run).toMatchObject({ provider: 'antigravity', step: 'analyse' });
    expect(repos.runs.get(withAgy.json().run.id)?.provider).toBe('antigravity');
    repos.runs.claimNext('test'); repos.runs.fail(withAgy.json().run.id, 'x', 'x');
    expect((await analyse()).json().run.provider).toBe('claude_code');
  });
});

describe('création du parcours', () => {
  it('déduplique le lancement et valide seulement le profil présenté après l’analyse', async () => {
    const adapter = new ScriptedAdapter('claude_code', async () => { throw new Error('unused'); });
    const { app, repos } = await setup({ AGENT_PROVIDER: 'claude_code' }, new AdapterRegistry([adapter]));
    const project = await createProject(app);
    const base = `/api/projects/${project.id}`;
    const start = () => app.inject({ method: 'POST', url: `${base}/creation/analyse` });
    const [first, duplicate] = await Promise.all([start(), start()]);
    expect(first.statusCode).toBe(200);
    const { run, profileVersion } = first.json();
    expect(duplicate.json().run.id).toBe(run.id);

    const approve = (version: string | null) => app.inject({
      method: 'POST', url: `${base}/creation/approve-profile`,
      payload: { runId: run.id, profileVersion: version },
    });
    expect((await approve(profileVersion)).statusCode).toBe(409);
    repos.runs.claimNext('test');
    repos.runs.complete(run.id, { summary: 'Objectif clarifié', validation: { passed: true, checks: [{ name: 'Profil relu', passed: true }] } });
    expect((await app.inject(`${base}/creation`)).json().summary).toBe('Objectif clarifié');
    const edited = repos.profiles.update(project.id, { objective: 'Appliquer les probabilités' });
    expect((await approve(profileVersion)).statusCode).toBe(409);
    expect((await approve(edited.updatedAt)).json()).toMatchObject({ profileApproved: true, run: { step: 'plan', state: 'en_attente' } });
    const planRun = repos.runs.claimNext('test')!;
    expect(repos.runs.getInput(planRun.id)).toMatchObject({ approvedProfile: { objective: edited.objective }, analysisSummary: 'Objectif clarifié' });
    const propose = () => repos.ingest.agentEvent(planRun.id, {
      type: 'plan.proposed',
      payload: { plan: { modules: [{ id: 'm1', title: 'Événements', objective: 'Calculer une probabilité', prerequisites: [], sources: [], activities: [{ id: 'q1', type: 'quiz', title: 'Vérifier une probabilité' }] }] } },
    });
    const approvePlan = (planVersion: number) => app.inject({
      method: 'POST', url: `${base}/creation/approve-plan`,
      payload: { runId: planRun.id, planVersion },
    });
    propose();
    expect(repos.plans.latest(project.id)).toBeUndefined();
    expect((await approvePlan(1)).statusCode).toBe(409);
    repos.runs.complete(planRun.id, { summary: 'Plan prêt', validation: { passed: true, checks: [{ name: 'Objectifs cohérents', passed: true }] } });
    expect(repos.plans.latest(project.id)?.version).toBe(1);
    expect((await approvePlan(2)).statusCode).toBe(409);
    const approved = (await approvePlan(1)).json();
    expect(approved).toMatchObject({ planApproved: true, run: { step: 'generation', state: 'en_attente' } });
    const version = repos.plans.latest(project.id)!;
    expect(repos.runs.getInput(approved.run.id)).toMatchObject({ approvedPlan: version.content });
  });

  it('enchaîne questions, plan, génération et validation privée via l’API et le worker', async () => {
    const result = { summary: 'Étape terminée', validation: { passed: true, checks: [{ name: 'Contenu relu', passed: true }] } };
    const plan: PlanContent = { modules: [{
      id: 'm1', title: 'Probabilités', objective: 'Calculer une probabilité simple',
      prerequisites: [], sources: [],
      activities: [{ id: 'quiz-1', type: 'quiz', title: 'Pile ou face', description: '' }],
    }] };
    const firstQuestion = {
      prompt: 'Quelle est la probabilité de pile ?', hints: ['Compte les issues possibles.'],
      choices: ['1/2', '1/3'], correctIndex: 0,
      explanation: 'Une seule des deux issues équiprobables est favorable.', reviewModuleId: 'm1',
    };
    const course = { title: 'Les probabilités', introduction: 'Calcule tes premières probabilités.', modules: [{
      moduleId: 'm1',
      lessons: [{ title: 'Deux issues équiprobables', paragraphs: ['Une pièce équilibrée donne pile une fois sur deux en moyenne.'] }],
      activities: [{
        kind: 'quiz_series', activityId: 'quiz-1', title: 'Pile ou face',
        questions: [firstQuestion, {
          prompt: 'Combien d’issues y a-t-il ?', choices: ['Une', 'Deux'], correctIndex: 1,
          hints: [], explanation: 'Pile et face sont les deux issues.', reviewModuleId: 'm1',
        }],
      }],
      recap: 'Divise le nombre d’issues favorables par le nombre total d’issues équiprobables.',
    }] };
    let omitActivity = true;
    let reviseTitle = false;
    const adapters = new AdapterRegistry([new ScriptedAdapter('claude_code', async (request, sink) => {
      if (request.step === 'analyse' && !request.context.answeredQuestions.length) {
        await sink.emit({ type: 'question.requested', payload: {
          questionId: 'goal', kind: 'texte_libre', prompt: 'Quel est ton objectif ?', options: [],
        } });
        return { kind: 'awaiting_user' };
      }
      if (request.step === 'plan') {
        expect(request.context.answeredQuestions[0]?.answer).toBe('Réviser pour un partiel');
        await sink.emit({ type: 'plan.proposed', payload: { plan, rationale: '' } });
      }
      if (request.step === 'generation') {
        expect(request.context.currentPlan).toEqual(plan);
        if (reviseTitle) {
          expect(request.context.previousCourse?.modules[0]?.moduleId).toBe('m1');
          return { kind: 'completed', result: {
            ...result, reusePreviousModules: true, course: { ...course, title: 'Probabilités en pratique', modules: [] },
          } };
        }
        return { kind: 'completed', result: {
          ...result, course: omitActivity ? { ...course, modules: [{ ...course.modules[0], activities: [] }] } : course,
        } };
      }
      return { kind: 'completed', result };
    })]);
    const { app, repos, config } = await setup({ AGENT_PROVIDER: 'claude_code', AUTH_MODE: 'proxy', PROXY_SHARED_SECRET: PROXY_SECRET }, adapters);
    const headers = { 'x-proxy-secret': PROXY_SECRET, 'x-forwarded-email': 'owner@test.io' };
    const project = await createProject(app, headers);
    const base = `/api/projects/${project.id}`;
    const post = (path: string, payload?: object) => app.inject({ method: 'POST', url: base + path, headers, payload });
    const get = (path: string) => app.inject({ url: base + path, headers });
    const work = () => tick({ repos, config, adapters, workerId: 'guided-worker' });

    await post('/creation/analyse');
    await work();
    const analysis = (await get('/creation')).json();
    expect(analysis.run.state).toBe('attente_utilisateur');
    expect((await post('/creation/approve-profile', { runId: analysis.run.id, profileVersion: null })).statusCode).toBe(409);
    const answer = await app.inject({ method: 'PUT', url: base + '/questions/goal/answer', headers, payload: { answer: 'Réviser pour un partiel' } });
    expect(answer.json().resumedRunId).toBe(analysis.run.id);
    await work();
    expect((await get('/creation')).json().run.state).toBe('reussie');
    await post('/creation/approve-profile', { runId: analysis.run.id, profileVersion: null });
    await work();
    const reviewedPlan = (await get('/creation')).json();
    expect(reviewedPlan).toMatchObject({ planApproved: false, planVersion: 1, run: { step: 'plan', state: 'reussie' } });
    await post('/creation/approve-plan', { runId: reviewedPlan.run.id, planVersion: 1 });
    await work();
    const failed = (await get('/creation')).json();
    expect(failed).toMatchObject({ site: null, run: { state: 'echouee', error: expect.stringContaining('Activités manquantes dans Probabilités : quiz-1') } });
    omitActivity = false;
    await post('/creation/site', { runId: failed.run.id });
    await work();
    const preview = (await get('/creation')).json();
    expect(preview).toMatchObject({ run: { state: 'reussie' }, approvedSiteId: null, site: { version: 1 } });
    const sitePath = `/creation/site/${preview.site.id}`;
    expect((await get(sitePath)).json().course.modules[0].activities[0]).toMatchObject(course.modules[0]?.activities[0] ?? {});
    const foreign = await app.inject({ url: base + sitePath, headers: { ...headers, 'x-forwarded-email': 'other@test.io' } });
    expect(foreign.statusCode).toBe(404);
    const approval = await post('/creation/approve-site', { siteId: preview.site.id });
    expect(approval.json().approvedSiteId).toBe(preview.site.id);

    reviseTitle = true;
    expect((await post('/creation/site', { runId: preview.run.id, feedback: 'Ajuste le titre.' })).statusCode).toBe(200);
    await work();
    const revision = (await get('/creation')).json();
    expect(revision).toMatchObject({ approvedSiteId: preview.site.id, site: { version: 2 } });
    const revised = (await get(`/creation/site/${revision.site.id}`)).json();
    expect(revised.course).toMatchObject({ title: 'Probabilités en pratique', modules: course.modules });

    repos.plans.save(project.id, plan, 'utilisateur', 1);
    expect((await get('/creation')).json()).toMatchObject({ planApproved: false, approvedSiteId: null });
    expect((await get(sitePath)).statusCode).toBe(404);

  });
});

const SKILL_DIR = process.env.SKILL_DIR ?? join(homedir(), '.claude', 'skills', 'build-learning-sites');

describe.skipIf(!existsSync(join(SKILL_DIR, 'assets', 'starter')))('site statique généré par le skill', () => {
  it('contrôle, stocke et sert le site avec une politique stricte ; refuse un site non conforme', async () => {
    const starter = join(SKILL_DIR, 'assets', 'starter');
    const sampleCourse = JSON.parse(readFileSync(join(starter, 'course.json'), 'utf8'));
    const ids: string[] = sampleCourse.modules.map((m: { id: string }) => m.id);
    const plan: PlanContent = { modules: sampleCourse.modules.map((m: { id: string; title: string; objective: string }) => ({
      id: m.id, title: m.title, objective: m.objective, prerequisites: [], sources: [], activities: [],
    })) };
    let mode: 'ok' | 'script' = 'ok';
    const adapter = new ScriptedAdapter('claude_code', async (request, sink) => {
      const done = { summary: 'ok', validation: { passed: true, checks: [{ name: 'relu', passed: true }] } };
      if (request.step === 'plan') await sink.emit({ type: 'plan.proposed', payload: { plan, rationale: '' } });
      if (request.step !== 'generation') return { kind: 'completed', result: done };
      const dir = join(request.workspaceDir, 'site');
      cpSync(starter, dir, { recursive: true });
      writeFileSync(join(dir, 'course.json'), JSON.stringify({ ...sampleCourse, sampleCourse: false }));
      if (mode === 'script') writeFileSync(join(dir, 'app.js'), 'eval("1")');
      return { kind: 'completed', result: { ...done, site: { dir: 'site' } } };
    });
    adapter.skillDirPath = SKILL_DIR;
    const adapters = new AdapterRegistry([adapter]);
    const { app, repos, config, dataDir } = await setup({ AGENT_PROVIDER: 'claude_code', AUTH_MODE: 'proxy', PROXY_SHARED_SECRET: PROXY_SECRET }, adapters);
    const headers = { 'x-proxy-secret': PROXY_SECRET, 'x-forwarded-email': 'owner@test.io' };
    const project = await createProject(app, headers);
    const base = `/api/projects/${project.id}`;
    const post = (path: string, payload?: object) => app.inject({ method: 'POST', url: base + path, headers, payload });
    const get = (path: string, h = headers) => app.inject({ url: base + path, headers: h });
    const work = () => tick({ repos, config, adapters, workerId: 'site-worker' });

    const first = (await post('/creation/analyse')).json();
    await work();
    await post('/creation/approve-profile', { runId: first.run.id, profileVersion: first.profileVersion });
    await work();
    const planned = (await get('/creation')).json();
    expect((await post('/creation/approve-plan', { runId: planned.run.id, planVersion: 1 })).statusCode).toBe(200);

    mode = 'script';
    await work();
    const refused = (await get('/creation')).json();
    expect(refused).toMatchObject({ site: null, run: { state: 'echouee', error: expect.stringContaining('INVALID_SITE') } });
    expect(refused.run.error).toContain('eval');
    expect(existsSync(join(dataDir, 'sites'))).toBe(false);

    mode = 'ok';
    await post('/creation/site', { runId: refused.run.id });
    await work();
    const ready = (await get('/creation')).json();
    expect(ready.run.state).toBe('reussie');
    const siteId: string = ready.site.id;
    const dto = (await get(`/creation/site/${siteId}`)).json();
    expect(dto).toMatchObject({ kind: 'static', version: 1, modules: ids.map((id) => expect.objectContaining({ id })) });

    const index = await get(`/creation/site/${siteId}/files/`);
    expect(index.statusCode).toBe(200);
    expect(index.headers['content-type']).toMatch(/text\/html/);
    expect(String(index.headers['content-security-policy'])).toContain("default-src 'none'");
    expect(index.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect((await get(`/creation/site/${siteId}/files/course.json`)).json().sampleCourse).toBe(false);
    expect((await get(`/creation/site/${siteId}/files/app.js`)).headers['content-type']).toMatch(/javascript/);
    for (const bad of ['../../../.env', '%2e%2e/%2e%2e/x', '.hidden', 'nope.js', 'modules/']) {
      expect((await get(`/creation/site/${siteId}/files/${bad}`)).statusCode).toBe(404);
    }
    expect((await get(`/creation/site/${siteId}/files/`, { ...headers, 'x-forwarded-email': 'other@test.io' })).statusCode).toBe(404);

    // Retouche : la version précédente du site sert de point de départ.
    mode = 'ok';
    await post('/creation/site', { runId: ready.run.id, feedback: 'Plus de code.' });
    expect(repos.runs.getInput((await get('/creation')).json().run.id)).toMatchObject({ previousSiteLocation: expect.stringMatching(/^sites\//) });
  });
});
