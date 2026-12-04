import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, symlink, cp, readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assembleCourse, checkSiteBundle, scanText, validateSite } from '../src/site-bundle';

const SKILL = process.env.SKILL_DIR ?? join(homedir(), '.claude', 'skills', 'build-learning-sites');
const STARTER = join(SKILL, 'assets', 'starter');

async function seeded() {
  const dir = await mkdtemp(join(tmpdir(), 'site-'));
  await cp(STARTER, dir, { recursive: true });
  return dir;
}

describe.skipIf(!existsSync(STARTER))('contrôles statiques', () => {
  it('le starter du skill passe les contrôles', async () => {
    const dir = await seeded();
    const { violations } = await checkSiteBundle(dir);
    expect(violations).toEqual([]);
  });

  it('refuse les ressources externes et le code dynamique', () => {
    expect(scanText('index.html', '.html', '<script src="https://cdn.example/x.js"></script>')).not.toEqual([]);
    expect(scanText('index.html', '.html', '<img src="//evil.test/a.png">')).not.toEqual([]);
    expect(scanText('index.html', '.html', '<iframe src="x"></iframe>')).not.toEqual([]);
    expect(scanText('styles.css', '.css', "@import url('https://fonts.googleapis.com/css');")).not.toEqual([]);
    expect(scanText('app.js', '.js', 'eval("1")')).not.toEqual([]);
    expect(scanText('app.js', '.js', 'new WebSocket("wss://x")')).not.toEqual([]);
    expect(scanText('app.js', '.js', 'fetch("/learning/api/projects")')).not.toEqual([]);
    expect(scanText('app.js', '.js', "fetch('course.json',{cache:'no-store'})")).toEqual([]);
  });

  it('refuse liens symboliques, extensions et noms inattendus', async () => {
    const dir = await seeded();
    await symlink('/etc/passwd', join(dir, 'lien.txt'));
    await writeFile(join(dir, 'run.sh'), 'echo');
    await writeFile(join(dir, '.secret'), 'x');
    const { violations } = await checkSiteBundle(dir);
    expect(violations.join('\n')).toMatch(/lien symbolique/);
    expect(violations.join('\n')).toMatch(/run\.sh : extension/);
    expect(violations.join('\n')).toMatch(/\.secret : nom/);
  });
});

describe.skipIf(!existsSync(STARTER))('assemblage et validation', () => {
  it('assemble modules/*.json dans course.json puis supprime modules/', async () => {
    const dir = await seeded();
    const course = JSON.parse(await readFile(join(dir, 'course.json'), 'utf8'));
    const [a, b] = course.modules;
    await writeFile(join(dir, 'course.json'), JSON.stringify({ ...course, modules: [] }));
    await mkdir(join(dir, 'modules'));
    await writeFile(join(dir, 'modules', '02-b.json'), JSON.stringify(b));
    await writeFile(join(dir, 'modules', '01-a.json'), JSON.stringify(a));
    await assembleCourse(dir);
    const out = JSON.parse(await readFile(join(dir, 'course.json'), 'utf8'));
    expect(out.modules.map((m: { id: string }) => m.id)).toEqual([a.id, b.id]);
    await expect(readFile(join(dir, 'modules', '01-a.json'))).rejects.toThrow();
  });

  it('refuse un cours de démonstration, des modules hors plan et accepte un cours conforme', async () => {
    const dir = await seeded();
    const ids = (JSON.parse(await readFile(join(dir, 'course.json'), 'utf8')).modules as { id: string }[]).map((m) => m.id);
    const sample = await validateSite(dir, { skillDir: SKILL, planModuleIds: ids });
    expect(sample.ok).toBe(false);
    expect(sample.errors.join('\n')).toMatch(/démonstration|sampleCourse/);
    const missing = await validateSite(dir, { skillDir: SKILL, planModuleIds: [...ids, 'autre'] });
    expect(missing.errors.join('\n')).toMatch(/absents : autre/);
    const course = JSON.parse(await readFile(join(dir, 'course.json'), 'utf8'));
    course.sampleCourse = false;
    await writeFile(join(dir, 'course.json'), JSON.stringify(course));
    const ok = await validateSite(dir, { skillDir: SKILL, planModuleIds: ids });
    expect(ok.errors).toEqual([]);
    expect(ok.summary?.moduleIds).toEqual(ids);
  });
});
