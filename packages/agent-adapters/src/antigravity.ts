import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ClaudeCodeAdapter, type Prepared } from './claude-code';
import type { AgentStartRequest } from './types';

/**
 * Garde-fou exécuté par `agy` avant CHAQUE outil (hook PreToolUse). `agy` n'a pas d'option pour limiter
 * ses outils et les droits globaux de l'utilisateur (ex. `command(echo)`) s'appliquent aussi en mode
 * non interactif : seul ce hook borne réellement l'agent. Il n'autorise que lire/écrire des fichiers,
 * écrit uniquement dans l'espace de travail (hors `.agents`) et lit en plus le dossier du skill.
 */
export const ANTIGRAVITY_GUARD = `import { resolve, sep } from 'node:path';
const READ = new Set(['read_file', 'view_file', 'list_dir', 'grep_search', 'find_by_name']);
const WRITE = new Set(['write_file', 'replace_file_content', 'multi_replace_file_content']);
const skillDir = process.argv[2] ? resolve(process.argv[2]) : null;
const inside = (path, root) => path === root || path.startsWith(root + sep);
let raw = '';
process.stdin.on('data', (d) => { raw += d; }).on('end', () => {
  const reply = (decision, reason) => process.stdout.write(JSON.stringify({ decision, reason }));
  try {
    const input = JSON.parse(raw);
    const name = String(input.toolCall?.name ?? '');
    const cwd = resolve(String(input.cwd ?? ''));
    if (!input.cwd) return reply('deny', 'espace de travail inconnu');
    if (name === 'finish') return reply('allow');
    const writing = WRITE.has(name);
    if (!writing && !READ.has(name)) return reply('deny', 'outil interdit (fichiers de l\\'espace de travail uniquement) : ' + name);
    const paths = Object.entries(input.toolCall?.args ?? {}).filter(([k, v]) => /path|file|dir/i.test(k) && typeof v === 'string').map(([, v]) => resolve(cwd, v));
    if (writing && paths.length === 0) return reply('deny', 'chemin manquant');
    for (const path of paths) {
      const inWorkspace = inside(path, cwd) && !inside(path, resolve(cwd, '.agents')) && !inside(path, resolve(cwd, '.gemini'));
      const readable = !writing && (inside(path, cwd) || (skillDir && inside(path, skillDir)));
      if (!(writing ? inWorkspace : readable)) return reply('deny', 'chemin hors de l\\'espace de travail : ' + path);
    }
    reply('allow');
  } catch (e) { reply('deny', 'garde-fou : ' + e.message); }
});
`;

/** Questions de permission que la CLI ne peut pas poser en mode non interactif : refusées d'office, jamais approuvées. */
export function antigravitySettings(workspaceDir: string, skillDir: string): string {
  return JSON.stringify({
    toolPermission: 'request-review',
    permissions: { allow: [
      `write_file(${workspaceDir}/**)`, `replace_file_content(${workspaceDir}/**)`, `multi_replace_file_content(${workspaceDir}/**)`,
      `read_file(${workspaceDir}/**)`, `view_file(${workspaceDir}/**)`, `list_dir(${workspaceDir}/**)`,
      `grep_search(${workspaceDir}/**)`, `find_by_name(${workspaceDir}/**)`,
      `read_file(${skillDir}/**)`, `view_file(${skillDir}/**)`, `list_dir(${skillDir}/**)`, `grep_search(${skillDir}/**)`, `find_by_name(${skillDir}/**)`,
    ] },
  });
}

/**
 * Connecteur Antigravity (CLI `agy`, mode non interactif `agy -p`). Même protocole de fichiers que Claude Code
 * (`events.jsonl`, `result.json`) ; n'est utilisable que si `agy` est installé ET connecté (`agy models` échoue sinon).
 */
export class AntigravityAdapter extends ClaudeCodeAdapter {
  override readonly id = 'antigravity' as const;
  override readonly label: string = 'Antigravity (agy)';
  protected override readonly quotaPattern = /quota|resource.?exhausted|rate limit|usage limit|too many requests/i;
  protected override readonly promptNotes = [
    'Outils : uniquement lire et écrire des fichiers de l\'espace de travail. Aucune commande shell, aucun accès web, aucun navigateur : ils sont refusés.',
    'Le skill « build-learning-sites » est installé : lis son SKILL.md avec ton outil de lecture de fichiers.',
  ].join('\n');

  protected override get bin(): string { return this.cfg.agent.antigravityBin; }

  protected override fallbackSkillDirs(home: string, skillName: string): string[] {
    return [join(home, '.claude', 'skills', skillName), join(home, '.codex', 'skills', skillName)];
  }

  protected override async loginProblem(p: Prepared): Promise<string | null> {
    await this.run(['--version'], p);
    // `agy models` interroge le compte : code non nul tant que l'utilisateur n'est pas connecté.
    try { await this.run(['models'], p); return null; }
    catch { return `Antigravity n'est pas connecté pour ${p.user?.name ?? 'cet utilisateur'} (lancer agy sans argument pour se connecter)`; }
  }

  protected override async cliArgs(req: AgentStartRequest, prompt: string, sessionId: string | null): Promise<string[]> {
    const args = ['-p', prompt, '--output-format', 'stream-json', '--settings', antigravitySettings(req.workspaceDir, await this.skillDir())];
    if (sessionId) args.push('--conversation', sessionId);
    return args;
  }

  protected override parseLine(m: Record<string, unknown>): { sessionId?: string; error?: string } {
    const out: { sessionId?: string; error?: string } = {};
    const result = (m.result ?? null) as { conversation_id?: string; status?: string; error?: string; response?: string } | null;
    const id = m.event === 'init' ? m.conversation_id : result?.conversation_id;
    if (typeof id === 'string' && id) out.sessionId = id;
    if (m.event === 'result' && result && result.status !== 'SUCCESS') out.error = String(result.error ?? result.response ?? 'erreur');
    return out;
  }

  protected override async prepareAgentFiles(req: AgentStartRequest, _p: Prepared): Promise<void> {
    const guard = join(dirname(req.workspaceDir), 'agy-guard.mjs');
    await mkdir(dirname(guard), { recursive: true });
    await writeFile(guard, ANTIGRAVITY_GUARD);
    await chmod(guard, 0o644);
    const skill = await this.skillDir();
    await mkdir(join(req.workspaceDir, '.agents'), { recursive: true });
    await writeFile(join(req.workspaceDir, '.agents', 'hooks.json'), JSON.stringify({
      guard: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: `${shellQuote(process.execPath)} ${shellQuote(guard)} ${shellQuote(skill)}`, timeout: 10 }] }] },
    }));
  }
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
