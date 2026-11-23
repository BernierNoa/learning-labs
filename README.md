# Learning Labs

Plateforme qui transforme des cours et des documents en sites d'apprentissage personnalisés.
Learning Labs transforme un profil d’apprentissage et des documents en parcours interactif. Claude Code réalise l’analyse, propose le plan pédagogique et génère une première version du site. Chaque étape demande une validation dans le projet.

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
| Connecteurs IA | interface commune + adaptateurs désactivés (`packages/agent-adapters`) |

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
| `AGENT_PROVIDER` | `none` | fournisseur par défaut : `none`, `codex`, `claude_code`, `antigravity` |
| `AGENT_FALLBACK` | `1` | `1`/`0` : relais automatique vers un autre agent disponible quand le quota de l'agent est atteint |
| `AGENT_ENABLED_PROVIDERS`, `ANTIGRAVITY_BIN` | —, `agy` | connecteurs supplémentaires activés (ex. `antigravity`) et chemin de la CLI `agy` |
| `AGENT_SKILL_NAME`, `AGENT_SKILL_SOURCE` | `build-learning-sites`, `https://github.com/BernierNoa/learning-site-skills` | skill à vérifier / télécharger par l'agent au lancement |
| `PEDAGOGY_GUIDE_PATH`, `PEDAGOGY_GUIDE_VERSION` | — | guide pédagogique futur (seule l'empreinte/version est enregistrée) |

## Activer Claude Code pour la création du parcours

Le connecteur lance `claude -p` en mode non interactif, sous un utilisateur **non-root**, dans un espace de travail isolé par exécution. L'agent écrit `events.jsonl` (questions, plan proposé…) et `result.json` ; la plateforme valide tout avec les schémas partagés. Outils autorisés : Read, Write, Edit, Glob, Grep, Skill (pas de shell).

```bash
# 1. une fois, en tant que l'utilisateur de l'agent (connexion interactive, impossible à automatiser) :
sudo -iu learning-labs claude login
# 2. configuration (.env) :
AGENT_PROVIDER=claude_code
AGENT_RUN_AS_USER=learning-labs
CLAUDE_BIN=/home/learning-labs/.local/bin/claude
WORKSPACES_DIR=/var/lib/learning-labs/workspaces
# 3. lancer le worker en root (il abaisse les privilèges pour l'agent) ou en tant que learning-labs.
```

Skill : avant chaque tâche, le worker vérifie `~/.claude/skills/build-learning-sites/` de l'utilisateur de l'agent ; s'il manque, il le télécharge depuis `AGENT_SKILL_SOURCE` (clone git avec les identifiants GitHub **du worker**, jamais ceux de l'agent, le dépôt pouvant être privé). Le parcours prend en charge l’analyse, le plan et la génération. Une retouche du site produit une nouvelle version à examiner. Tant que Claude Code n'est pas connecté, les Réglages affichent la raison exacte.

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
- Depuis le projet, **Créer mon parcours avec l’IA** lance le suivi des trois étapes. Valider le profil déclenche le plan. Valider le plan déclenche la génération d’un aperçu interactif privé.
- Le site validé est disponible dans **Aperçu du site**. Les exercices à choix donnent un retour et un corrigé. Les exercices ouverts proposent des critères d’auto-évaluation. Les retouches créent une nouvelle version à valider.
- Refus explicite `409 Connecteur non configuré` pour toute fonction nécessitant l'agent quand aucun connecteur n’est disponible.

## À implémenter

- Adaptateur Codex et étapes autonomes de prototypage et de vérification.
- Extraction du contenu des documents (états d'analyse).
- Publication publique.
- Progression d'apprentissage côté site publié (tables et dépôt prêts, pas d'API).
- Authentification multi-utilisateur réelle.

Architecture : `docs/architecture.md`. Exemples de déploiement (non installés) : `deploy/`.

## Utiliser Antigravity (`agy`) à la place de Claude Code

Ajouter `AGENT_ENABLED_PROVIDERS=antigravity` (et `ANTIGRAVITY_BIN` si `agy` n'est pas dans le `PATH` de l'utilisateur de l'agent), puis redémarrer l'API et le worker (la migration 0007 élargit `runs.provider`). Le connecteur n'est disponible que si `agy` est installé **et connecté** pour `AGENT_RUN_AS_USER` : la disponibilité est testée avec `agy models`, qui échoue tant que l'utilisateur n'est pas connecté (se connecter en lançant `agy` sans argument). Quand au moins deux agents sont disponibles, la page « Créer mon parcours avec l'IA » propose un sélecteur « Agent IA » (choix mémorisé dans le navigateur) ; sinon le fournisseur par défaut est utilisé. Le choix est enregistré dans chaque tâche (`provider`).

Le skill est cherché dans `~/.gemini/config/skills/build-learning-sites/` ; s'il manque, il est repris de `~/.claude/skills/` (ou `~/.codex/skills/`), sinon téléchargé depuis `AGENT_SKILL_SOURCE`.

Confinement : `agy` n'a pas d'option pour limiter ses outils et les droits globaux de l'utilisateur s'appliquent aussi en mode non interactif. Chaque espace de travail reçoit donc un hook `PreToolUse` (`.agents/hooks.json`) qui n'autorise que lire et écrire des fichiers : écriture limitée à l'espace de travail (hors `.agents`), lecture en plus du dossier du skill ; shell, web, navigateur et sous-agents sont refusés. Voir `docs/architecture.md`.
