export const id = '0001_init';
export const sql = `
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  external_id TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'brouillon' CHECK (state IN
    ('brouillon','analyse','questions_en_attente','plan_a_valider','prototype','generation','verification','apercu_pret','publie','erreur','archive')),
  archived_from_state TEXT,
  visibility TEXT NOT NULL DEFAULT 'prive' CHECK (visibility IN ('prive','non_liste','public')),
  published_version_id TEXT REFERENCES site_versions(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);
CREATE INDEX idx_projects_owner ON projects(owner_id, updated_at DESC);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('pdf','markdown','texte')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  sha256 TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  analysis_state TEXT NOT NULL DEFAULT 'en_attente' CHECK (analysis_state IN ('en_attente','en_cours','analyse','erreur')),
  created_at TEXT NOT NULL,
  UNIQUE (project_id, sha256)
);
CREATE INDEX idx_documents_project ON documents(project_id);

-- Préférences DÉCLARÉES par l'utilisateur (jamais écrites par l'IA).
CREATE TABLE learning_profiles (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Hypothèses de l'IA, séparées des préférences déclarées.
CREATE TABLE profile_hypotheses (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  field TEXT NOT NULL,
  value TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposee' CHECK (status IN ('proposee','acceptee','rejetee')),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_hypotheses_project ON profile_hypotheses(project_id);

CREATE TABLE questions (
  id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('choix_unique','choix_multiple','texte_libre')),
  prompt TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  answer TEXT,
  status TEXT NOT NULL DEFAULT 'en_attente' CHECK (status IN ('en_attente','repondue')),
  created_at TEXT NOT NULL,
  answered_at TEXT,
  PRIMARY KEY (project_id, id)
);

CREATE TABLE plan_versions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  author TEXT NOT NULL CHECK (author IN ('utilisateur','agent')),
  status TEXT NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','propose','valide')),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, version)
);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  step TEXT NOT NULL CHECK (step IN ('analyse','plan','prototype','generation','verification','revision')),
  provider TEXT NOT NULL CHECK (provider IN ('codex','claude_code')),
  state TEXT NOT NULL DEFAULT 'en_attente' CHECK (state IN ('en_attente','active','attente_utilisateur','reussie','echouee','annulee')),
  modifies_project INTEGER NOT NULL DEFAULT 1 CHECK (modifies_project IN (0,1)),
  project_state_before TEXT,
  external_session_id TEXT,
  guide_version TEXT,
  guide_digest TEXT,
  input TEXT NOT NULL DEFAULT '{}',
  result TEXT,
  error TEXT,
  claimed_by TEXT,
  heartbeat_at TEXT,
  cancel_requested_at TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX idx_runs_queue ON runs(state, created_at);
CREATE INDEX idx_runs_project ON runs(project_id, created_at DESC);
-- Une seule tâche modifiant un projet peut occuper le projet à la fois.
CREATE UNIQUE INDEX ux_runs_one_occupying_per_project
  ON runs(project_id) WHERE modifies_project = 1 AND state IN ('active','attente_utilisateur');

CREATE TABLE run_events (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  type TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE site_versions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  state TEXT NOT NULL DEFAULT 'brouillon' CHECK (state IN ('brouillon','apercu','publiee')),
  manifest TEXT NOT NULL DEFAULT '{}',
  location TEXT,
  created_at TEXT NOT NULL,
  published_at TEXT,
  UNIQUE (project_id, version)
);
-- Une version publiée est immuable.
CREATE TRIGGER trg_site_versions_immutable_update BEFORE UPDATE ON site_versions
  WHEN OLD.state = 'publiee'
BEGIN SELECT RAISE(ABORT, 'Version publiée immuable'); END;
CREATE TRIGGER trg_site_versions_immutable_delete BEFORE DELETE ON site_versions
  WHEN OLD.state = 'publiee'
BEGIN SELECT RAISE(ABORT, 'Version publiée immuable'); END;

-- Progression : indépendante des fichiers générés, rattachée à une signature de module.
CREATE TABLE progress (
  user_id TEXT NOT NULL REFERENCES users(id),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  module_id TEXT NOT NULL,
  module_signature TEXT NOT NULL,
  site_version_id TEXT REFERENCES site_versions(id) ON DELETE SET NULL,
  data TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, project_id, module_id)
);
`;
