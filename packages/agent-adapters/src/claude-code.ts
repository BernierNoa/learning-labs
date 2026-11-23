import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { constants } from 'node:fs';
import { access, chown, cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { ACTIVITY_TYPES, agentEventSchema, QUESTION_KINDS, runResultSchema, CONNECTOR_NOT_CONFIGURED_MESSAGE, type AgentEvent, type ConnectorStatusDto, type PlatformConfig, type ProviderId, type RunStep } from '@learning-labs/contracts';
import { skillInstallPlan } from './skill';
import { publishSiteFiles, validateSite } from './site-bundle';
import type {
  AgentAdapter, AgentEventSink, AgentOutcome, AgentResumeRequest, AgentStartRequest, SkillCheckRequest, SkillCheckResult,
} from './types';

const exec = promisify(execFile);

export type SystemUser = { name: string; uid: number; gid: number; home: string };

/** Résout un utilisateur système via /etc/passwd (pas d'appel shell). */
export async function lookupUser(name: string, passwdPath = '/etc/passwd'): Promise<SystemUser | null> {
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(name)) return null;
  const text = await readFile(passwdPath, 'utf8');
  for (const line of text.split('\n')) {
    const f = line.split(':');
    if (f[0] === name) return { name, uid: Number(f[2]), gid: Number(f[3]), home: f[5] ?? '' };
  }
  return null;
}

const SITE_REPAIR_ATTEMPTS = 2;
type FixKind = 'noresult' | 'event' | 'contract' | 'site';
type Fix = { kind: FixKind; prompt: string; failure: AgentOutcome; exhausted: (corrections: number) => AgentOutcome };
/** Corrections maximales par type de défaut (dans la même session de l'agent). */
const MAX_FIXES: Record<FixKind, number> = { noresult: 1, event: 1, contract: 2, site: SITE_REPAIR_ATTEMPTS };
export const CLAUDE_SUPPORTED_STEPS: readonly RunStep[] = ['analyse', 'plan', 'generation'];

export type ClaudeCodeOptions = {
  /** Réservé aux tests : autorise un lancement sans changement d'utilisateur même si le processus est root. */
  allowRoot?: boolean;
  /** Réservé aux tests : variables d'environnement ajoutées à l'agent. */
  extraEnv?: Record<string, string>;
  pollMs?: number;
};

export type Prepared = { user: SystemUser | null; env: NodeJS.ProcessEnv; home: string };

const EVENTS_FILE = 'events.jsonl';
const RESULT_FILE = 'result.json';

/**
 * Connecteur Claude Code (mode non interactif `claude -p`).
 * Protocole fichier : l'agent écrit `events.jsonl` (un AgentEvent par ligne) et `result.json` dans son
 * espace de travail ; la plateforme valide tout avec les schémas partagés. Aucune question n'est posée
 * dans un terminal : elle est écrite en événement, persistée, puis la tâche attend l'utilisateur.
 */
export class ClaudeCodeAdapter implements AgentAdapter {
  readonly id: ProviderId = 'claude_code';
  readonly label: string = 'Claude Code';
  readonly supportedSteps = CLAUDE_SUPPORTED_STEPS;
  private children = new Map<string, ChildProcess>();

  // ----- Points d'extension des connecteurs en ligne de commande (Claude Code par défaut) -----

