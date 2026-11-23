import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ProviderId } from '@learning-labs/contracts';

export type SkillInstallPlan = {
  /** Dépôt exact d'où le skill est téléchargé. */
  repoUrl: string;
  /** Dossier du skill dans ce dépôt. */
  repoSubdir: string;
  /** Où l'agent attend ses skills. */
  targetDir: string;
};

/** Convention du dépôt `learning-site-skills` : `skills/<nom>/` ; Claude Code → ~/.claude/skills, Codex → ~/.codex/skills, Antigravity → ~/.gemini/config/skills. */
export function skillInstallPlan(provider: ProviderId, skillName: string, source: string, home = homedir()): SkillInstallPlan {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(skillName)) throw new Error(`Nom de skill invalide : ${skillName}`);
  const url = new URL(source);
  if (url.protocol !== 'https:') throw new Error('La source du skill doit être une URL https');
  const root = provider === 'claude_code' ? '.claude/skills' : provider === 'antigravity' ? '.gemini/config/skills' : '.codex/skills';
  return { repoUrl: url.toString().replace(/\/$/, ''), repoSubdir: `skills/${skillName}`, targetDir: join(home, root, skillName) };
}
