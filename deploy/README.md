# Déploiement (modèles)

Exemple de déploiement sous `https://example.com/learning/` derrière un reverse proxy authentifié (ex. Authelia).

- Code : `/opt/learning-labs` (clone de ce dépôt) ; construction : `npm ci && WEB_BASE=/learning/ npm run build`.
- `.env.production.example` → `.env` (0600) ; `PROXY_SHARED_SECRET` généré avec `openssl rand -hex 32`.
- `learning-labs-api.service` / `learning-labs-worker.service` : unités systemd (utilisateur `learning-labs`, port local 3030).
- `nginx-learning.conf.example` : snippet nginx (le préfixe `/learning/` est retiré, identité fournie par Authelia).
- Mise à jour : `git pull && npm ci && WEB_BASE=/learning/ npm run build && sudo systemctl restart learning-labs-api learning-labs-worker`.
- Aucun fichier de ce dossier ne contient de secret.