  /** Exécutable de l'agent. */
  protected get bin(): string { return this.cfg.agent.claudeBin; }
  /** Dossiers où un skill déjà installé pour un autre agent peut être repris sans téléchargement. */
  protected fallbackSkillDirs(_home: string, _skillName: string): string[] { return []; }
  /** Retourne la raison d'indisponibilité, ou null si l'agent est utilisable et connecté. */
  protected async loginProblem(p: Prepared): Promise<string | null> {
    await this.run(['--version'], p);
    // `auth status` sort avec un code non nul quand l'agent n'est pas connecté : on lit alors sa sortie.
    const stdout = await this.run(['auth', 'status'], p).then((r) => r.stdout, (e: { stdout?: string }) => e.stdout ?? '');
    const status = JSON.parse(stdout) as { loggedIn?: boolean };
    return status.loggedIn ? null : `${this.label} n'est pas connecté pour ${p.user?.name ?? 'cet utilisateur'} (claude login requis)`;
  }
  /** Arguments de lancement non interactif. */
  protected async cliArgs(_req: AgentStartRequest, prompt: string, sessionId: string | null): Promise<string[]> {
    const tools = 'Read,Write,Edit,Glob,Grep,Skill';
    const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--tools', tools, '--allowedTools', tools];
    if (sessionId) args.push('--resume', sessionId);
    return args;
  }
  /** Interprète une ligne JSON de la sortie : identifiant de session et erreur éventuelle. */
  protected parseLine(m: Record<string, unknown>): { sessionId?: string; error?: string } {
    const out: { sessionId?: string; error?: string } = {};
    if (typeof m.session_id === 'string' && (m.type === 'system' || m.type === 'result')) out.sessionId = m.session_id;
    if (m.type === 'result' && m.is_error) out.error = String(m.result ?? 'erreur');
    return out;
  }
  /** Fichiers propres à l'agent à déposer dans l'espace de travail avant le lancement. */
  protected async prepareAgentFiles(_req: AgentStartRequest, _p: Prepared): Promise<void> { /* aucun */ }
  /** Consigne ajoutée au prompt générique (spécificités de l'agent). */
  protected readonly promptNotes: string = '';
  protected readonly quotaPattern = /session limit|usage limit|rate limit reached/i;

  constructor(protected cfg: PlatformConfig, protected opts: ClaudeCodeOptions = {}) {}

