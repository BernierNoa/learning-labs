# Déploiement (modèles)

Déploiement actuel : https://server.noabernier.fr/learning/ derrière le hub (Authelia).

- Code : `/home/noa/services/learning-labs` (clone de ce dépôt) ; construction : `npm ci && WEB_BASE=/learning/ npm run build`.
- `production.env.example` → `.env` (0600) ; `PROXY_SHARED_SECRET` généré avec `openssl rand -hex 32`.
- `learning-labs-api.service` / `learning-labs-worker.service` : unités systemd (utilisateur `noa`, port local 3030).
- `nginx-learning.conf.example` : snippet nginx (le préfixe `/learning/` est retiré, identité fournie par Authelia).
- Mise à jour (en root, car le clone utilise les identifiants GitHub de root) : `git -C /home/noa/services/learning-labs pull && chown -R noa:noa /home/noa/services/learning-labs`, puis en tant que noa `npm ci && WEB_BASE=/learning/ npm run build`, puis `sudo systemctl restart learning-labs-api learning-labs-worker`.
- MCP : `/learning/mcp` est hors Authelia (jeton Bearer, `docs/mcp.md`) ; installer aussi `nginx-learning-mcp-zone.conf.example` dans `/etc/nginx/conf.d/learning-mcp.conf`.
- Aucun fichier de ce dossier ne contient de secret.
