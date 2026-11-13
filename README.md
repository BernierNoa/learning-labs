# Learning Labs

Plateforme qui transforme des cours et des documents en sites d'apprentissage personnalisés.
Cette première étape fournit le **socle** : API, base de données, file de tâches, interface de gestion et contrats des connecteurs d'agents. **La génération de sites n’est pas encore implémentée**. Par défaut, les connecteurs sont désactivés ; Claude Code peut être activé pour les étapes « analyse » et « plan ». Codex reste non configuré.

## Stack

| Rôle | Technologie |
|---|---|
| Langage | TypeScript (npm workspaces, un seul `package-lock.json`) |
| Interface | React + Vite (`apps/web`) |
| API | Node.js + Fastify (`apps/api`) |
| Base | SQLite intégré à Node (`node:sqlite`), migrations versionnées (`packages/database`) |
| Worker | processus séparé (`apps/worker`) qui lit la file persistée dans SQLite |
| Suivi des tâches | Server-Sent Events |
| Contrats | schémas zod partagés (`packages/contracts`) |
| Connecteurs IA | interface commune, Claude Code activable (analyse / plan), Codex désactivé (`packages/agent-adapters`) |

## Prérequis

- Node.js **≥ 22.13** (SQLite intégré ; Node affiche un avertissement « experimental » sans gravité)
- npm ≥ 10

## Installation et démarrage

```bash
npm install
cp .env.example .env        # optionnel : les valeurs par défaut fonctionnent en local
npm run migrate             # crée/met à jour la base (data/learning-labs.sqlite)
npm run dev                 # API + worker + web ensemble
```

Ou séparément :

```bash
npm run dev:api      # http://127.0.0.1:8787
npm run dev:worker
npm run dev:web      # http://localhost:5173 (proxy /api vers l'API)
```