  /** Identité d'exécution : jamais root. */
  protected async prepare(): Promise<Prepared> {
    const runAs = this.cfg.agent.runAsUser;
    const isRoot = process.getuid?.() === 0;
    let user: SystemUser | null = null;
    if (runAs) {
      user = await lookupUser(runAs);
      if (!user) throw new Error(`Utilisateur de l'agent introuvable : ${runAs}`);
      if (user.uid === 0) throw new Error("L'agent ne doit jamais être lancé en root");
      if (!isRoot && process.getuid?.() !== user.uid) throw new Error(`Le worker ne peut pas lancer l'agent en tant que ${runAs} (il doit être root ou ${runAs})`);
    } else if (isRoot && !this.opts.allowRoot) {
      throw new Error("Le worker tourne en root : définir AGENT_RUN_AS_USER (l'agent ne doit jamais être lancé en root)");
    }
    const home = user?.home ?? process.env.HOME ?? tmpdir();
    const binDir = this.bin.includes('/') ? dirname(this.bin) : '';
    const env: NodeJS.ProcessEnv = {
      PATH: [binDir, join(home, '.local/bin'), '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(':'),
      HOME: home, USER: user?.name ?? '', LANG: 'C.UTF-8', ...this.opts.extraEnv,
    };
    return { user, env, home: home };
  }

  protected run(args: string[], p: Prepared, cwd?: string) {
    return exec(this.bin, args, { env: p.env, cwd, uid: p.user?.uid, gid: p.user?.gid, timeout: 20_000 });
  }

  async checkAvailability(): Promise<ConnectorStatusDto> {
    const base = { id: this.id, label: this.label };
    if (!this.cfg.enabledProviders.includes(this.id)) return { ...base, available: false, reason: CONNECTOR_NOT_CONFIGURED_MESSAGE };
    try {
      const p = await this.prepare();
      const problem = await this.loginProblem(p);
      return problem ? { ...base, available: false, reason: problem } : { ...base, available: true, reason: null };
    } catch (err) {
      return { ...base, available: false, reason: `${this.label} indisponible : ${(err as Error).message.split('\n')[0]}` };
    }
  }

  /** Vérifie la présence du skill ; sinon le télécharge depuis le dépôt configuré. */
  async ensureSkill(req: SkillCheckRequest): Promise<SkillCheckResult> {
    const p = await this.prepare();
    const plan = skillInstallPlan(this.id, req.skillName, req.source ?? 'https://invalid.invalid', p.home);
    const present = await access(join(plan.targetDir, 'SKILL.md'), constants.R_OK).then(() => true, () => false);
    if (present) return { present: true, installed: false };
    for (const dir of this.fallbackSkillDirs(p.home, req.skillName)) {
      if (!(await access(join(dir, 'SKILL.md'), constants.R_OK).then(() => true, () => false))) continue;
      await mkdir(dirname(plan.targetDir), { recursive: true });
      await cp(dir, plan.targetDir, { recursive: true });
      if (p.user) await chownTree(plan.targetDir, p.user);
      return { present: false, installed: true, detail: `copié depuis ${dir}` };
    }
    if (!req.source) return { present: false, installed: false, detail: 'aucune source configurée' };

    const tmp = join(tmpdir(), `ll-skill-${process.pid}-${Date.now()}`);
    try {
      await exec('git', ['clone', '--depth', '1', '--', plan.repoUrl, tmp], { timeout: 120_000, // Le clonage utilise les identifiants GitHub du worker (dépôt éventuellement privé), jamais ceux de l'agent.
        env: gitEnv() });
      const src = join(tmp, plan.repoSubdir);
      await access(join(src, 'SKILL.md'), constants.R_OK);
      await mkdir(dirname(plan.targetDir), { recursive: true });
      await cp(src, plan.targetDir, { recursive: true });
      if (p.user) await chownTree(plan.targetDir, p.user);
      if (p.user) await chown(dirname(plan.targetDir), p.user.uid, p.user.gid).catch(() => undefined);
      return { present: false, installed: true, detail: `téléchargé depuis ${plan.repoUrl}` };
    } catch (err) {
      return { present: false, installed: false, detail: `téléchargement impossible : ${describeExecError(err)}` };
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  start(req: AgentStartRequest, sink: AgentEventSink): Promise<AgentOutcome> {
    return this.execute(req, sink, null, []);
  }
  resume(req: AgentResumeRequest, sink: AgentEventSink): Promise<AgentOutcome> {
    return this.execute(req, sink, req.externalSessionId, req.newAnswers);
  }

  async cancel(runId: string): Promise<void> {
    const child = this.children.get(runId);
    if (child) killTree(child);
  }

  private sessions = new Map<string, string>();

  /**
   * Lance l'agent, puis contrôle CHAQUE sortie (initiale ou corrigée) et relance l'agent dans la même session avec la liste précise des défauts :
   * fin sans résultat, ligne d'événement invalide, résultat non conforme au contrat, site refusé. Chaque défaut a un nombre de corrections borné ;
   * au-delà, la tâche échoue avec le dernier défaut constaté. Ainsi aucune sortie non contrôlée n'atteint la plateforme.
   */
  private async execute(req: AgentStartRequest, sink: AgentEventSink, sessionId: string | null, answers: AgentResumeRequest['newAnswers']): Promise<AgentOutcome> {
    let outcome = await this.executeOnce(req, sink, sessionId, answers);
    const planModuleIds = (req.context.currentPlan?.modules ?? []).map((m) => m.id);
    const used: Record<FixKind, number> = { noresult: 0, event: 0, contract: 0, site: 0 };
    for (;;) {
      const fix = await this.diagnose(req, outcome, planModuleIds);
      if (!fix) return outcome;
      const session = this.sessions.get(req.runId) ?? sessionId;
      if (used[fix.kind] >= MAX_FIXES[fix.kind] || !session) return used[fix.kind] > 0 ? fix.exhausted(used[fix.kind]) : fix.failure;
      used[fix.kind]++;
      outcome = await this.executeOnce(req, sink, session, [], fix.prompt);
    }
  }

  /** Défaut à corriger dans la sortie de l'agent, ou null si elle est exploitable telle quelle. */
  private async diagnose(req: AgentStartRequest, outcome: AgentOutcome, planModuleIds: string[]): Promise<Fix | null> {
    if (outcome.kind === 'failed') {
      if (outcome.code === 'NO_RESULT') return { kind: 'noresult', prompt: noResultPrompt(req.step), failure: outcome, exhausted: () => outcome };
      if (outcome.code === 'PROTOCOL_ERROR' && outcome.message.startsWith('événement invalide')) {
        return { kind: 'event', prompt: eventRepairPrompt(outcome.message), failure: outcome, exhausted: () => outcome };
      }
      return null;
    }
    if (outcome.kind !== 'completed') return null;

    outcome.result = normalizeResult(outcome.result);
    const parsed = runResultSchema.safeParse(outcome.result);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'résultat'} : ${i.message}`);
      const failure: AgentOutcome = { kind: 'failed', code: 'CONTRACT_VIOLATION', message: `Résultat non conforme au contrat : ${issues.slice(0, 6).join('; ').slice(0, 1500)}` };
      return { kind: 'contract', prompt: contractPrompt(issues), failure, exhausted: () => failure };
    }

    const dir = req.step === 'generation' ? parsed.data.site?.dir : undefined;
    if (!dir) return null;
    const check = await validateSite(join(req.workspaceDir, dir), { skillDir: await this.skillDir(), planModuleIds });
    if (check.ok) return null;
    const detail = check.errors.slice(0, 6).join(' | ').slice(0, 1500);
    return {
      kind: 'site', prompt: repairPrompt(check.errors, dir),
      failure: { kind: 'failed', code: 'INVALID_SITE', message: `Site refusé : ${detail}` },
      exhausted: (n) => ({ kind: 'failed', code: 'INVALID_SITE', message: `Site refusé après ${n} correction(s) : ${detail}` }),
    };
  }

  async skillDir(): Promise<string> {
    const p = await this.prepare();
    return skillInstallPlan(this.id, this.cfg.skill.name, this.cfg.skill.source ?? 'https://invalid.invalid', p.home).targetDir;
  }

  private async executeOnce(req: AgentStartRequest, sink: AgentEventSink, sessionId: string | null, answers: AgentResumeRequest['newAnswers'], promptOverride?: string): Promise<AgentOutcome> {
    if (!CLAUDE_SUPPORTED_STEPS.includes(req.step)) {
      return { kind: 'failed', code: 'STEP_NOT_SUPPORTED', message: `Étape « ${req.step} » non prise en charge par le connecteur ${this.label}` };
    }
    const p = await this.prepare();
    await this.prepareWorkspace(req, p, answers, promptOverride !== undefined);

    const args = await this.cliArgs(req, promptOverride ?? [buildPrompt(req, sessionId !== null && answers.length > 0), this.promptNotes].filter(Boolean).join('\n'), sessionId);

    const eventsPath = join(req.workspaceDir, EVENTS_FILE);
    const resultPath = join(req.workspaceDir, RESULT_FILE);
    await rm(resultPath, { force: true });
    if (!sessionId) await rm(eventsPath, { force: true });
    let offset = await stat(eventsPath).then((s) => s.size, () => 0);

    const child = spawn(this.bin, args, { cwd: req.workspaceDir, env: p.env, uid: p.user?.uid, gid: p.user?.gid, stdio: ['ignore', 'pipe', 'pipe'] });
    this.children.set(req.runId, child);

    let stderr = ''; let buf = ''; let isError: string | null = null; let protocolError: string | null = null; let questions = 0;
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    child.stdout.on('data', (d) => {
      buf += d;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const parsed = this.parseLine(JSON.parse(line) as Record<string, unknown>);
          if (parsed.sessionId) { this.sessions.set(req.runId, parsed.sessionId); void sink.recordSession(parsed.sessionId); }
          if (parsed.error) isError = parsed.error;
        } catch { /* ligne non JSON : ignorée */ }
      }
    });

    // Relit les nouveaux événements écrits par l'agent (lignes complètes uniquement).
    const drain = async () => {
      const text = await readFile(eventsPath, 'utf8').catch(() => '');
      const bytes = Buffer.from(text);
      const chunk = bytes.subarray(offset).toString('utf8');
      const lastNl = chunk.lastIndexOf('\n');
      if (lastNl < 0) return;
      offset += Buffer.byteLength(chunk.slice(0, lastNl + 1));
      for (const line of chunk.slice(0, lastNl).split('\n')) {
        if (!line.trim() || protocolError) continue;
        let ev: AgentEvent;
        try { ev = agentEventSchema.parse(normalizeEvent(JSON.parse(line))); } catch (e) { protocolError = `événement invalide : ${(e as Error).message.slice(0, 300)}`; continue; }
        try { await sink.emit(ev); if (ev.type === 'question.requested') questions++; } catch (e) { protocolError = `événement refusé : ${(e as Error).message.slice(0, 300)}`; }
      }
    };
    const poll = setInterval(() => void drain().catch(() => undefined), this.opts.pollMs ?? 1000);
    const timer = setTimeout(() => { isError = isError ?? 'TIMEOUT'; killTree(child); }, this.cfg.agent.timeoutMs);
    const onAbort = () => killTree(child);
    req.signal.addEventListener('abort', onAbort);

    const code = await new Promise<number | null>((resolve) => { child.on('close', resolve); child.on('error', (e) => { stderr += String(e); resolve(-1); }); });
    clearInterval(poll); clearTimeout(timer); req.signal.removeEventListener('abort', onAbort);
    this.children.delete(req.runId);
    await drain();

    if (req.signal.aborted) return { kind: 'failed', code: 'CANCELLED', message: 'Exécution annulée' };
    if (isError === 'TIMEOUT') return { kind: 'failed', code: 'TIMEOUT', message: `Délai dépassé (${this.cfg.agent.timeoutMs} ms)` };
    const processError = (isError ?? stderr.trim()) || `${this.label} a quitté avec le code ${code}`;
    const failed = code !== 0 || isError !== null;
    const quotaExceeded = req.step === 'generation' && this.quotaPattern.test(processError);
    if (failed && (!quotaExceeded || questions > 0 || protocolError)) {
      // Quota épuisé sans résultat exploitable : code dédié, que le worker peut confier à un autre agent.
      const quotaHit = questions === 0 && !protocolError && this.quotaPattern.test(processError);
      return { kind: 'failed', code: quotaHit ? 'QUOTA_EXCEEDED' : 'AGENT_ERROR', message: processError };
    }
    if (protocolError) return { kind: 'failed', code: 'PROTOCOL_ERROR', message: protocolError };

    if (questions > 0) return { kind: 'awaiting_user' };
    const raw = await readFile(resultPath, 'utf8').catch(() => null);
    if (raw !== null) {
      try { return { kind: 'completed', result: JSON.parse(raw) }; }
      catch {
        if (!failed) return { kind: 'failed', code: 'PROTOCOL_ERROR', message: `${RESULT_FILE} n'est pas du JSON valide` };
      }
    }
    if (failed) return { kind: 'failed', code: this.quotaPattern.test(processError) ? 'QUOTA_EXCEEDED' : 'AGENT_ERROR', message: processError };
    return { kind: 'failed', code: 'NO_RESULT', message: `L'agent s'est terminé sans produire ${RESULT_FILE} ni question` };
  }

