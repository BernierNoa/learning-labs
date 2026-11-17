import { execFile } from 'node:child_process';
import { lstat, mkdir, readdir, readFile, realpath, rm, writeFile, copyFile } from 'node:fs/promises';
import { extname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** Limites d'un site généré par un agent : il s'agit de contenu non fiable. */
export const SITE_LIMITS = { files: 300, totalBytes: 12 * 1024 * 1024, fileBytes: 5 * 1024 * 1024 } as const;

const TEXT_EXT = new Set(['.html', '.css', '.js', '.json', '.txt', '.md', '.svg']);
const BINARY_EXT = new Set(['.woff2', '.woff', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico']);

export const SITE_CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon',
};

export type SiteSummary = { title: string; moduleIds: string[]; fileCount: number; bytes: number };

/** Assemble `modules/*.json` dans course.json quand l'agent a écrit un fichier par module (supprime `modules/`). */
export async function assembleCourse(siteDir: string): Promise<void> {
  const coursePath = join(siteDir, 'course.json');
  const modulesDir = join(siteDir, 'modules');
  const entries = await readdir(modulesDir).catch(() => null);
  if (!entries) return;
  const files = entries.filter((f) => /^[\w.-]+\.json$/.test(f)).sort();
  const course = JSON.parse(await readFile(coursePath, 'utf8')) as { modules?: unknown[] };
  if (files.length === 0) { await rm(modulesDir, { recursive: true, force: true }); return; }
  const modules: unknown[] = [];
  for (const file of files) {
    const parsed = JSON.parse(await readFile(join(modulesDir, file), 'utf8')) as unknown;
    if (Array.isArray(parsed)) modules.push(...parsed); else modules.push(parsed);
  }
  course.modules = modules;
  await writeFile(coursePath, JSON.stringify(course, null, 1));
  await rm(modulesDir, { recursive: true, force: true });
}

type Violation = string;

/** Contrôles statiques d'un fichier texte : aucune ressource externe, aucun mécanisme d'exécution dynamique ou de sortie réseau. */
export function scanText(name: string, ext: string, text: string): Violation[] {
  const out: Violation[] = [];
  const bad = (re: RegExp, why: string) => { if (re.test(text)) out.push(`${name} : ${why}`); };
  if (ext === '.html') {
    bad(/<script\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\//i, 'script externe');
    bad(/<link\b[^>]*\bhref\s*=\s*["']?(?:https?:)?\/\//i, 'feuille ou ressource externe');
    bad(/<img\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\//i, 'image externe');
    bad(/<(?:iframe|object|embed|base)\b/i, 'iframe, object, embed ou base interdits');
    bad(/<form\b[^>]*\baction\s*=/i, 'formulaire avec action');
    bad(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh/i, 'redirection meta');
  }
  if (ext === '.css' || ext === '.svg' || ext === '.html') {
    bad(/@import\b/i, '@import interdit');
    bad(/url\(\s*["']?(?:https?:)?\/\//i, 'url() externe');
  }
  if (ext === '.js') {
    bad(/\beval\s*\(/, 'eval');
    bad(/\bnew\s+Function\b/, 'new Function');
    bad(/\bdocument\.write\b/, 'document.write');
    bad(/\b(?:WebSocket|EventSource|XMLHttpRequest|sendBeacon|importScripts)\b/, 'accès réseau non autorisé');
    bad(/\bwindow\.open\b/, 'window.open');
    bad(/\bimport\s*\(/, 'import dynamique');
    if (name !== 'memory.js') {
      const calls = text.match(/\bfetch\s*\(\s*[^)]{0,80}/g) ?? [];
      if (calls.some((c) => !/^fetch\s*\(\s*['"`]course\.json['"`]/.test(c))) out.push(`${name} : fetch autre que course.json`);
    }
  }
  if (ext === '.svg') bad(/<script\b|\bon\w+\s*=/i, 'script dans un SVG');
  return out;
}

/** Parcourt le dossier sans suivre les liens et applique les limites, extensions et contrôles statiques. */
export async function checkSiteBundle(siteDir: string): Promise<{ violations: string[]; files: string[]; bytes: number }> {
  const violations: string[] = [];
  const files: string[] = [];
  let bytes = 0;
  const root = await realpath(siteDir);
  async function walk(dir: string) {
    for (const entry of await readdir(dir)) {
      const abs = join(dir, entry);
      const rel = relative(root, abs).split(sep).join('/');
      const st = await lstat(abs);
      if (st.isSymbolicLink()) { violations.push(`${rel} : lien symbolique interdit`); continue; }
      if (st.isDirectory()) { await walk(abs); continue; }
      if (!st.isFile()) { violations.push(`${rel} : type de fichier non pris en charge`); continue; }
      files.push(rel); bytes += st.size;
      const ext = extname(entry).toLowerCase();
      if (!/^[\w][\w.-]*$/.test(entry)) { violations.push(`${rel} : nom de fichier non autorisé`); continue; }
      if (st.size > SITE_LIMITS.fileBytes) { violations.push(`${rel} : fichier trop volumineux`); continue; }
      if (!TEXT_EXT.has(ext) && !BINARY_EXT.has(ext)) { violations.push(`${rel} : extension non autorisée (${ext || 'aucune'})`); continue; }
      if (TEXT_EXT.has(ext) && ext !== '.json') violations.push(...scanText(rel, ext, await readFile(abs, 'utf8')));
    }
  }
  await walk(root);
  if (files.length > SITE_LIMITS.files) violations.push(`${files.length} fichiers : maximum ${SITE_LIMITS.files}`);
  if (bytes > SITE_LIMITS.totalBytes) violations.push('taille totale du site trop grande');
  for (const required of ['index.html', 'course.json']) if (!files.includes(required)) violations.push(`${required} manquant`);
  return { violations, files, bytes };
}

/** Exécute le validateur du skill (liste d'arguments, sans shell) et retourne les erreurs lisibles. */
export async function runSkillValidator(skillDir: string, courseJson: string): Promise<string[]> {
  const script = join(skillDir, 'scripts', 'validate_course.py');
  try {
    await exec('python3', ['-I', script, courseJson], { timeout: 60_000, env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' }, maxBuffer: 4 * 1024 * 1024 });
    return [];
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: unknown; message: string };
    if (e.code === 'ENOENT') return [`validateur indisponible : ${script}`];
    const text = `${e.stdout ?? ''}\n${e.stderr ?? ''}`;
    try {
      const parsed = JSON.parse(e.stdout ?? '') as { errors?: string[] };
      if (parsed.errors?.length) return parsed.errors.slice(0, 40);
    } catch { /* sortie non JSON : texte brut ci-dessous */ }
    return text.trim().split('\n').filter(Boolean).slice(-20);
  }
}

/** Contrôle complet d'un dossier de site (assemblage, statique, contrat du skill, couverture du plan). */
export async function validateSite(siteDir: string, opts: { skillDir: string; planModuleIds: string[] }): Promise<{ ok: boolean; errors: string[]; summary?: SiteSummary }> {
  const errors: string[] = [];
  try { await assembleCourse(siteDir); } catch (e) { return { ok: false, errors: [`assemblage de course.json impossible : ${(e as Error).message.slice(0, 200)}`] }; }
  const scan = await checkSiteBundle(siteDir);
  errors.push(...scan.violations);
  let course: { title?: string; modules?: { id?: string }[]; persistence?: { mode?: string }; sampleCourse?: boolean } | null = null;
  try { course = JSON.parse(await readFile(join(siteDir, 'course.json'), 'utf8')); } catch { errors.push('course.json illisible'); }
  if (course) {
    if (course.persistence?.mode === 'server') errors.push('course.json : persistence serveur non prise en charge (utiliser le stockage navigateur)');
    const ids = (course.modules ?? []).map((m) => m.id ?? '');
    const missing = opts.planModuleIds.filter((id) => !ids.includes(id));
    const extra = ids.filter((id) => !opts.planModuleIds.includes(id));
    if (missing.length) errors.push(`modules du plan absents : ${missing.join(', ')}`);
    if (extra.length) errors.push(`modules hors plan : ${extra.join(', ')}`);
    if (!errors.length) errors.push(...await runSkillValidator(opts.skillDir, join(siteDir, 'course.json')));
  }
  if (errors.length || !course) return { ok: false, errors };
  return { ok: true, errors: [], summary: { title: String(course.title), moduleIds: (course.modules ?? []).map((m) => String(m.id)), fileCount: scan.files.length, bytes: scan.bytes } };
}

/** Copie un dossier validé vers sa destination, fichier par fichier (aucun lien suivi). */
export async function publishSiteFiles(src: string, dest: string): Promise<void> {
  const root = resolve(src);
  await rm(dest, { recursive: true, force: true });
  async function walk(dir: string) {
    for (const entry of await readdir(dir)) {
      const abs = join(dir, entry);
      const st = await lstat(abs);
      const target = join(resolve(dest), relative(root, abs));
      if (st.isDirectory()) { await mkdir(target, { recursive: true, mode: 0o755 }); await walk(abs); }
      else if (st.isFile()) { await mkdir(join(target, '..'), { recursive: true, mode: 0o755 }); await copyFile(abs, target); }
    }
  }
  await mkdir(dest, { recursive: true, mode: 0o755 });
  await walk(root);
}
