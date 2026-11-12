import { describe, expect, it } from 'vitest';
import { loadPlatformConfig } from '@learning-labs/contracts';
import { skillInstallPlan } from '../src';

describe('plan d\'installation du skill', () => {
  it('pointe par défaut vers le dépôt learning-site-skills', () => {
    const cfg = loadPlatformConfig({ NODE_ENV: 'test' });
    expect(cfg.skill).toEqual({ name: 'build-learning-sites', source: 'https://github.com/BernierNoa/learning-site-skills' });
    expect(skillInstallPlan('claude_code', cfg.skill.name, cfg.skill.source!, '/home/x')).toEqual({
      repoUrl: 'https://github.com/BernierNoa/learning-site-skills',
      repoSubdir: 'skills/build-learning-sites',
      targetDir: '/home/x/.claude/skills/build-learning-sites',
    });
  });
  it('utilise ~/.codex/skills pour Codex', () => {
    expect(skillInstallPlan('codex', 'build-learning-sites', 'https://github.com/BernierNoa/learning-site-skills', '/h').targetDir).toBe('/h/.codex/skills/build-learning-sites');
  });
  it('refuse un nom de skill piégé ou une source non https', () => {
    expect(() => skillInstallPlan('codex', '../x', 'https://a.b')).toThrow();
    expect(() => skillInstallPlan('codex', 'ok', 'file:///etc')).toThrow();
  });
});