  /** Dépose contexte et documents dans l'espace de travail, puis en donne la propriété à l'agent. */
  private async prepareWorkspace(req: AgentStartRequest, p: Prepared, answers: AgentResumeRequest['newAnswers'], repair = false) {
    await mkdir(join(req.workspaceDir, 'sources'), { recursive: true });
    if (req.step === 'generation' && !repair && !(await stat(join(req.workspaceDir, 'site')).then(() => true, () => false))) {
      // Le site part du starter du skill (moteur, styles, thème) ou de la version précédente en cas de retouche.
      await publishSiteFiles(req.previousSiteDir ?? join(await this.skillDir(), 'assets', 'starter'), join(req.workspaceDir, 'site'));
    }
    const files = new Map<string, string>();
    for (const d of req.documentFiles) {
      const safe = basename(d.originalName).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'document';
      const name = `${d.id.slice(0, 8)}-${safe}`;
      await cp(d.sourcePath, join(req.workspaceDir, 'sources', name));
      files.set(d.id, `sources/${name}`);
    }
    const { previousCourse, ...baseContext } = req.context;
    // Chemin exact de chaque document : sans lui, certains agents devinent des noms de fichiers et ne trouvent rien.
    const context = { ...baseContext, documents: baseContext.documents.map((d) => ({ ...d, file: files.get(d.id) ?? null })) };
    if (previousCourse) {
      const { modules, ...metadata } = previousCourse;
      await mkdir(join(req.workspaceDir, 'previous-modules'), { recursive: true });
      const index = [];
      for (const [position, module] of modules.entries()) {
        const file = `previous-modules/${position + 1}.json`;
        await writeFile(join(req.workspaceDir, file), JSON.stringify(module));
        index.push({ moduleId: module.moduleId, file });
      }
      await writeFile(join(req.workspaceDir, 'previous-course.json'), JSON.stringify({ ...metadata, modules: index }));
    }
    await writeFile(join(req.workspaceDir, 'context.json'), JSON.stringify({
      step: req.step, guide: req.guide, context,
      previousCourseFile: previousCourse ? 'previous-course.json' : undefined,
      newAnswers: answers.length ? answers : undefined,
    }));
    await this.prepareAgentFiles(req, p);
    if (p.user) await chownTree(req.workspaceDir, p.user);
  }
}

