# Déploiement (exemples, rien n'est installé automatiquement)

Ces fichiers sont des **modèles** à adapter. Ils ne modifient ni nginx, ni les DNS, ni les services du serveur.

- `learning-labs-api.service` / `learning-labs-worker.service` : unités systemd, exécutées par un utilisateur **non-root** dédié.
- En production : `NODE_ENV=production`, `AUTH_MODE=proxy`, `PROXY_SHARED_SECRET` (≥ 16 caractères) fourni via un `EnvironmentFile` en 0600, et un reverse proxy authentifié qui supprime puis réinjecte les en-têtes d'identité.
- Garder `DATA_DIR` hors de tout dossier servi publiquement.
