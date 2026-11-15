export const id = '0004_learning_creation';

export const sql = `
CREATE TABLE learning_creation (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES runs(id),
  approved_profile TEXT
);
`;