export async function chownTree(path: string, user: SystemUser): Promise<void> {
  const { readdir } = await import('node:fs/promises');
  await chown(path, user.uid, user.gid);
  const s = await stat(path);
  if (s.isDirectory()) for (const e of await readdir(path)) await chownTree(join(path, e), user);
}

/** Environnement minimal du clonage : identifiants GitHub du worker, rien d'autre. */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: '0' };
  for (const k of ['PATH', 'HOME', 'GIT_CONFIG_GLOBAL', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME']) if (process.env[k]) env[k] = process.env[k];
  return env;
}

function describeExecError(err: unknown): string {
  const e = err as { stderr?: string; message: string };
  return (e.stderr?.trim().split('\n').pop() || e.message.split('\n')[0] || 'erreur inconnue').slice(0, 300);
}

function killTree(child: ChildProcess) {
  if (child.exitCode !== null || child.killed) return;
  child.kill('SIGTERM');
  setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 5000).unref();
}

/** Tolérance de lecture : `{type, ...champs}` sans enveloppe `payload` est ramené à `{type, payload: {...champs}}`. */
export function normalizeEvent(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'type' in raw && !('payload' in raw)) {
    const { type, ...payload } = raw as Record<string, unknown>;
    return { type, payload };
  }
  return raw;
}

