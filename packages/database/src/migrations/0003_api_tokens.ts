export const id = '0003_api_tokens';
export const sql = `
-- Jetons d'accès programmatique (MCP). Seul le hachage SHA-256 est conservé : le jeton n'est montré qu'à sa création.
CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL CHECK (scope IN ('read','write')),
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX idx_api_tokens_user ON api_tokens(user_id);
`;
