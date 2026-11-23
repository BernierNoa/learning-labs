import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryRepos, validResult } from './helpers';
import { migrate, openDatabase, MIGRATIONS } from '../src';

describe('migrations', () => {
  it('sont idempotentes et détectent une migration modifiée', () => {
    const db = openDatabase(':memory:');
    expect(migrate(db)).toEqual(MIGRATIONS.map((m) => m.id));
    expect(migrate(db)).toEqual([]);
    expect(() => migrate(db, [{ id: MIGRATIONS[0]!.id, sql: 'SELECT 1' }])).toThrow(/modifiée/);
  });
});

describe('migration 0007 (connecteur antigravity)', () => {
  it('élargit le CHECK de runs.provider pour toutes les connexions, sans perdre les données', () => {
    const dir = mkdtempSync(join(tmpdir(), 'll-mig-'));
    try {
      const path = join(dir, 'db.sqlite');
      const before = MIGRATIONS.slice(0, 6); const upTo7 = MIGRATIONS.slice(0, 7);
      const first = openDatabase(path); migrate(first, before);
      first.prepare("INSERT INTO users(id,external_id,email,display_name,created_at,last_seen_at) VALUES ('u','x','e','n','t','t')").run();
      first.prepare("INSERT INTO projects(id,owner_id,name,created_at,updated_at) VALUES ('p','u','P','t','t')").run();
      first.prepare("INSERT INTO runs (id, project_id, step, provider, created_at) VALUES ('r1','p','analyse','claude_code','t')").run();
      const insert = (db: typeof first, id: string, provider: string) => db.prepare(
        "INSERT INTO runs (id, project_id, step, provider, state, modifies_project, created_at) VALUES (?, 'p','plan',?,'reussie',0,'t')").run(id, provider);
      expect(() => insert(first, 'x0', 'antigravity')).toThrow(/CHECK/);
      const other = openDatabase(path); other.prepare('SELECT count(*) FROM runs').get();
      const migrator = openDatabase(path);
      expect(migrate(migrator, upTo7)).toEqual(['0007_provider_antigravity']);
      for (const [i, db] of [migrator, other, first].entries()) insert(db, `x${i + 1}`, 'antigravity');
      expect(() => insert(migrator, 'bad', 'inconnu')).toThrow(/CHECK/);
      expect(migrator.prepare('SELECT count(*) AS n FROM runs').get()).toEqual({ n: 4 });
      expect(migrator.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      for (const db of [first, other, migrator]) db.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('préférences de la personne', () => {
  it('préremplissent les nouveaux projets sans reprendre les champs propres au projet', () => {
    const { repos, alice, bob } = memoryRepos();
    expect(repos.preferences.get(alice.id)).toEqual({});
    const first = repos.projects.create(alice.id, 'PHP', '');
    expect(repos.profiles.get(first.id).updatedAt).toBeNull();
    repos.preferences.save(alice.id, { objective: 'Réussir le partiel', tone: 'direct', analogyInterests: ['football'], density: 'concis' } as never);
    const second = repos.projects.create(alice.id, 'SQL', '');
    expect(repos.profiles.get(second.id)).toMatchObject({ tone: 'direct', analogyInterests: ['football'], objective: '', declaredLevel: '' });
    expect(repos.preferences.get(alice.id)).not.toHaveProperty('objective');
    expect(repos.profiles.get(repos.projects.create(bob.id, 'X', '').id).tone).toBe('neutre');
    repos.preferences.save(alice.id, { tone: 'chaleureux' } as never);
    expect(repos.preferences.get(alice.id)).toMatchObject({ tone: 'chaleureux', analogyInterests: ['football'] });
  });

  it('ignore une valeur enregistrée invalide au lieu de bloquer la création', () => {
    const { repos, alice, db } = memoryRepos();
    db.prepare("INSERT INTO user_learning_preferences (user_id, data, updated_at) VALUES (?, ?, 't')").run(alice.id, JSON.stringify({ tone: 'nimporte', density: 'concis' }));
    expect(repos.preferences.get(alice.id)).toEqual({ density: 'concis' });
    expect(() => repos.projects.create(alice.id, 'P', '')).not.toThrow();
  });
});

describe('migration 0008 (reprise des préférences existantes)', () => {
  it('reprend les préférences du profil le plus récent de chaque utilisateur', () => {
    const db = openDatabase(':memory:'); migrate(db, MIGRATIONS.slice(0, 7));
    db.prepare("INSERT INTO users(id,external_id,email,display_name,created_at,last_seen_at) VALUES ('u','x','e','n','t','t')").run();
    for (const [id, at] of [['p1', '2026-01-01'], ['p2', '2026-02-01']] as const) {
      db.prepare("INSERT INTO projects(id,owner_id,name,created_at,updated_at) VALUES (?, 'u','P','t','t')").run(id);
      db.prepare('INSERT INTO learning_profiles (project_id, data, updated_at) VALUES (?,?,?)').run(id, JSON.stringify({ objective: id, tone: id === 'p2' ? 'direct' : 'neutre', analogyInterests: id === 'p2' ? ['jazz'] : [] }), at);
    }
    migrate(db);
    const row = db.prepare('SELECT data FROM user_learning_preferences WHERE user_id = ?').get('u') as { data: string };
    expect(JSON.parse(row.data)).toMatchObject({ tone: 'direct', analogyInterests: ['jazz'] });
    expect(JSON.parse(row.data)).not.toHaveProperty('objective');
  });
});

describe('projet et profil', () => {
  it('persistent après réouverture des dépôts', () => {
    const { repos, alice, db } = memoryRepos();
    const p = repos.projects.create(alice.id, 'Probas', 'Cours L2');
    repos.profiles.update(p.id, { objective: 'Réussir le partiel', tone: 'direct', analogyInterests: ['football'] });
    repos.profiles.update(p.id, { difficulty: undefined, difficulties: 'Les dénombrements' } as never);
    const again = (repos.profiles.get(p.id));
    expect(again).toMatchObject({ objective: 'Réussir le partiel', tone: 'direct', difficulties: 'Les dénombrements', analogyInterests: ['football'] });
    expect(repos.projects.get(alice.id, p.id)?.name).toBe('Probas');
    db.close();
  });

  it('sépare préférences déclarées et hypothèses IA', () => {
    const { repos, alice } = memoryRepos();
    const p = repos.projects.create(alice.id, 'X', '');
    repos.profiles.addHypothesis(p.id, null, 'declaredLevel', 'probablement débutant');
    expect(repos.profiles.get(p.id).declaredLevel).toBe('');
    expect(repos.profiles.listHypotheses(p.id)).toHaveLength(1);
  });

  it('archive et désarchive en restaurant l\'état', () => {
    const { repos, alice } = memoryRepos();
    const p = repos.projects.create(alice.id, 'X', '');
    expect(repos.projects.archive(alice.id, p.id)?.state).toBe('archive');
    expect(repos.projects.list(alice.id)).toHaveLength(0);
    expect(repos.projects.unarchive(alice.id, p.id)?.state).toBe('brouillon');
  });
});

describe('contrôle d\'accès', () => {
  it('un autre utilisateur ne voit ni ne modifie le projet', () => {
    const { repos, alice, bob } = memoryRepos();
    const p = repos.projects.create(alice.id, 'Secret', '');
    expect(repos.projects.get(bob.id, p.id)).toBeUndefined();
    expect(repos.projects.list(bob.id)).toHaveLength(0);
    expect(repos.projects.update(bob.id, p.id, { name: 'Pwn' })).toBeUndefined();
    expect(repos.projects.archive(bob.id, p.id)).toBeUndefined();
    expect(repos.projects.get(alice.id, p.id)?.name).toBe('Secret');
  });
});

describe('file de tâches', () => {
  const setup = () => {
    const ctx = memoryRepos();
    const p = ctx.repos.projects.create(ctx.alice.id, 'P', '');
    return { ...ctx, p };
  };

  it('réserve atomiquement : une seule tâche active par projet', () => {
    const { repos, p } = setup();
    const r1 = repos.runs.enqueue({ projectId: p.id, step: 'analyse', provider: 'codex' });
    expect(() => repos.runs.enqueue({ projectId: p.id, step: 'plan', provider: 'codex' })).toThrow(/déjà en cours/);
    expect(repos.runs.claimNext('w1')?.id).toBe(r1.id);
    expect(repos.runs.claimNext('w2')).toBeUndefined();
    expect(repos.projects.get(p.id.length ? setupOwner(repos, p.id) : '', p.id)?.state).toBe('analyse');
  });

  it('l\'index unique empêche deux tâches occupantes même en contournant l\'API', () => {
    const { repos, db, p } = setup();
    const r1 = repos.runs.enqueue({ projectId: p.id, step: 'analyse', provider: 'codex' });
    repos.runs.claimNext('w1');
    db.prepare(`INSERT INTO runs (id, project_id, step, provider, state, created_at) VALUES ('x', ?, 'plan', 'codex', 'en_attente', 'now')`).run(p.id);
    expect(() => db.prepare(`UPDATE runs SET state = 'active' WHERE id = 'x'`).run()).toThrow(/UNIQUE/);
    expect(repos.runs.get(r1.id)?.state).toBe('active');
  });

  it('valide les transitions d\'exécution', () => {
    const { repos, p } = setup();
    const r = repos.runs.enqueue({ projectId: p.id, step: 'analyse', provider: 'codex' });
    expect(() => repos.runs.transition(r.id, 'reussie')).toThrow(/interdite/);
    repos.runs.claimNext('w');
    repos.runs.complete(r.id, validResult);
    expect(() => repos.runs.transition(r.id, 'active')).toThrow(/interdite/);
  });

  it('succès seulement si le résultat respecte le contrat', () => {
    const { repos, alice, p } = setup();
    const r = repos.runs.enqueue({ projectId: p.id, step: 'analyse', provider: 'codex' });
    repos.runs.claimNext('w');
    const done = repos.runs.complete(r.id, { summary: 'terminé' });
    expect(done.state).toBe('echouee');
    expect(done.error).toMatch(/CONTRACT_VIOLATION/);
    expect(repos.projects.get(alice.id, p.id)?.state).toBe('erreur');
  });

  it('un résultat conforme fait avancer le projet', () => {
    const { repos, alice, p } = setup();
    const r = repos.runs.enqueue({ projectId: p.id, step: 'analyse', provider: 'codex' });
    repos.runs.claimNext('w');
    expect(repos.runs.complete(r.id, validResult).state).toBe('reussie');
    expect(repos.projects.get(alice.id, p.id)?.state).toBe('plan_a_valider'); // aucune question restante
  });

  it('détecte les tâches interrompues (battement de vie perdu)', () => {
    const { repos, alice, p } = setup();
    const r = repos.runs.enqueue({ projectId: p.id, step: 'analyse', provider: 'codex' });
    repos.runs.claimNext('w');
    expect(repos.runs.reapStale(30_000)).toHaveLength(0);
    expect(repos.runs.heartbeat(r.id, 'w')).toBe(true);
    expect(repos.runs.heartbeat(r.id, 'autre')).toBe(false);
    const reaped = repos.runs.reapStale(30_000, Date.now() + 60_000);
    expect(reaped[0]).toMatchObject({ id: r.id, state: 'echouee' });
    expect(reaped[0]!.error).toMatch(/RUN_INTERRUPTED/);
    expect(repos.projects.get(alice.id, p.id)?.state).toBe('erreur');
    expect(repos.events.list(r.id).map((e) => e.type)).toContain('run.interrupted');
  });

  it('numérote les événements de façon croissante', () => {
    const { repos, p } = setup();
    const r = repos.runs.enqueue({ projectId: p.id, step: 'analyse', provider: 'codex' });
    repos.runs.claimNext('w');
    const seqs = repos.events.list(r.id).map((e) => e.seq);
    expect(seqs).toEqual([1, 2]);
    expect(repos.events.append(r.id, 'x', {}).seq).toBe(3);
  });

  it('annulation : directe si en attente, restaure l\'état du projet', () => {
    const { repos, alice, p } = setup();
    const r = repos.runs.enqueue({ projectId: p.id, step: 'analyse', provider: 'codex' });
    expect(repos.runs.cancel(r.id).state).toBe('annulee');
    expect(repos.projects.get(alice.id, p.id)?.state).toBe('brouillon');
  });

  it('une question d\'agent devient une donnée persistante, idempotente', () => {
    const { repos, alice, p } = setup();
    const r = repos.runs.enqueue({ projectId: p.id, step: 'analyse', provider: 'codex' });
    repos.runs.claimNext('w');
    const ev = { type: 'question.requested', payload: { questionId: 'q1', kind: 'choix_unique', prompt: 'Niveau ?', options: [{ id: 'a', label: 'Débutant' }, { id: 'b', label: 'Avancé' }] } };
    repos.ingest.agentEvent(r.id, ev);
    repos.ingest.agentEvent(r.id, ev);
    expect(repos.questions.list(p.id)).toHaveLength(1);
    repos.runs.setAwaitingUser(r.id);
    expect(repos.runs.get(r.id)?.state).toBe('attente_utilisateur');
    expect(repos.projects.get(alice.id, p.id)?.state).toBe('questions_en_attente');
    expect(() => repos.ingest.agentEvent(r.id, { type: 'inconnu', payload: {} })).toThrow();
  });
});

describe('versions publiées', () => {
  it('sont immuables', () => {
    const { repos, db, alice } = memoryRepos();
    const p = repos.projects.create(alice.id, 'P', '');
    const v = repos.siteVersions.create(p.id, null, { a: 1 }, 'x');
    repos.siteVersions.publish(v.id);
    expect(() => db.prepare(`UPDATE site_versions SET manifest = '{}' WHERE id = ?`).run(v.id)).toThrow(/immuable/);
    expect(() => db.prepare('DELETE FROM site_versions WHERE id = ?').run(v.id)).toThrow(/immuable/);
  });
});

describe('progression', () => {
  it('est indépendante des versions de site', () => {
    const { repos, alice } = memoryRepos();
    const p = repos.projects.create(alice.id, 'P', '');
    repos.progress.upsert(alice.id, p.id, 'm1', 'sig1', { done: true });
    repos.progress.upsert(alice.id, p.id, 'm1', 'sig2', { done: true });
    expect(repos.progress.list(alice.id, p.id)).toMatchObject([{ moduleId: 'm1', signature: 'sig2' }]);
  });
});

function setupOwner(repos: ReturnType<typeof memoryRepos>['repos'], projectId: string): string {
  return (repos.db.prepare('SELECT owner_id FROM projects WHERE id = ?').get(projectId) as { owner_id: string }).owner_id;
}