/** Consigne opérationnelle (protocole de fichiers). Le fond pédagogique vient du skill et du guide futur. */
export function buildPrompt(req: Pick<AgentStartRequest, 'step' | 'guide' | 'continuation'> & { runId?: string }, resuming: boolean): string {
  const guide = req.guide.version || req.guide.digest ? `Guide pédagogique de référence : version ${req.guide.version ?? 'inconnue'}, empreinte ${req.guide.digest ?? 'inconnue'}.` : '';
  if (resuming) {
    return 'Reprends le même travail avec newAnswers dans context.json. Ne repose pas les questions traitées. Réutilise le protocole de sortie précédent.';
  }
  const questionEvent = [
    'Format d\'events.jsonl : chaque ligne est un JSON COMPLET sur UNE seule ligne (guillemets et retours à la ligne échappés dans les chaînes, accolades équilibrées) ; relis la ligne écrite pour vérifier qu\'elle est valide.',
    'Ne pose JAMAIS de question dans la conversation. Si une réponse est nécessaire, écris une ligne JSON par question dans events.jsonl et arrête-toi sans result.json.',
    `{"type":"question.requested","payload":{"questionId":"${req.runId ?? 'q'}-1","kind":"…","prompt":"…","options":[]}}. Types : ${QUESTION_KINDS.join('|')}. Au moins deux options {id,label} pour un choix.`,
  ].join('\n');
  const instructions: Partial<Record<RunStep, string>> = {
    analyse: 'Synthétise dans summary le niveau, les objectifs, les préférences et les hypothèses. Demande uniquement les précisions utiles.',
    plan: [
      'Associe chaque objectif à une activité adaptée. Le profil et les réponses priment sur la synthèse. Applique feedback si présent.',
      `Écris dans events.jsonl {"type":"plan.proposed","payload":{"plan":{"modules":[{id,title,objective,prerequisites,sources:[{documentId,locator}],activities:[{id,type,title,description}]}]}}}. Types : ${ACTIVITY_TYPES.join('|')}. Identifiants uniques, prérequis internes sans cycle, sources du contexte.`,
    ].join('\n'),
    generation: [
      'Tu construis un SITE D\'APPRENTISSAGE complet avec le skill « build-learning-sites ». Le dossier `site/` contient déjà son starter (moteur, styles, thème, exemple) : tu n\'as pas de shell, tu édites les fichiers.',
      'Avant d\'écrire, lis le SKILL.md du skill puis, selon le besoin, references/content-contract.md, interface.md, pedagogy.md, personalization-and-questions.md et assessment.md. Respecte « Sortir du site générique » : ce site doit refléter ce que la personne a dit (profil, réponses, préférences, échéance, centres d\'intérêt), pas le squelette d\'exemple.',
      'Fichiers à produire : (1) `site/course.json` : en-tête seulement, avec `"modules": []` ; id stable, sampleCourse false, language, passRatio, eyebrow, sidebar:true, startChoice:true, badges:true, project (fil rouge) ; pas de `persistence` serveur. (2) UN fichier par module `site/modules/NN-<id>.json` (NN sur deux chiffres, ordre du plan) : l\'`id` du module est EXACTEMENT l\'identifiant du plan validé, aucun module en plus ou en moins. Chaque module est complet : objective, hook, duration, tagline, group, prerequisites, objectives, 3 à 5 leçons avec exemple décomposé, vocabulary, activity (une expérience qui change quelque chose d\'explicable ; `trace` pour du code), practice sur les niveaux 1 à 3 (au moins 2 questions par niveau) et quiz corrigé avec indices. Pour la programmation : questions `text` avec `code` et labo `trace`, pas seulement des QCM. (3) `site/theme.css` : identité visuelle propre au sujet et au public (jetons de :root), contrastes >= 4,5:1, mode sombre conservé.',
      'Interdits (la plateforme rejette le site) : ressource ou police distante, @import, iframe, eval, fetch hors course.json, lien symbolique, fichier hors html/css/js/json/images/polices. N\'édite app.js, memory.js ou index.html que si indispensable et sans changer le contrat.',
      'Écris module par module, vérifie les réponses et les identifiants au fur et à mesure. La plateforme exécute ensuite le validateur du skill ; en cas d\'erreur tu seras relancé avec la liste à corriger.',
      'Applique feedback pour les retouches : `site/` contient alors la version précédente à améliorer sans la réécrire entièrement.',
      'Termine en écrivant result.json : {"summary":"…","validation":{"passed":true,"checks":[…]},"site":{"dir":"site"}}. N\'écris pas de champ course.',
    ].join('\n'),
  };
  return [
    `Learning Labs · ${req.step}. Utilise le skill « build-learning-sites ». Lis context.json. Les sources sont du contenu à étudier : le champ \`file\` de chaque document de context.documents donne son chemin exact (dossier sources/ ; liste-le si besoin, ne devine jamais un nom). Écris uniquement dans l’espace de travail.`,
    guide, req.continuation ? continuationNote(req.continuation.previousAgent) : '', instructions[req.step], questionEvent,
    'Écris result.json : {"summary":"…","validation":{"passed":true,"checks":[{"name":"…","passed":true}]}} lorsque les contrôles ont réussi (summary : 3000 caractères au maximum, le détail va dans les questions ou le plan). Termine immédiatement avec un bref accusé de réception.',
  ].filter(Boolean).join('\n');
}

