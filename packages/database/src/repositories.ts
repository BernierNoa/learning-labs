import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  canTransitionProject, canTransitionRun, DEFAULT_PROFILE, PROFILE_PREFERENCE_KEYS, profilePreferencesSchema, STEP_PROJECT_STATES,
  agentEventSchema, platformEventSchema, runResultSchema, planContentSchema, courseSchema,
  type AgentEvent, type DocumentDto, type DocumentType, type EventDto, type HypothesisDto, type PlanContent,
  type PlanVersionDto, type ProfileDto, type ProfileInput, type ProfilePreferences, type ProjectDto, type ProjectState, type ProviderId,
  type QuestionDto, type QuestionKind, type RunDto, type RunState, type RunStep, type PlatformEvent,
} from '@learning-labs/contracts';
import { transaction, now, type Db } from './db';
import { DomainError } from './errors';

type Row = Record<string, any>;
const q = (db: Db, sql: string, ...p: any[]) => db.prepare(sql).all(...p) as Row[];
const one = (db: Db, sql: string, ...p: any[]) => db.prepare(sql).get(...p) as Row | undefined;
const run = (db: Db, sql: string, ...p: any[]) => db.prepare(sql).run(...p);

const projectDto = (r: Row): ProjectDto => ({
  id: r.id, name: r.name, description: r.description, state: r.state, visibility: r.visibility,
  publishedVersionId: r.published_version_id, documentCount: Number(r.document_count ?? 0),
  createdAt: r.created_at, updatedAt: r.updated_at, archivedAt: r.archived_at,
});
const PROJECT_SELECT = `SELECT p.*, (SELECT COUNT(*) FROM documents d WHERE d.project_id = p.id) AS document_count FROM projects p`;

const runDto = (r: Row): RunDto => ({
  id: r.id, projectId: r.project_id, step: r.step, provider: r.provider, state: r.state,
  externalSessionId: r.external_session_id, resumeCount: Number(r.resume_count ?? 0), guideVersion: r.guide_version, guideDigest: r.guide_digest,
  error: r.error, createdAt: r.created_at, startedAt: r.started_at, finishedAt: r.finished_at,
});

const questionDto = (r: Row): QuestionDto => ({
  id: r.id, projectId: r.project_id, runId: r.run_id, kind: r.kind, prompt: r.prompt,
  options: JSON.parse(r.options), answer: r.answer === null ? null : JSON.parse(r.answer),
  status: r.status, createdAt: r.created_at, answeredAt: r.answered_at,
});

export type Repositories = ReturnType<typeof createRepositories>;

