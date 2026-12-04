# Sécurité

## Signaler une faille

Merci de **ne pas ouvrir d'issue publique** pour une faille de sécurité.

Utilise le signalement privé de GitHub : onglet **Security → Report a vulnerability** de ce dépôt (« Private vulnerability reporting »). Décris le problème, comment le reproduire et son impact.

Projet personnel : je réponds quand je peux, sans délai garanti.

## Périmètre

- **API et authentification** (`apps/api`) : mode `proxy` (secret partagé + en-têtes d'identité + `TRUSTED_PROXY_IPS`), protection CSRF par `Origin`, isolement par propriétaire.
- **Serveur MCP** (`apps/api/src/mcp.ts`) : jetons Bearer hachés (SHA-256), expiration, révocation, refus des en-têtes `Origin` navigateur et des en-têtes proxy.
- **Stockage des documents** (`apps/api/src/storage.ts`) : contrôle des types, noms internes générés, aucun accès public aux originaux.
- **Exécution et confinement des agents** (`packages/agent-adapters`) : utilisateur non-root, outils restreints (Claude Code) ou hook `PreToolUse` (Antigravity), espaces de travail isolés, traitement des documents sources comme données non fiables.
- **Validation et service des sites générés** (`packages/agent-adapters/src/site-bundle.ts`) : contrôles statiques, CSP restrictive, refus des liens symboliques et ressources externes.

## Limites connues du modèle de menace

- **Usage prévu** : plateforme auto-hébergée mono-utilisateur derrière un reverse proxy authentifié (ex. Authelia). `AUTH_MODE=dev` est interdit en production (`NODE_ENV=production` refuse de démarrer).
- **Sites générés en même origine** : le JavaScript d'un site généré est contrôlé statiquement et servi avec une CSP restrictive, mais s'exécute actuellement sur la même origine que l'application. Avant tout déploiement multi-utilisateur, les aperçus doivent être servis depuis une origine distincte ou un `iframe sandbox` strict.
- **Déploiement** : `DATA_DIR` et `.env` (permissions `0600`) doivent rester hors de tout répertoire servi publiquement.