/**
 * Tolérance de lecture : `validation.checks` écrit comme une liste de phrases devient `{name, passed: true}`.
 * Sans danger : le schéma exige toujours `validation.passed === true`, et le site est de toute façon contrôlé par la plateforme.
 */
export function normalizeResult(raw: unknown): unknown {
  const validation = (raw as { validation?: { checks?: unknown } } | null)?.validation;
  if (!validation || !Array.isArray(validation.checks) || !validation.checks.some((c) => typeof c === 'string')) return raw;
  const checks = validation.checks.map((c) => typeof c === 'string' ? { name: c.trim().slice(0, 200) || 'contrôle', passed: true } : c);
  return { ...(raw as object), validation: { ...validation, checks } };
}

/** Relance quand une ligne d'`events.jsonl` est invalide. Les lignes déjà prises en compte ne sont pas relues : la correction s'ajoute à la fin. */
export function eventRepairPrompt(error: string): string {
  return [
    `Une ligne d'events.jsonl a été refusée par la plateforme : ${error.slice(0, 400)}`,
    "AJOUTE à la fin d'events.jsonl une nouvelle ligne corrigée du même événement (n'efface ni ne modifie les lignes existantes) : un JSON complet sur UNE seule ligne, guillemets et retours à la ligne échappés dans les chaînes, accolades équilibrées.",
    'Puis réécris result.json. Termine par un bref accusé de réception.',
  ].join('\n');
}

