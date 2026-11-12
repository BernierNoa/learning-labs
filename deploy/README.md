# Déploiement (modèles)

Exemple de déploiement sous `https://example.com/learning/` derrière un reverse proxy authentifié (ex. Authelia).

- Code : `/opt/learning-labs` (clone de ce dépôt) ; construction : `npm ci && WEB_BASE=/learning/ npm run build`.
- `production.env.example` → `.env` (0600) ; `PROXY_SHARED_SECRET` généré avec `openssl rand -hex 32`.
- `learning-labs-api.service` / `learning-labs-worker.service` : unités systemd (utilisateur `learning-labs`, port local 3030).
- `nginx-learning.conf.example` : snippet nginx (le préfixe `/learning/` est retiré, identité fournie par Authelia).
- Mise à jour : `git -C /opt/learning-labs pull && chown -R learning-labs:learning-labs /opt/learning-labs`, puis en tant que learning-labs `npm ci && WEB_BASE=/learning/ npm run build`, puis `sudo systemctl restart learning-labs-api learning-labs-worker`.
- MCP : `/learning/mcp` est hors Authelia (jeton Bearer, `docs/mcp.md`) ; installer aussi `nginx-learning-mcp-zone.conf.example` dans `/etc/nginx/conf.d/learning-mcp.conf`.
- Aucun fichier de ce dossier ne contient de secret.