> Un fichier `.env` à la racine est chargé automatiquement (les variables déjà définies dans l'environnement priment).
> L'API et le worker appliquent les migrations au démarrage ; `npm run migrate` permet de le faire explicitement.

Version construite :

```bash
npm run build        # web (apps/web/dist) + API et worker (apps/*/dist/main.js)
npm run start:api    # sert aussi le web construit
npm run start:worker
```

## Commandes

| Commande | Rôle |
|---|---|
| `npm run typecheck` | vérifie les types de tous les workspaces |
| `npm test` | tests Vitest (base, API, worker) |
| `npm run build` | construit web + API + worker |
| `npm run migrate` | applique les migrations |
| `npm run token -- create\|list\|revoke` | jetons d'accès MCP |

## Variables d'environnement

Voir `.env.example` (aucun secret). Principales :

| Variable | Défaut | Rôle |
|---|---|---|
| `HOST`, `API_PORT` | `127.0.0.1`, `8787` | écoute de l'API |
| `WEB_ORIGINS` | `http://localhost:5173,…` | origines autorisées (CORS + contrôle `Origin` des écritures) |
| `DATA_DIR` | `./data` | base, documents, espaces de travail (hors dossier public) |
| `DATABASE_PATH` | `$DATA_DIR/learning-labs.sqlite` | fichier SQLite |
| `AUTH_MODE` | `dev` | `dev` (utilisateur local unique) ou `proxy` |
| `PROXY_SHARED_SECRET`, `PROXY_USER_HEADER`, `PROXY_SECRET_HEADER`, `TRUSTED_PROXY_IPS` | — | mode proxy (voir `docs/architecture.md`) |
| `MAX_UPLOAD_BYTES` | `26214400` (25 Mio) | taille max par fichier |
| `MAX_DOCUMENTS_PER_PROJECT` | `50` | documents par projet |
| `WORKER_POLL_MS`, `WORKER_HEARTBEAT_MS`, `RUN_STALE_AFTER_MS` | `2000`, `5000`, `30000` | file de tâches |
| `AGENT_RUN_AS_USER`, `CLAUDE_BIN`, `WORKSPACES_DIR`, `AGENT_TIMEOUT_MS` | —, `claude`, `$DATA_DIR/workspaces`, 30 min | lancement de Claude Code sous un utilisateur non-root |
| `AGENT_PROVIDER` | `none` | `none`, `codex`, `claude_code` |
| `AGENT_SKILL_NAME`, `AGENT_SKILL_SOURCE` | `build-learning-sites`, `https://github.com/BernierNoa/learning-site-skills` | skill à vérifier / télécharger par l'agent au lancement |
| `PEDAGOGY_GUIDE_PATH`, `PEDAGOGY_GUIDE_VERSION` | — | guide pédagogique futur (seule l'empreinte/version est enregistrée) |

## Activer Claude Code (étapes « analyse » et « plan »)

Le connecteur lance `claude -p` en mode non interactif, sous un utilisateur **non-root**, dans un espace de travail isolé par exécution. L'agent écrit `events.jsonl` (questions, plan proposé…) et `result.json` ; la plateforme valide tout avec les schémas partagés. Outils autorisés : Read, Write, Edit, Glob, Grep, Skill (pas de shell).

```bash
# 1. une fois, en tant que l'utilisateur de l'agent (connexion interactive, impossible à automatiser) :
sudo -iu noa claude login
# 2. configuration (.env) :
AGENT_PROVIDER=claude_code
AGENT_RUN_AS_USER=noa
CLAUDE_BIN=/home/noa/.local/bin/claude
WORKSPACES_DIR=/home/noa/learning-labs-workspaces
# 3. lancer le worker en root (il abaisse les privilèges pour l'agent) ou en tant que noa.
```

Skill : avant chaque tâche, le worker vérifie `~/.claude/skills/build-learning-sites/` de l'utilisateur de l'agent ; s'il manque, il le télécharge depuis `AGENT_SKILL_SOURCE` (clone git avec les identifiants GitHub **du worker**, jamais ceux de l'agent, le dépôt pouvant être privé). Les autres étapes (prototype, génération, vérification, retouche) sont refusées avec `409 STEP_NOT_SUPPORTED`. Tant que Claude Code n'est pas connecté, les Réglages affichent la raison exacte.

## Serveur MCP (Claude distant)

Un Claude distant peut lire et piloter les projets via MCP (jeton Bearer, outils de lecture et d'écriture limitée, aucune suppression). Voir `docs/mcp.md` : création des jetons (`npm run token -- create --email …`), branchement (`claude mcp add --transport http …`), liste des outils et sécurité.

## Authentification

Usage actuel : **une seule personne**. En développement (`AUTH_MODE=dev`), tu es un utilisateur local unique, sans connexion ; les en-têtes d'identité sont ignorés. Garde `HOST=127.0.0.1`.
`NODE_ENV=production` **refuse de démarrer** avec `AUTH_MODE=dev`, et le mode `proxy` exige `PROXY_SHARED_SECRET`.

## Fonctions opérationnelles

- Projets : création, lecture, modification, archivage / désarchivage.
- Documents : dépôt (bouton + glisser-déposer), liste, suppression ; PDF / Markdown / texte uniquement, SHA-256, noms internes générés, aucun accès public aux originaux.
- Profil pédagogique : enregistrement automatique en brouillon, retrouvé après actualisation ; hypothèses IA stockées à part.
- Questions / réponses persistées (choix unique, multiple, texte libre).
- Plan pédagogique manuel versionné (modules, objectifs, prérequis, sources, activités ; détection de conflits et de cycles).
- File de tâches SQLite : réservation atomique, une tâche active par projet, battement de vie, détection des tâches interrompues, annulation, journal d'événements numérotés, SSE (`/api/projects/:id/runs/:runId/events/stream`).
- Reprise : quand toutes les questions d'une tâche sont répondues, elle repart dans la file et le worker appelle `adapter.resume` avec les réponses.
- Interface : événements en direct (SSE), annulation de tâche, désarchivage.
- Réglages et état des connecteurs (jamais de secret ni de chemin serveur exposé).
- Refus explicite `409 CONNECTOR_NOT_CONFIGURED` si le connecteur est indisponible ; `409 STEP_NOT_SUPPORTED` si l’étape demandée n’est pas prise en charge.

## À implémenter

- Connexion de Claude Code pour l'utilisateur de l'agent (`claude login`, manuel) puis essai réel ; adaptateur Codex ; étapes prototype / génération / vérification / retouche.
- Extraction du contenu des documents (états d'analyse).
- Génération et aperçu du site, publication, origine distincte pour les aperçus (les espaces de travail par exécution et le lancement de Claude Code sans root sont déjà implémentés).
- Progression d'apprentissage côté site publié (tables et dépôt prêts, pas d'API).
- Authentification multi-utilisateur réelle.

Architecture : `docs/architecture.md`. Exemples de déploiement (non installés) : `deploy/`.