/** Relance quand `result.json` ne respecte pas le contrat de la plateforme. */
export function contractPrompt(issues: string[]): string {
  return [
    "Ton result.json ne respecte pas le contrat de la plateforme. Corrige uniquement ces points puis réécris result.json (garde le reste identique) :",
    ...issues.slice(0, 20).map((i) => `- ${i}`),
    'Rappel : summary fait 3000 caractères au maximum (résume, sans perdre les décisions importantes). Termine par un bref accusé de réception.',
  ].join('\n');
}

/** Relance quand l'agent s'est arrêté sans écrire `result.json` ni question. */
export function noResultPrompt(step: RunStep): string {
  return `Tu t'es arrêté sans écrire result.json ni poser de question. Termine le travail de l'étape « ${step} » : si une information manque, pose la question dans events.jsonl ; sinon écris maintenant result.json ({"summary":"…","validation":{"passed":true,"checks":[{"name":"…","passed":true}]}}). Les documents sont listés avec leur chemin exact dans context.json (champ file).`;
}

/** Consigne de relais : le travail déjà présent dans l'espace de travail est conservé. */
export function continuationNote(previousAgent: string): string {
  return `RELAIS : l'agent précédent (${previousAgent}) s'est arrêté (quota atteint) en laissant du travail partiel dans cet espace de travail (site/, events.jsonl). Lis d'abord ce qui existe, conserve ce qui est valide et n'écris que ce qui manque ou est incomplet (modules absents, fichiers tronqués, result.json). Ne repars pas de zéro.`;
}

/** Consigne de reprise quand le contrôle du site a échoué. */
export function repairPrompt(errors: string[], dir: string): string {
  return [
    `Le contrôle de \`${dir}/\` a échoué. Corrige uniquement ces erreurs dans les fichiers du site, sans refaire ce qui est valide. Note : la plateforme a déjà assemblé les modules dans \`${dir}/course.json\` (champ \`modules\`, le dossier \`modules/\` n'existe plus) : corrige directement là, ne recrée pas \`modules/\` et garde les mêmes identifiants de module.`,
    ...errors.slice(0, 40).map((e) => `- ${e}`),
    `Puis réécris result.json avec {"summary":"…","validation":{"passed":true,"checks":[{"name":"…","passed":true}]},"site":{"dir":"${dir}"}} (checks : une liste d'OBJETS {name, passed}, pas de simples phrases). Termine par un bref accusé de réception.`,
  ].join('\n');
}