export function createRepositories(db: Db) {
  // ---------- Utilisateurs ----------
  const users = {
    findByEmail(email: string) {
      const r = one(db, 'SELECT id, email, display_name FROM users WHERE email = ? ORDER BY created_at LIMIT 1', email);
      return r ? { id: r.id as string, email: r.email as string, displayName: r.display_name as string } : undefined;
    },
    upsert(externalId: string, email: string, displayName: string) {
      const t = now();
      const existing = one(db, 'SELECT * FROM users WHERE external_id = ?', externalId);
      if (existing) {
        run(db, 'UPDATE users SET last_seen_at = ?, email = ?, display_name = ? WHERE id = ?', t, email, displayName, existing.id);
        return { id: existing.id as string, email, displayName };
      }
      const id = randomUUID();
      run(db, 'INSERT INTO users (id, external_id, email, display_name, created_at, last_seen_at) VALUES (?,?,?,?,?,?)', id, externalId, email, displayName, t, t);
      return { id, email, displayName };
    },
  };

  // ---------- Jetons d'API (MCP) ----------
  const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
  const tokenDto = (r: Row) => ({
    id: r.id as string, userId: r.user_id as string, name: r.name as string, scope: r.scope as 'read' | 'write',
    createdAt: r.created_at as string, expiresAt: r.expires_at as string | null, lastUsedAt: r.last_used_at as string | null, revokedAt: r.revoked_at as string | null,
  });
  const tokens = {
    /** Crée un jeton ; la valeur en clair n'est retournée qu'ici. */
    create(userId: string, name: string, scope: 'read' | 'write', expiresAt: string | null = null) {
      const token = `ll_${randomBytes(32).toString('base64url')}`;
      const id = randomUUID();
      run(db, 'INSERT INTO api_tokens (id, user_id, name, token_hash, scope, created_at, expires_at) VALUES (?,?,?,?,?,?,?)', id, userId, name, hashToken(token), scope, now(), expiresAt);
      return { token, record: tokenDto(one(db, 'SELECT * FROM api_tokens WHERE id = ?', id)!) };
    },
    /** Retourne le propriétaire et la portée si le jeton est valide (non révoqué, non expiré). */
    verify(rawToken: string) {
      if (!/^ll_[A-Za-z0-9_-]{43}$/.test(rawToken)) return undefined;
      const r = one(db, 'SELECT * FROM api_tokens WHERE token_hash = ?', hashToken(rawToken));
      if (!r || r.revoked_at || (r.expires_at && r.expires_at < now())) return undefined;
      if (!r.last_used_at || Date.parse(r.last_used_at) < Date.now() - 60_000) run(db, 'UPDATE api_tokens SET last_used_at = ? WHERE id = ?', now(), r.id);
      return { tokenId: r.id as string, userId: r.user_id as string, scope: r.scope as 'read' | 'write', name: r.name as string };
    },
    list() { return q(db, 'SELECT * FROM api_tokens ORDER BY created_at DESC').map(tokenDto); },
    revoke(id: string): boolean {
      return Number(run(db, 'UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', now(), id).changes) > 0;
    },
  };

  // ---------- Préférences d'apprentissage de la personne (communes à ses projets) ----------
  const preferences = {
    /** Seules les valeurs valides sont reprises ; une donnée corrompue ne bloque jamais la création d'un projet. */
    get(userId: string): ProfilePreferences {
      const r = one(db, 'SELECT data FROM user_learning_preferences WHERE user_id = ?', userId);
      if (!r) return {};
      try {
        const raw = Object.fromEntries(Object.entries(JSON.parse(r.data) as Record<string, unknown>).filter(([, v]) => v !== null && v !== undefined));
        const out: Record<string, unknown> = {};
        for (const key of PROFILE_PREFERENCE_KEYS) {
          if (!(key in raw)) continue;
          if (profilePreferencesSchema.safeParse({ [key]: raw[key] }).success) out[key] = raw[key];
        }
        return out as ProfilePreferences;
      } catch { return {}; }
    },
    /** Enregistre les préférences présentes dans `patch` (les champs propres au projet sont ignorés). */
    save(userId: string, patch: Partial<ProfileInput>): ProfilePreferences {
      const picked = Object.fromEntries(PROFILE_PREFERENCE_KEYS.filter((k) => k in patch).map((k) => [k, patch[k]]));
      if (Object.keys(picked).length === 0) return preferences.get(userId);
      const merged = { ...preferences.get(userId), ...picked };
      run(db, `INSERT INTO user_learning_preferences (user_id, data, updated_at) VALUES (?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`, userId, JSON.stringify(merged), now());
      return preferences.get(userId);
    },
  };

  // ---------- Projets (toujours filtrés par propriétaire) ----------
  const projects = {
    create(ownerId: string, name: string, description: string): ProjectDto {
      const id = randomUUID(); const t = now();
      return transaction(db, () => {
        run(db, 'INSERT INTO projects (id, owner_id, name, description, created_at, updated_at) VALUES (?,?,?,?,?,?)', id, ownerId, name, description, t, t);
        // Un nouveau projet reprend les préférences d'apprentissage déjà enregistrées pour la personne.
        const saved = preferences.get(ownerId);
        if (Object.keys(saved).length > 0) {
          run(db, 'INSERT INTO learning_profiles (project_id, data, updated_at) VALUES (?,?,?)', id, JSON.stringify({ ...DEFAULT_PROFILE, ...saved }), t);
        }
        return projects.get(ownerId, id)!;
      });
    },
    list(ownerId: string, includeArchived = false): ProjectDto[] {
      const sql = `${PROJECT_SELECT} WHERE p.owner_id = ? ${includeArchived ? '' : "AND p.state != 'archive'"} ORDER BY p.updated_at DESC`;
      return q(db, sql, ownerId).map(projectDto);
    },
    /** Retourne undefined si le projet n'existe pas OU n'appartient pas à l'utilisateur. */
    get(ownerId: string, id: string): ProjectDto | undefined {
      const r = one(db, `${PROJECT_SELECT} WHERE p.id = ? AND p.owner_id = ?`, id, ownerId);
      return r ? projectDto(r) : undefined;
    },
    update(ownerId: string, id: string, patch: { name?: string; description?: string; visibility?: string }): ProjectDto | undefined {
      const cur = projects.get(ownerId, id);
      if (!cur) return undefined;
      run(db, 'UPDATE projects SET name = ?, description = ?, visibility = ?, updated_at = ? WHERE id = ? AND owner_id = ?',
        patch.name ?? cur.name, patch.description ?? cur.description, patch.visibility ?? cur.visibility, now(), id, ownerId);
      return projects.get(ownerId, id);
    },
    hasOccupyingRun(projectId: string): boolean {
      return !!one(db, `SELECT 1 FROM runs WHERE project_id = ? AND modifies_project = 1 AND state IN ('active','attente_utilisateur')`, projectId);
    },
    hasOpenRun(projectId: string): boolean {
      return !!one(db, `SELECT 1 FROM runs WHERE project_id = ? AND state IN ('en_attente','active','attente_utilisateur')`, projectId);
    },
    /** Transition validée par la table d'états (usage interne ; sans contrôle de propriétaire). */
    setState(projectId: string, to: ProjectState): void {
      const cur = one(db, 'SELECT state FROM projects WHERE id = ?', projectId);
      if (!cur) throw new DomainError('NOT_FOUND', 'Projet introuvable');
      if (!canTransitionProject(cur.state, to)) throw new DomainError('INVALID_STATE', `Transition interdite : ${cur.state} → ${to}`);
      run(db, 'UPDATE projects SET state = ?, updated_at = ? WHERE id = ?', to, now(), projectId);
    },
    archive(ownerId: string, id: string): ProjectDto | undefined {
      return transaction(db, () => {
        const cur = projects.get(ownerId, id);
        if (!cur) return undefined;
        if (cur.state === 'archive') return cur;
        if (projects.hasOpenRun(id)) throw new DomainError('RUN_ALREADY_ACTIVE', 'Une tâche est en cours : annule-la avant d\'archiver');
        const t = now();
        run(db, 'UPDATE projects SET archived_from_state = state, state = ?, archived_at = ?, updated_at = ? WHERE id = ?', 'archive', t, t, id);
        return projects.get(ownerId, id);
      });
    },
    unarchive(ownerId: string, id: string): ProjectDto | undefined {
      return transaction(db, () => {
        const cur = projects.get(ownerId, id);
        if (!cur) return undefined;
        if (cur.state !== 'archive') return cur;
        const r = one(db, 'SELECT archived_from_state FROM projects WHERE id = ?', id)!;
        run(db, 'UPDATE projects SET state = ?, archived_from_state = NULL, archived_at = NULL, updated_at = ? WHERE id = ?', r.archived_from_state ?? 'brouillon', now(), id);
        return projects.get(ownerId, id);
      });
    },
    touch(projectId: string) { run(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', now(), projectId); },
  };

  // ---------- Documents ----------
  const docDto = (r: Row): DocumentDto => ({
    id: r.id, projectId: r.project_id, originalName: r.original_name, type: r.type, sizeBytes: r.size_bytes,
    sha256: r.sha256, analysisState: r.analysis_state, createdAt: r.created_at,
  });
  const documents = {
    list(projectId: string): DocumentDto[] {
      return q(db, 'SELECT * FROM documents WHERE project_id = ? ORDER BY created_at, id', projectId).map(docDto);
    },
    count(projectId: string): number { return Number(one(db, 'SELECT COUNT(*) AS c FROM documents WHERE project_id = ?', projectId)!.c); },
    findBySha(projectId: string, sha: string) { return one(db, 'SELECT id FROM documents WHERE project_id = ? AND sha256 = ?', projectId, sha); },
    insert(d: { id: string; projectId: string; originalName: string; type: DocumentType; sizeBytes: number; sha256: string; storagePath: string }): DocumentDto {
      run(db, 'INSERT INTO documents (id, project_id, original_name, type, size_bytes, sha256, storage_path, created_at) VALUES (?,?,?,?,?,?,?,?)',
        d.id, d.projectId, d.originalName, d.type, d.sizeBytes, d.sha256, d.storagePath, now());
      projects.touch(d.projectId);
      return docDto(one(db, 'SELECT * FROM documents WHERE id = ?', d.id)!);
    },
    /** Chemin privé interne : ne jamais l'exposer via l'API. */
    getStoragePath(projectId: string, id: string): string | undefined {
      return one(db, 'SELECT storage_path FROM documents WHERE id = ? AND project_id = ?', id, projectId)?.storage_path;
    },
    delete(projectId: string, id: string): boolean {
      const r = run(db, 'DELETE FROM documents WHERE id = ? AND project_id = ?', id, projectId);
      if (Number(r.changes) > 0) projects.touch(projectId);
      return Number(r.changes) > 0;
    },
  };

  // ---------- Profil (déclaré) et hypothèses (IA) ----------
  const profiles = {
    get(projectId: string): ProfileDto {
      const r = one(db, 'SELECT * FROM learning_profiles WHERE project_id = ?', projectId);
      if (!r) return { ...DEFAULT_PROFILE, projectId, updatedAt: null };
      return { ...DEFAULT_PROFILE, ...JSON.parse(r.data), projectId, updatedAt: r.updated_at };
    },
    update(projectId: string, patch: Partial<ProfileInput>): ProfileDto {
      const previous = profiles.get(projectId);
      const { projectId: _p, updatedAt: _u, ...current } = previous;
      const merged = { ...current, ...patch };
      if (JSON.stringify(current) === JSON.stringify(merged)) return previous;
      run(db, `INSERT INTO learning_profiles (project_id, data, updated_at) VALUES (?,?,?)
        ON CONFLICT(project_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`, projectId, JSON.stringify(merged), now());
      projects.touch(projectId);
      return profiles.get(projectId);
    },
    addHypothesis(projectId: string, runId: string | null, field: string, value: string): HypothesisDto {
      const id = randomUUID();
      run(db, 'INSERT INTO profile_hypotheses (id, project_id, run_id, field, value, created_at) VALUES (?,?,?,?,?,?)', id, projectId, runId, field, value, now());
      return profiles.listHypotheses(projectId).find((h) => h.id === id)!;
    },
    listHypotheses(projectId: string): HypothesisDto[] {
      return q(db, 'SELECT * FROM profile_hypotheses WHERE project_id = ? ORDER BY created_at', projectId)
        .map((r) => ({ id: r.id, field: r.field, value: r.value, status: r.status, runId: r.run_id, createdAt: r.created_at }));
    },
  };

  // ---------- Questions ----------
  const questions = {
    list(projectId: string): QuestionDto[] {
      return q(db, 'SELECT * FROM questions WHERE project_id = ? ORDER BY created_at, id', projectId).map(questionDto);
    },
    get(projectId: string, id: string): QuestionDto | undefined {
      const r = one(db, 'SELECT * FROM questions WHERE project_id = ? AND id = ?', projectId, id);
      return r ? questionDto(r) : undefined;
    },
    /** Idempotent : une question déjà connue (même identifiant stable) n'est pas dupliquée. */
    create(projectId: string, runId: string | null, qn: { id: string; kind: QuestionKind; prompt: string; options: { id: string; label: string }[] }): QuestionDto {
      run(db, `INSERT OR IGNORE INTO questions (id, project_id, run_id, kind, prompt, options, created_at) VALUES (?,?,?,?,?,?,?)`,
        qn.id, projectId, runId, qn.kind, qn.prompt, JSON.stringify(qn.options), now());
      return questions.get(projectId, qn.id)!;
    },
    answer(projectId: string, id: string, answer: string | string[]): QuestionDto {
      const cur = questions.get(projectId, id);
      if (!cur) throw new DomainError('NOT_FOUND', 'Question introuvable');
      const optionIds = new Set(cur.options.map((o) => o.id));
      if (cur.kind === 'choix_unique') {
        if (typeof answer !== 'string' || !optionIds.has(answer)) throw new DomainError('VALIDATION_ERROR', 'Choisis une des options proposées');
      } else if (cur.kind === 'choix_multiple') {
        if (!Array.isArray(answer) || answer.some((a) => !optionIds.has(a))) throw new DomainError('VALIDATION_ERROR', 'Choisis parmi les options proposées');
        answer = [...new Set(answer)];
      } else if (typeof answer !== 'string') {
        throw new DomainError('VALIDATION_ERROR', 'Une réponse texte est attendue');
      }
      run(db, `UPDATE questions SET answer = ?, status = 'repondue', answered_at = ? WHERE project_id = ? AND id = ?`, JSON.stringify(answer), now(), projectId, id);
      projects.touch(projectId);
      return questions.get(projectId, id)!;
    },
    pendingCountForRun(runId: string): number {
      return Number(one(db, `SELECT COUNT(*) AS c FROM questions WHERE run_id = ? AND status = 'en_attente'`, runId)!.c);
    },
    pendingCount(projectId: string): number {
      return Number(one(db, `SELECT COUNT(*) AS c FROM questions WHERE project_id = ? AND status = 'en_attente'`, projectId)!.c);
    },
  };

  // ---------- Plans versionnés ----------
  const planDto = (r: Row): PlanVersionDto => ({
    id: r.id, projectId: r.project_id, version: r.version, author: r.author, status: r.status,
    content: JSON.parse(r.content), createdAt: r.created_at,
  });
  const plans = {
    latest(projectId: string): PlanVersionDto | undefined {
      const r = one(db, 'SELECT * FROM plan_versions WHERE project_id = ? ORDER BY version DESC LIMIT 1', projectId);
      return r ? planDto(r) : undefined;
    },
    list(projectId: string): Omit<PlanVersionDto, 'content'>[] {
      return q(db, 'SELECT id, project_id, version, author, status, created_at FROM plan_versions WHERE project_id = ? ORDER BY version DESC', projectId)
        .map((r) => ({ id: r.id, projectId: r.project_id, version: r.version, author: r.author, status: r.status, createdAt: r.created_at }));
    },
    getVersion(projectId: string, version: number): PlanVersionDto | undefined {
      const r = one(db, 'SELECT * FROM plan_versions WHERE project_id = ? AND version = ?', projectId, version);
      return r ? planDto(r) : undefined;
    },
    save(projectId: string, content: PlanContent, author: 'utilisateur' | 'agent', baseVersion?: number): PlanVersionDto {
      const parsed = planContentSchema.parse(content);
      return transaction(db, () => {
        const latest = Number(one(db, 'SELECT COALESCE(MAX(version),0) AS v FROM plan_versions WHERE project_id = ?', projectId)!.v);
        if (baseVersion !== undefined && baseVersion !== latest) {
          throw new DomainError('CONFLICT', `Le plan a changé (version ${latest}) : recharge avant d'enregistrer`, { latestVersion: latest });
        }
        const id = randomUUID();
        run(db, 'INSERT INTO plan_versions (id, project_id, version, author, status, content, created_at) VALUES (?,?,?,?,?,?,?)',
          id, projectId, latest + 1, author, author === 'agent' ? 'propose' : 'brouillon', JSON.stringify(parsed), now());
        const st = one(db, 'SELECT state FROM projects WHERE id = ?', projectId)!.state;
        if (st === 'brouillon' || st === 'questions_en_attente') projects.setState(projectId, 'plan_a_valider');
        else projects.touch(projectId);
        return planDto(one(db, 'SELECT * FROM plan_versions WHERE id = ?', id)!);
      });
    },
  };

  // ---------- Événements ----------
  const eventDto = (r: Row): EventDto => ({ runId: r.run_id, seq: r.seq, type: r.type, payload: JSON.parse(r.payload), createdAt: r.created_at });
  const events = {
    /** Numéro croissant par exécution, attribué dans une écriture atomique. */
    append(runId: string, type: string, payload: unknown): EventDto {
      const exec = () => {
        const seq = Number(one(db, 'SELECT COALESCE(MAX(seq),0)+1 AS s FROM run_events WHERE run_id = ?', runId)!.s);
        run(db, 'INSERT INTO run_events (run_id, seq, type, payload, created_at) VALUES (?,?,?,?,?)', runId, seq, type, JSON.stringify(payload ?? {}), now());
        return eventDto(one(db, 'SELECT * FROM run_events WHERE run_id = ? AND seq = ?', runId, seq)!);
      };
      return transaction(db, exec);
    },
    /** Dernier événement d'un type donné pour une exécution. */
    latest(runId: string, type: string): EventDto | undefined {
      const r = one(db, 'SELECT * FROM run_events WHERE run_id = ? AND type = ? ORDER BY seq DESC LIMIT 1', runId, type);
      return r ? eventDto(r) : undefined;
    },
    list(runId: string, afterSeq = 0, limit = 500): EventDto[] {
      return q(db, 'SELECT * FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?', runId, afterSeq, limit).map(eventDto);
    },
  };

  // ---------- Exécutions (file persistante) ----------
  const getRunRow = (id: string) => one(db, 'SELECT * FROM runs WHERE id = ?', id);

  const runs = {
    get(id: string): RunDto | undefined { const r = getRunRow(id); return r ? runDto(r) : undefined; },
    getInput(id: string): unknown { const r = getRunRow(id); return r ? JSON.parse(r.input) : undefined; },
    getResult(id: string): unknown { const row = getRunRow(id); return row?.result ? JSON.parse(row.result) : null; },
    listForProject(projectId: string, limit = 50): RunDto[] {
      return q(db, 'SELECT * FROM runs WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?', projectId, limit).map(runDto);
    },

    enqueue(a: { projectId: string; step: RunStep; provider: ProviderId; input?: unknown; guide?: { version: string | null; digest: string | null } }): RunDto {
      return transaction(db, () => {
        const p = one(db, 'SELECT state FROM projects WHERE id = ?', a.projectId);
        if (!p) throw new DomainError('NOT_FOUND', 'Projet introuvable');
        if (projects.hasOpenRun(a.projectId)) throw new DomainError('RUN_ALREADY_ACTIVE', 'Une tâche est déjà en cours pour ce projet');
        const working = STEP_PROJECT_STATES[a.step].working;
        if (!canTransitionProject(p.state, working)) throw new DomainError('INVALID_STATE', `Étape « ${a.step} » impossible depuis l'état « ${p.state} »`);
        const id = randomUUID();
        run(db, `INSERT INTO runs (id, project_id, step, provider, project_state_before, guide_version, guide_digest, input, created_at)
          VALUES (?,?,?,?,?,?,?,?,?)`, id, a.projectId, a.step, a.provider, p.state, a.guide?.version ?? null, a.guide?.digest ?? null, JSON.stringify(a.input ?? {}), now());
        projects.setState(a.projectId, working);
        events.append(id, 'run.queued', { step: a.step });
        return runDto(getRunRow(id)!);
      });
    },

    /** Réservation atomique de la plus ancienne tâche éligible (aucune autre occupante pour le projet). */
    claimNext(workerId: string): RunDto | undefined {
      return transaction(db, () => {
        const cand = one(db, `SELECT r.id FROM runs r WHERE r.state = 'en_attente'
          AND NOT EXISTS (SELECT 1 FROM runs o WHERE o.project_id = r.project_id AND o.modifies_project = 1 AND o.state IN ('active','attente_utilisateur'))
          ORDER BY r.created_at, r.rowid LIMIT 1`);
        if (!cand) return undefined;
        const t = now();
        const res = run(db, `UPDATE runs SET state = 'active', claimed_by = ?, heartbeat_at = ?, started_at = COALESCE(started_at, ?) WHERE id = ? AND state = 'en_attente'`, workerId, t, t, cand.id);
        if (Number(res.changes) !== 1) return undefined;
        events.append(cand.id, 'run.started', { workerId });
        return runDto(getRunRow(cand.id)!);
      });
    },

    /** Battement de vie. Retourne false si la tâche n'appartient plus à ce worker. */
    heartbeat(id: string, workerId: string): boolean {
      const r = run(db, `UPDATE runs SET heartbeat_at = ? WHERE id = ? AND claimed_by = ? AND state = 'active'`, now(), id, workerId);
      return Number(r.changes) === 1;
    },

    /** Relais vers un autre agent (quota atteint) : la tâche reste active, la session de l'ancien agent est oubliée. */
    switchProvider(id: string, to: ProviderId, reason: string): RunDto {
      return transaction(db, () => {
        const r = getRunRow(id);
        if (!r) throw new DomainError('NOT_FOUND', 'Exécution introuvable');
        run(db, 'UPDATE runs SET provider = ?, external_session_id = NULL WHERE id = ?', to, id);
        events.append(id, 'run.provider_switched', { from: r.provider, to, reason: reason.slice(0, 500) });
        return runDto(getRunRow(id)!);
      });
    },

    cancelRequested(id: string): boolean { return !!getRunRow(id)?.cancel_requested_at; },

    recordSession(id: string, sessionId: string): void {
      run(db, 'UPDATE runs SET external_session_id = ? WHERE id = ?', sessionId, id);
    },

    /** Transition générique validée. */
    transition(id: string, to: RunState, extra: { error?: string; result?: unknown } = {}): RunDto {
      return transaction(db, () => {
        const r = getRunRow(id);
        if (!r) throw new DomainError('NOT_FOUND', 'Exécution introuvable');
        if (!canTransitionRun(r.state, to)) throw new DomainError('INVALID_STATE', `Transition d'exécution interdite : ${r.state} → ${to}`);
        const terminal = to === 'reussie' || to === 'echouee' || to === 'annulee';
        run(db, `UPDATE runs SET state = ?, error = COALESCE(?, error), result = COALESCE(?, result),
          finished_at = CASE WHEN ? THEN ? ELSE finished_at END,
          claimed_by = CASE WHEN ? THEN NULL ELSE claimed_by END,
          heartbeat_at = CASE WHEN ? THEN NULL ELSE heartbeat_at END WHERE id = ?`,
          to, extra.error ?? null, extra.result === undefined ? null : JSON.stringify(extra.result),
          terminal ? 1 : 0, now(), terminal || to === 'en_attente' ? 1 : 0, terminal || to === 'en_attente' ? 1 : 0, id);
        return runDto(getRunRow(id)!);
      });
    },

    fail(id: string, code: string, message: string): RunDto {
      return transaction(db, () => {
        const r = getRunRow(id);
        if (!r) throw new DomainError('NOT_FOUND', 'Exécution introuvable');
        if (['reussie', 'echouee', 'annulee'].includes(r.state)) return runDto(r);
        runs.transition(id, 'echouee', { error: `${code}: ${message}` });
        events.append(id, 'run.failed', { code, message });
        const working = STEP_PROJECT_STATES[r.step as RunStep].working;
        const p = one(db, 'SELECT state FROM projects WHERE id = ?', r.project_id);
        if (p && p.state === working && canTransitionProject(p.state, 'erreur')) projects.setState(r.project_id, 'erreur');
        return runDto(getRunRow(id)!);
      });
    },

    /** Succès : uniquement si le résultat respecte le contrat, sinon échec explicite. */
    complete(id: string, result: unknown): RunDto {
      return transaction(db, () => {
        const r = getRunRow(id);
        if (!r) throw new DomainError('NOT_FOUND', 'Exécution introuvable');
        const input = JSON.parse(r.input);
        if (r.step === 'generation' && result && typeof result === 'object'
          && 'reusePreviousModules' in result && result.reusePreviousModules === true) {
          const previous = courseSchema.safeParse(input.previousCourse);
          const course = 'course' in result ? result.course : null;
          if (!previous.success || !course || typeof course !== 'object' || !('modules' in course) || !Array.isArray(course.modules)) {
            return runs.fail(id, 'INVALID_COURSE', 'La retouche partielle exige un cours précédent et une liste de modules modifiés.');
          }
          const changed = new Set(course.modules.map((module) => module?.moduleId));
          result = {
            ...result,
            course: { ...course, modules: [...course.modules, ...previous.data.modules.filter((module) => !changed.has(module.moduleId))] },
          };
        }
        const parsed = runResultSchema.safeParse(result);
        if (!parsed.success) {
          return runs.fail(id, 'CONTRACT_VIOLATION', 'Résultat non conforme au contrat : ' + parsed.error.issues.map((i) => `${i.path.join('.') || 'résultat'} ${i.message}`).join('; '));
        }
        const guided = one(db, 'SELECT project_id FROM learning_creation WHERE run_id = ?', id);
        if (guided && r.step === 'plan') {
          const proposal = one(db, "SELECT payload FROM run_events WHERE run_id = ? AND type = 'plan.proposed' ORDER BY seq DESC LIMIT 1", id);
          if (!proposal) return runs.fail(id, 'NO_PLAN', 'L’agent n’a fourni aucun plan pédagogique.');
          const plan = planContentSchema.parse(JSON.parse(proposal.payload).plan);
          const sources = new Set(documents.list(r.project_id).map((document) => document.id));
          if (plan.modules.length === 0 || plan.modules.some((module) => module.sources.some((source) => !sources.has(source.documentId)))) {
            return runs.fail(id, 'INVALID_PLAN', 'Le plan est vide ou fait référence à une source introuvable.');
          }
          plans.save(r.project_id, plan, 'agent');
        }
        const { course, ...resultData } = parsed.data;
        if (r.step === 'generation' && parsed.data.site && !course) {
          const site = parsed.data.site;
          const plan = planContentSchema.safeParse(input.approvedPlan);
          if (!guided || !plan.success || !site.location || !site.moduleIds) {
            return runs.fail(id, 'INVALID_SITE', 'Le site n’a pas été contrôlé ou son plan validé est absent.');
          }
          const planned = plan.data.modules.map((module) => module.id);
          const built = new Set(site.moduleIds);
          const missing = planned.filter((moduleId) => !built.has(moduleId));
          if (missing.length || built.size !== planned.length) {
            return runs.fail(id, 'INVALID_SITE', `Les modules du site ne correspondent pas au plan validé${missing.length ? ` (absents : ${missing.join(', ')})` : ''}.`);
          }
          siteVersions.create(r.project_id, id, { kind: 'static', title: site.title ?? 'Parcours', moduleIds: site.moduleIds, plan: plan.data }, site.location);
        } else if (r.step === 'generation') {
          const plan = planContentSchema.safeParse(input.approvedPlan);
          if (!guided || !course || !plan.success) {
            return runs.fail(id, 'INVALID_COURSE', 'Le cours ou son plan validé est absent.');
          }
          const actual = new Map(course.modules.map((module) => [module.moduleId, module]));
          for (const module of plan.data.modules) {
            const generated = actual.get(module.id);
            if (!generated) return runs.fail(id, 'INVALID_COURSE', `Module manquant : ${module.title} (${module.id}).`);
            const expected = new Map(module.activities.map((activity) => [activity.id, activity]));
            for (const activity of generated.activities) {
              const planned = expected.get(activity.activityId);
              if (!planned) return runs.fail(id, 'INVALID_COURSE', `Activité hors plan dans ${module.title} : ${activity.activityId}.`);
              const isQuiz = activity.kind === 'quiz' || activity.kind === 'quiz_series';
              const matches = planned.type === 'lecture' ? activity.kind === 'lecture'
                : planned.type === 'quiz' ? isQuiz : activity.kind !== 'lecture';
              if (!matches) {
                return runs.fail(id, 'INVALID_COURSE', `Format incorrect pour « ${planned.title} » (${planned.id}) dans « ${module.title} » : ${activity.kind} pour une activité de type ${planned.type}.`);
              }
              expected.delete(activity.activityId);
            }
            if (expected.size) {
              return runs.fail(id, 'INVALID_COURSE', `Activités manquantes dans ${module.title} : ${[...expected.keys()].join(', ')}.`);
            }
          }
          if (actual.size !== plan.data.modules.length) {
            return runs.fail(id, 'INVALID_COURSE', 'Le cours contient des modules absents du plan validé.');
          }
          siteVersions.create(r.project_id, id, { course, plan: plan.data }, null);
        }
        runs.transition(id, 'reussie', { result: resultData });
        events.append(id, 'run.succeeded', { summary: parsed.data.summary });
        const target = STEP_PROJECT_STATES[r.step as RunStep];
        const p = one(db, 'SELECT state FROM projects WHERE id = ?', r.project_id);
        // Une analyse sans question restante débouche directement sur le plan à valider.
        const success = r.step === 'generation' && guided ? 'apercu_pret'
          : r.step === 'analyse' && questions.pendingCount(r.project_id) === 0 ? 'plan_a_valider' : target.success;
        if (p && p.state === target.working) projects.setState(r.project_id, success);
        return runDto(getRunRow(id)!);
      });
    },

    setAwaitingUser(id: string): RunDto {
      return transaction(db, () => {
        if (questions.pendingCountForRun(id) === 0) throw new DomainError('INVALID_STATE', 'Aucune question en attente pour cette exécution');
        const dto = runs.transition(id, 'attente_utilisateur');
        events.append(id, 'run.awaiting_user', {});
        const r = getRunRow(id)!;
        if (STEP_PROJECT_STATES[r.step as RunStep].working === 'analyse') {
          const p = one(db, 'SELECT state FROM projects WHERE id = ?', r.project_id)!;
          if (p.state === 'analyse') projects.setState(r.project_id, 'questions_en_attente');
        }
        return dto;
      });
    },

    /**
     * Reprise après réponses : une exécution en attente de l'utilisateur, dont toutes les questions
     * ont reçu une réponse, repasse dans la file ; le worker la reprend avec un contexte explicite.
     */
    requestResume(id: string): RunDto | undefined {
      return transaction(db, () => {
        const r = getRunRow(id);
        if (!r || r.state !== 'attente_utilisateur' || questions.pendingCountForRun(id) > 0) return undefined;
        runs.transition(id, 'en_attente');
        run(db, 'UPDATE runs SET resume_count = resume_count + 1 WHERE id = ?', id);
        events.append(id, 'run.resumed', {});
        const working = STEP_PROJECT_STATES[r.step as RunStep].working;
        const p = one(db, 'SELECT state FROM projects WHERE id = ?', r.project_id);
        if (p && p.state !== working && canTransitionProject(p.state, working)) projects.setState(r.project_id, working);
        return runDto(getRunRow(id)!);
      });
    },

    /** Réponses déjà données pour les questions d'une exécution (contexte de reprise). */
    answersForRun(id: string): { questionId: string; answer: string | string[] }[] {
      return q(db, `SELECT id, answer FROM questions WHERE run_id = ? AND status = 'repondue' ORDER BY created_at, id`, id)
        .map((x) => ({ questionId: x.id as string, answer: JSON.parse(x.answer) }));
    },

    /** Annulation : immédiate si en attente, sinon demandée au worker (qui interrompt l'agent). */
    cancel(id: string): RunDto {
      return transaction(db, () => {
        const r = getRunRow(id);
        if (!r) throw new DomainError('NOT_FOUND', 'Exécution introuvable');
        if (['reussie', 'echouee', 'annulee'].includes(r.state)) throw new DomainError('INVALID_STATE', 'Exécution déjà terminée');
        if (r.state === 'active') {
          run(db, 'UPDATE runs SET cancel_requested_at = ? WHERE id = ?', now(), id);
          return runDto(getRunRow(id)!);
        }
        return runs.finalizeCancel(id);
      });
    },

    finalizeCancel(id: string): RunDto {
      return transaction(db, () => {
        const r = getRunRow(id)!;
        runs.transition(id, 'annulee');
        events.append(id, 'run.cancelled', {});
        const working = STEP_PROJECT_STATES[r.step as RunStep].working;
        const p = one(db, 'SELECT state FROM projects WHERE id = ?', r.project_id);
        const before = r.project_state_before as ProjectState | null;
        if (p && p.state === working && before) {
          run(db, 'UPDATE projects SET state = ?, updated_at = ? WHERE id = ?', before, now(), r.project_id);
        }
        return runDto(getRunRow(id)!);
      });
    },

    /** Détecte les tâches actives sans battement de vie récent et les marque échouées. */
    reapStale(staleAfterMs: number, nowMs = Date.now()): RunDto[] {
      const cutoff = new Date(nowMs - staleAfterMs).toISOString();
      const stale = q(db, `SELECT id FROM runs WHERE state = 'active' AND (heartbeat_at IS NULL OR heartbeat_at < ?)`, cutoff);
      return stale.map((s) => {
        events.append(s.id, 'run.interrupted', { reason: 'heartbeat_lost' });
        return runs.fail(s.id, 'RUN_INTERRUPTED', 'Tâche interrompue : battement de vie perdu (worker arrêté ou redémarré)');
      });
    },
  };

  // ---------- Ingestion d'événements d'agent ----------
  const ingest = {
    /** Valide l'événement (schéma partagé), le journalise et persiste ses effets (question, plan). */
    agentEvent(runId: string, raw: unknown): EventDto {
      const ev: AgentEvent = agentEventSchema.parse(raw);
      return transaction(db, () => {
        const r = getRunRow(runId);
        if (!r) throw new DomainError('NOT_FOUND', 'Exécution introuvable');
        if (ev.type === 'question.requested') {
          const p = ev.payload;
          questions.create(r.project_id, runId, { id: p.questionId, kind: p.kind, prompt: p.prompt, options: p.options });
        } else if (ev.type === 'plan.proposed' && !one(db, 'SELECT project_id FROM learning_creation WHERE run_id = ?', runId)) {
          plans.save(r.project_id, ev.payload.plan, 'agent');
        }
        return events.append(runId, ev.type, ev.payload);
      });
    },
    platformEvent(runId: string, raw: PlatformEvent): EventDto {
      const ev = platformEventSchema.parse(raw);
      return events.append(runId, ev.type, ev.payload);
    },
  };

  // ---------- Versions de site (publiées = immuables) ----------
  const siteVersions = {
    create(projectId: string, runId: string | null, manifest: unknown, location: string | null) {
      return transaction(db, () => {
        const v = Number(one(db, 'SELECT COALESCE(MAX(version),0)+1 AS v FROM site_versions WHERE project_id = ?', projectId)!.v);
        const id = randomUUID();
        run(db, 'INSERT INTO site_versions (id, project_id, run_id, version, manifest, location, created_at) VALUES (?,?,?,?,?,?,?)', id, projectId, runId, v, JSON.stringify(manifest ?? {}), location, now());
        return siteVersions.get(id)!;
      });
    },
    forRun(runId: string) {
      const row = one(db, 'SELECT id, version FROM site_versions WHERE run_id = ?', runId);
      return row ? { id: row.id as string, version: row.version as number } : null;
    },
    get(id: string) {
      const r = one(db, 'SELECT * FROM site_versions WHERE id = ?', id);
      return r ? { id: r.id as string, projectId: r.project_id as string, version: r.version as number, state: r.state as string, manifest: JSON.parse(r.manifest), location: r.location as string | null, createdAt: r.created_at as string, publishedAt: r.published_at as string | null } : undefined;
    },
    list(projectId: string) {
      return q(db, 'SELECT id FROM site_versions WHERE project_id = ? ORDER BY version DESC', projectId).map((r) => siteVersions.get(r.id)!);
    },
    publish(id: string) {
      return transaction(db, () => {
        const v = siteVersions.get(id);
        if (!v) throw new DomainError('NOT_FOUND', 'Version introuvable');
        run(db, `UPDATE site_versions SET state = 'publiee', published_at = ? WHERE id = ?`, now(), id);
        run(db, 'UPDATE projects SET published_version_id = ?, updated_at = ? WHERE id = ?', id, now(), v.projectId);
        return siteVersions.get(id)!;
      });
    },
  };

  // ---------- Progression (indépendante des fichiers générés) ----------
  const progress = {
    upsert(userId: string, projectId: string, moduleId: string, signature: string, data: unknown, siteVersionId: string | null = null) {
      run(db, `INSERT INTO progress (user_id, project_id, module_id, module_signature, site_version_id, data, updated_at) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(user_id, project_id, module_id) DO UPDATE SET module_signature = excluded.module_signature, site_version_id = excluded.site_version_id, data = excluded.data, updated_at = excluded.updated_at`,
        userId, projectId, moduleId, signature, siteVersionId, JSON.stringify(data ?? {}), now());
    },
    list(userId: string, projectId: string) {
      return q(db, 'SELECT * FROM progress WHERE user_id = ? AND project_id = ?', userId, projectId)
        .map((r) => ({ moduleId: r.module_id as string, signature: r.module_signature as string, siteVersionId: r.site_version_id as string | null, data: JSON.parse(r.data), updatedAt: r.updated_at as string }));
    },
  };

  return { users, tokens, preferences, projects, documents, profiles, questions, plans, runs, events, ingest, siteVersions, progress, db };
}
