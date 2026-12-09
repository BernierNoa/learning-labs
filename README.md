# Learning Labs

[![CI](https://github.com/BernierNoa/learning-labs/actions/workflows/ci.yml/badge.svg)](https://github.com/BernierNoa/learning-labs/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Node >= 22.13](https://img.shields.io/badge/Node-%E2%89%A5%2022.13-339933)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6)

Plateforme web auto-hébergée qui transforme des cours et documents (PDF, Markdown, texte) en **sites d'apprentissage interactifs personnalisés**, en orchestrant des agents IA confinés autour du skill [**Learning Site Studio (`build-learning-sites`)**](https://github.com/BernierNoa/learning-site-skills).

Chaque étape clé (**analyse du profil → plan pédagogique → génération du site**) passe par un contrat de données validé et une approbation explicite de l'utilisateur.

## Aperçu

| Tableau de bord des projets | Parcours d'un projet |
|---|---|
| ![Tableau de bord Learning Labs](docs/images/accueil-desktop.png) | ![Vue projet Learning Labs](docs/images/projet-desktop.png) |

## Comment ça marche

1. **Documents & préférences** : dépôt de cours (PDF / Markdown / texte, vérifiés et stockés hors dossier public) et préférences d'apprentissage mémorisées par utilisateur.
2. **Analyse IA & questions ciblées** : l'agent pose des questions structurées (affichées dans l'interface, pas dans un terminal) et propose un profil pédagogique à valider.
3. **Plan pédagogique versionné** : découpage en modules, objectifs, prérequis et activités avec détection automatique des cycles et conflits.
4. **Génération & validation du site** : l'agent génère un site statique au format `build-learning-sites`, contrôlé statiquement (aucune ressource externe, `eval`, iframe ou lien symbolique), validé par `validate_course.py` avec boucle automatique de réparation, puis servi en aperçu protégé (CSP stricte).

## Architecture

```text
Navigateur ──► apps/web (React + Vite)
                 │  /api + SSE (événements en direct)
                 ▼
             apps/api (Fastify + serveur MCP) ──► SQLite (node:sqlite) ◄── apps/worker
                 │                                                              │
                 └─► DATA_DIR/documents (privé)        packages/agent-adapters ─┴─► Claude Code / Antigravity (agy)
```

- **Plateforme vs agents** : la plateforme possède l'état (projets, profil, questions, plans, tâches, versions). Les agents reçoivent un contexte explicite et émettent des événements structurés validés par Zod (`packages/contracts`).
- **Multi-agents confinés & relais de quota** : prise en charge de **Claude Code** (outils fichiers uniquement, sans shell) et **Antigravity (`agy`)** (confiné par hook `PreToolUse` `agy-guard.mjs`), avec **relais automatique** vers un autre agent disponible lorsqu'un quota est atteint et **boucle de contrôle/réparation** sur chaque sortie.
- **Serveur MCP** : un client Claude distant peut lire et piloter les projets via Streamable HTTP et jetons Bearer hachés (SHA-256). Voir [docs/mcp.md](docs/mcp.md).

Détails complets : [docs/architecture.md](docs/architecture.md).

## Stack

| Rôle | Technologie |
|---|---|
| Monorepo | TypeScript (npm workspaces, un seul `package-lock.json`) |
| Interface | React 18 + Vite (`apps/web`) |
| API & MCP | Node.js ≥ 22.13 + Fastify 5 + `@modelcontextprotocol/sdk` (`apps/api`) |
| Base de données | SQLite intégré à Node (`node:sqlite`, sans ORM), migrations versionnées (`packages/database`) |
| Worker | processus dédié (`apps/worker`) sur file SQLite persistée (`BEGIN IMMEDIATE`, heartbeat, détection de tâches figées) |
| Temps réel | Server-Sent Events (`/api/projects/:id/runs/:runId/events/stream`) |
| Contrats | schémas Zod partagés (`packages/contracts`) |
| Connecteurs IA | `ClaudeCodeAdapter`, `AntigravityAdapter` (`agy`), contrôle statique de bundle (`packages/agent-adapters`) |

## Prérequis

- **Node.js ≥ 22.13** (`node:sqlite` intégré)
- **npm ≥ 10**
- **Python 3** (pour exécuter `validate_course.py` du skill lors de la génération de sites)

## Installation et démarrage rapide

```bash
git clone https://github.com/BernierNoa/learning-labs.git
cd learning-labs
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

> Un fichier `.env` à la racine est chargé automatiquement (les variables déjà définies dans l'environnement priment). L'API et le worker appliquent aussi les migrations au démarrage.

Version construite :

```bash
npm run build        # web (apps/web/dist) + API et worker (apps/*/dist/main.js)
npm run start:api    # sert aussi le web construit
npm run start:worker
```

## Commandes

| Commande | Rôle |
|---|---|
| `npm run typecheck` | vérifie les types TypeScript de tous les workspaces |
| `npm test` | exécute les tests Vitest (base, API, MCP, worker, connecteurs) |
| `npm run build` | construit web + API + worker |
| `npm run migrate` | applique les migrations SQLite |
| `npm run token -- create\|list\|revoke` | gère les jetons Bearer du serveur MCP |

## Activer les connecteurs IA

Par défaut (`AGENT_PROVIDER=none`), la plateforme fonctionne en mode manuel et refuse explicitement (`409 Connecteur non configuré`) toute tâche IA.

### Claude Code

Le connecteur lance `claude -p` en mode non interactif sous un utilisateur **non-root**, dans un espace de travail isolé par exécution. Outils autorisés : `Read`, `Write`, `Edit`, `Glob`, `Grep`, `Skill` (aucun shell).

```bash
# 1. Une fois, en tant que l'utilisateur dédié à l'agent :
sudo -iu learning-labs claude login

# 2. Dans .env :
AGENT_PROVIDER=claude_code
AGENT_RUN_AS_USER=learning-labs
CLAUDE_BIN=/home/learning-labs/.local/bin/claude
WORKSPACES_DIR=/var/lib/learning-labs/workspaces
```

### Antigravity (`agy`)

Ajouter `AGENT_ENABLED_PROVIDERS=antigravity` (et `ANTIGRAVITY_BIN` si `agy` n'est pas dans le `PATH`). La disponibilité est vérifiée via `agy models`. Chaque espace de travail reçoit un hook `PreToolUse` (`.agents/hooks.json`) limitant strictement les outils à la lecture/écriture dans l'espace de travail (hors `.agents`) et à la lecture du skill ; shell, web, navigateur et sous-agents sont refusés.

Quand au moins deux agents sont disponibles, l'interface propose un sélecteur **Agent IA** et le relais automatique en cas de quota (`AGENT_FALLBACK=1`) passe la main au second agent en conservant l'avancement dans l'espace de travail.

### Skill utilisé

Avant chaque tâche, le worker vérifie la présence du skill `build-learning-sites` dans le dossier de l'agent ; s'il manque, il le télécharge depuis `AGENT_SKILL_SOURCE` (`https://github.com/BernierNoa/learning-site-skills` par défaut).

Pour voir ce que produit ce skill, un parcours complet généré de bout en bout est consultable en ligne : [**Python, ligne par ligne**](https://berniernoa.github.io/learning-site-skills/demo/) (3 modules, 20 questions, exécution pas à pas de code).

## Serveur MCP (Claude distant)

Un Claude distant peut lire et piloter les projets via MCP (Streamable HTTP sans état, jeton Bearer, outils de lecture et d'écriture limitée, aucune suppression). Voir [docs/mcp.md](docs/mcp.md).

## Variables d'environnement principales

Voir [.env.example](.env.example) (aucun secret).

| Variable | Défaut | Rôle |
|---|---|---|
| `HOST`, `API_PORT` | `127.0.0.1`, `8787` | écoute de l'API |
| `WEB_ORIGINS` | `http://localhost:5173,…` | origines autorisées (CORS + contrôle `Origin` anti-CSRF) |
| `DATA_DIR`, `DATABASE_PATH` | `./data` | base SQLite, documents, espaces de travail (hors dossier public) |
| `AUTH_MODE` | `dev` | `dev` (local unique, refusé si `NODE_ENV=production`) ou `proxy` |
| `PROXY_SHARED_SECRET`, `PROXY_USER_HEADER`, `PROXY_SECRET_HEADER`, `TRUSTED_PROXY_IPS` | — | authentification par reverse proxy de confiance |
| `AGENT_PROVIDER`, `AGENT_ENABLED_PROVIDERS`, `AGENT_FALLBACK` | `none`, —, `1` | fournisseur par défaut (`none`, `claude_code`, `antigravity`, `codex`), connecteurs supplémentaires, relais quota |
| `AGENT_RUN_AS_USER`, `CLAUDE_BIN`, `ANTIGRAVITY_BIN`, `WORKSPACES_DIR`, `AGENT_TIMEOUT_MS` | — | exécution confinée sous utilisateur non-root |
| `AGENT_SKILL_NAME`, `AGENT_SKILL_SOURCE` | `build-learning-sites`, `…/learning-site-skills` | skill pédagogique chargé par l'agent |

Modèles de déploiement (systemd, nginx, production) : [deploy/README.md](deploy/README.md).

## État et limites connues

**Opérationnel :**
- Gestion de projets (création, édition, archivage) et dépôt de documents (PDF/Markdown/texte, SHA-256, stockage isolé).
- Profil pédagogique persisté (préférences utilisateur réutilisées entre projets + hypothèses IA séparées) et questions/réponses interactives.
- Plan pédagogique manuel ou généré par IA, versionné avec détection de cycles et conflits.
- File de tâches SQLite résiliente, suivi temps réel SSE, annulation et reprise après réponses utilisateur.
- Génération de sites statiques au format `build-learning-sites`, contrôle statique + `validate_course.py` + boucle de réparation + aperçu intégré.
- Connecteurs **Claude Code** et **Antigravity (`agy`)**, sélecteur d'agent et relais automatique sur quota.
- Serveur MCP avec jetons Bearer hachés.

**À venir / limites :**
- Usage prévu **mono-utilisateur** derrière un reverse proxy authentifié ; les sites générés s'exécutent actuellement sur la même origine (à isoler via origine dédiée ou `iframe sandbox` avant tout usage multi-utilisateur).
- Adaptateur Codex non implémenté (`UnconfiguredAdapter`).
- Publication publique des sites générés et API de progression côté serveur.
- Extraction dédiée du contenu des PDF côté plateforme (les PDF sont transmis directement à l'agent).

## Sécurité, licence et contribution

- Licence : [MIT](LICENSE) (polices auto-hébergées Instrument Sans / Serif sous licence SIL OFL 1.1 dans `apps/web/src/fonts/`).
- Sécurité : voir [SECURITY.md](SECURITY.md).
- Contribution : voir [CONTRIBUTING.md](CONTRIBUTING.md).

---

## English (short)

**Learning Labs** is a self-hosted web platform (TypeScript, React, Fastify, Node 22 native `node:sqlite`, background worker, SSE, MCP server) that turns course documents (PDF, Markdown, text) into personalized interactive learning websites powered by the [**Learning Site Studio (`build-learning-sites`)**](https://github.com/BernierNoa/learning-site-skills) skill.

**Live example of the skill's output**: [Python, line by line](https://berniernoa.github.io/learning-site-skills/demo/) (3 modules, 20 questions, step-by-step code tracing).

- **Human-in-the-loop workflow**: document upload → AI profile analysis & targeted questions → versioned curriculum plan → static interactive site generation, static security/bundle checks, Python validator loop, and protected preview.
- **Confined multi-agent execution**: supports **Claude Code** (no shell) and **Antigravity (`agy`)** (confined via `PreToolUse` hook), with automatic quota fallback between providers and strict Zod contract validation.
- **MCP server**: stateless Streamable HTTP endpoint with SHA-256 hashed Bearer tokens for remote AI clients.
- **Scope & limits**: built for single-user self-hosting behind an authenticated reverse proxy (`AUTH_MODE=dev` is blocked in production). MIT licensed.
