import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, loadPlatformConfig, type AgentEvent } from '@learning-labs/contracts';
import { ANTIGRAVITY_GUARD, AntigravityAdapter, antigravitySettings, createDefaultRegistry, skillInstallPlan, type AgentEventSink, type AgentStartRequest } from '../src';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'll-agy-')); dirs.push(d); return d; };
afterEach(() => { vi.unstubAllEnvs(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Faux `agy` : `models` échoue tant que FAKE_LOGGED_IN=0 ; sinon écrit result.json et émet les lignes stream-json. */
const FAKE_AGY = `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log('1.5.13'); process.exit(0); }
if (a[0] === 'models') { if (process.env.FAKE_LOGGED_IN === '0') { console.error('Please sign in'); process.exit(1); } console.log('gemini'); process.exit(0); }
fs.writeFileSync('args.json', JSON.stringify(a));
console.log(JSON.stringify({ event: 'init', conversation_id: 'conv-7', init: {} }));
const sc = process.env.FAKE_SCENARIO;
if (sc === 'complete') fs.writeFileSync('result.json', JSON.stringify({ summary: 'ok', validation: { passed: true, checks: [{ name: 'x', passed: true }] } }));
const status = sc === 'error' ? 'ERROR' : 'SUCCESS';
console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'conv-7', status, error: status === 'ERROR' ? 'boum' : undefined, response: '' } }));
`;

function setup(extra: Record<string, string> = {}, env: Record<string, string> = {}) {
  const root = tmp();
  const bin = join(root, 'agy');
  writeFileSync(bin, FAKE_AGY); chmodSync(bin, 0o755);
  const home = join(root, 'home');
  const skill = join(home, '.gemini/config/skills/build-learning-sites');
  mkdirSync(skill, { recursive: true }); writeFileSync(join(skill, 'SKILL.md'), '---\nname: build-learning-sites\n---\n');
  const cfg = loadPlatformConfig({ NODE_ENV: 'test', DATA_DIR: root, AGENT_PROVIDER: 'none', AGENT_ENABLED_PROVIDERS: 'antigravity', ANTIGRAVITY_BIN: bin, ...env });
  const adapter = new AntigravityAdapter(cfg, { allowRoot: true, extraEnv: { ...extra, HOME: home }, pollMs: 50 });
  const workspaceDir = join(root, 'workspaces', 'ws'); mkdirSync(workspaceDir, { recursive: true });
  const events: AgentEvent[] = []; const sessions: string[] = [];
  const sink: AgentEventSink = { emit: (e) => { events.push(e); }, recordSession: (s) => { sessions.push(s); } };
  const req: AgentStartRequest = {
    runId: 'r1', step: 'analyse', workspaceDir, guide: { version: null, digest: null }, signal: new AbortController().signal,
    context: { projectId: 'p', projectName: 'P', profile: {} as never, documents: [], answeredQuestions: [], currentPlan: null },
    documentFiles: [],
  };
  return { adapter, req, sink, sessions, workspaceDir, root, home, skill };
}

describe('configuration', () => {
  it('active les connecteurs listés et le fournisseur par défaut, sans doublon', () => {
    expect(loadPlatformConfig({ NODE_ENV: 'test' }).enabledProviders).toEqual([]);
    expect(loadPlatformConfig({ NODE_ENV: 'test', AGENT_PROVIDER: 'claude_code' }).enabledProviders).toEqual(['claude_code']);
    expect(loadPlatformConfig({ NODE_ENV: 'test', AGENT_PROVIDER: 'claude_code', AGENT_ENABLED_PROVIDERS: 'antigravity, claude_code' }).enabledProviders).toEqual(['claude_code', 'antigravity']);
    expect(() => loadPlatformConfig({ NODE_ENV: 'test', AGENT_ENABLED_PROVIDERS: 'inconnu' })).toThrow(ConfigError);
  });
  it('installe le skill de agy dans ~/.gemini/config/skills', () => {
    expect(skillInstallPlan('antigravity', 'build-learning-sites', 'https://github.com/x/y', '/h').targetDir).toBe('/h/.gemini/config/skills/build-learning-sites');
  });
  it('le registre expose agy comme non configuré tant qu\'il n\'est pas activé', async () => {
    const off = await createDefaultRegistry(loadPlatformConfig({ NODE_ENV: 'test' })).get('antigravity')!.checkAvailability();
    expect(off).toMatchObject({ id: 'antigravity', available: false, reason: 'Connecteur non configuré' });
  });
});

describe('AntigravityAdapter', () => {
  it('est indisponible s\'il n\'est pas activé, indisponible déconnecté, disponible connecté', async () => {
    const t = setup();
    const disabled = new AntigravityAdapter(loadPlatformConfig({ NODE_ENV: 'test' }));
    expect(await disabled.checkAvailability()).toMatchObject({ available: false, reason: 'Connecteur non configuré' });
    expect(await setup({ FAKE_LOGGED_IN: '0' }).adapter.checkAvailability()).toMatchObject({ available: false, reason: expect.stringContaining("n'est pas connecté") });
    expect(await t.adapter.checkAvailability()).toMatchObject({ id: 'antigravity', available: true, reason: null });
  });

  it('exécute, enregistre la conversation, pose le garde-fou et limite les outils', async () => {
    const t = setup({ FAKE_SCENARIO: 'complete' });
    const out = await t.adapter.start(t.req, t.sink);
    expect(out).toMatchObject({ kind: 'completed', result: { summary: 'ok' } });
    expect(t.sessions).toContain('conv-7');
    const args = JSON.parse(readFileSync(join(t.workspaceDir, 'args.json'), 'utf8')) as string[];
    expect(args.slice(0, 1)).toEqual(['-p']);
    expect(args).toContain('--output-format');
    expect(args).not.toContain('--dangerously-skip-permissions');
    expect(args).not.toContain('--conversation');
    const settings = JSON.parse(args[args.indexOf('--settings') + 1] as string) as { toolPermission: string; permissions: { allow: string[] } };
    expect(settings.toolPermission).toBe('request-review');
    expect(settings.permissions.allow.join()).not.toMatch(/command|browser/);
    const hooks = JSON.parse(readFileSync(join(t.workspaceDir, '.agents/hooks.json'), 'utf8'));
    expect(hooks.guard.PreToolUse[0].matcher).toBe('.*');
    expect(hooks.guard.PreToolUse[0].hooks[0].command).toContain('agy-guard.mjs');
    expect(existsSync(join(t.root, 'workspaces', 'agy-guard.mjs'))).toBe(true);
  });

  it('reprend la conversation existante', async () => {
    const t = setup({ FAKE_SCENARIO: 'complete' });
    await t.adapter.resume({ ...t.req, externalSessionId: 'conv-7', newAnswers: [{ questionId: 'q', answer: 'a' }] }, t.sink);
    const args = JSON.parse(readFileSync(join(t.workspaceDir, 'args.json'), 'utf8')) as string[];
    expect(args[args.indexOf('--conversation') + 1]).toBe('conv-7');
  });

  it('remonte une erreur de l\'agent', async () => {
    const t = setup({ FAKE_SCENARIO: 'error' });
    expect(await t.adapter.start(t.req, t.sink)).toMatchObject({ kind: 'failed', code: 'AGENT_ERROR', message: 'boum' });
  });

  it('reprend le skill déjà installé pour Claude au lieu de le télécharger', async () => {
    const t = setup();
    vi.stubEnv('HOME', t.home);
    rmSync(t.skill, { recursive: true });
    mkdirSync(join(t.home, '.claude/skills/build-learning-sites'), { recursive: true });
    writeFileSync(join(t.home, '.claude/skills/build-learning-sites/SKILL.md'), '---\nname: build-learning-sites\n---\n');
    const res = await t.adapter.ensureSkill({ skillName: 'build-learning-sites', source: null, workspaceDir: t.workspaceDir, signal: t.req.signal });
    expect(res).toMatchObject({ present: false, installed: true });
    expect(existsSync(join(t.skill, 'SKILL.md'))).toBe(true);
  });

  it('refuse proprement une étape non prise en charge', async () => {
    const t = setup();
    expect(await t.adapter.start({ ...t.req, step: 'verification' }, t.sink)).toMatchObject({ kind: 'failed', code: 'STEP_NOT_SUPPORTED' });
  });
});

describe('garde-fou des outils agy', () => {
  const ws = '/data/workspaces/run1';
  const skill = '/home/learning-labs/.gemini/config/skills/build-learning-sites';
  const dir = mkdtempSync(join(tmpdir(), 'll-agy-guard-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'guard.mjs'); writeFileSync(script, ANTIGRAVITY_GUARD);
  const ask = (name: string, args: Record<string, unknown>) => {
    const out = execFileSync(process.execPath, [script, skill], { input: JSON.stringify({ cwd: ws, toolCall: { name, args } }) }).toString();
    return JSON.parse(out) as { decision: string; reason?: string };
  };

  it('autorise lecture/écriture dans l\'espace de travail et lecture du skill', () => {
    expect(ask('write_file', { Path: `${ws}/site/course.json`, Content: '{}' }).decision).toBe('allow');
    expect(ask('write_file', { Path: 'site/modules/01-a.json', Content: '{}' }).decision).toBe('allow');
    expect(ask('read_file', { Path: `${skill}/SKILL.md` }).decision).toBe('allow');
    expect(ask('list_dir', { DirectoryPath: ws }).decision).toBe('allow');
    expect(ask('finish', {}).decision).toBe('allow');
  });
  it('refuse shell, web, navigateur et outils inconnus', () => {
    for (const name of ['run_command', 'send_command_input', 'read_url_content', 'search_web', 'browser_subagent', 'call_mcp_tool', 'invoke_subagent', 'generate_image', 'schedule', 'inconnu']) {
      expect(ask(name, { CommandLine: 'echo hi' }).decision).toBe('deny');
    }
  });
  it('refuse les chemins hors espace de travail, les remontées .. et les écritures dans .agents ou sur le skill', () => {
    expect(ask('read_file', { Path: '/etc/passwd' }).decision).toBe('deny');
    expect(ask('read_file', { Path: '../other/result.json' }).decision).toBe('deny');
    expect(ask('write_file', { Path: `${skill}/SKILL.md`, Content: 'x' }).decision).toBe('deny');
    expect(ask('write_file', { Path: `${ws}/.agents/hooks.json`, Content: '{}' }).decision).toBe('deny');
    expect(ask('write_file', { Content: 'x' }).decision).toBe('deny');
    expect(ask('replace_file_content', { TargetFile: '/root/.ssh/authorized_keys' }).decision).toBe('deny');
    expect(ask('grep_search', { SearchPath: '/home/learning-labs' }).decision).toBe('deny');
  });
  it('refuse si l\'entrée est illisible', () => {
    const out = execFileSync(process.execPath, [script, skill], { input: 'pas du json' }).toString();
    expect(JSON.parse(out).decision).toBe('deny');
  });
  it('les règles de permission n\'autorisent ni commande ni navigateur', () => {
    expect(antigravitySettings(ws, skill)).not.toMatch(/command|browser|url/);
    // Jokers inopérants dans un espace de travail de confiance : il faut des chemins de dossier exacts.
    const allow = (JSON.parse(antigravitySettings(ws, skill)) as { permissions: { allow: string[] } }).permissions.allow;
    expect(allow).toEqual([`write_file(${ws})`, `read_file(${ws})`, `read_file(${skill})`]);
    expect(allow.join()).not.toContain('*');
  });
});
