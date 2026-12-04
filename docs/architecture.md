# Architecture

## Vue d'ensemble

```
Navigateur ──► apps/web (React)
                 │  /api (même origine via proxy Vite ou API qui sert le build)
                 ▼
             apps/api (Fastify) ──► SQLite  ◄── apps/worker ──► agents (Codex / Claude Code)
                 │                    ▲                              │
                 └─► DATA_DIR/documents (privé)          DATA_DIR/workspaces/<run> (isolé)
```

L'API et le worker sont deux processus qui ne communiquent **que par la base** : la file de tâches et le journal d'événements y sont persistés. Un redémarrage ne perd rien.

## Frontières

**Plateforme vs agents.** La plateforme possède les données (projets, profil, questions, plans, tâches). Un agent est un exécutant : il reçoit un contexte *explicite* (`AgentContext` : profil, documents, réponses, plan courant) et rend des événements structurés. La conversation de l'agent n'est jamais la mémoire du projet ; l'identifiant de session externe n'est qu'une aide à la reprise.

**Événements.** Les agents n'émettent que `question.requested`, `plan.proposed`, `design.proposed`, `artifact.ready`, `validation.completed`, `run.failed`, validés par les schémas de `packages/contracts`. Une question devient une ligne persistée affichée par l'interface — pas un terminal bloqué en attente de saisie. Les événements de plateforme (`run.started`, `run.skill_checked`, …) sont séparés.

**Succès d'une tâche.** `runs.complete` valide le résultat avec `runResultSchema` : un processus terminé sans résultat conforme devient `echouee` (`CONTRACT_VIOLATION`).

**Lancement d'une tâche (worker).** Dans l'ordre : réservation atomique → `ensureSkill` (l'agent possède-t-il le skill, sinon on le lui fait télécharger) → `start` → validation du résultat. Chaque exécution enregistre aussi la version/empreinte du guide pédagogique (`guide_version`, `guide_digest`) sans en connaître le contenu.

**Connecteurs.** `AgentAdapter` : `checkAvailability`, `ensureSkill`, `start`, `resume`, `cancel`, et un `AgentEventSink` pour émettre des événements et enregistrer l'identifiant de session. Codex est un `UnconfiguredAdapter` : il ne produit jamais de faux résultat. Claude Code (`ClaudeCodeAdapter`) n'est actif que si `AGENT_PROVIDER=claude_code` (ou listé dans `AGENT_ENABLED_PROVIDERS`), que l'utilisateur d'exécution est non-root et que l'agent est connecté ; il prend en charge `analyse`, `plan` et `generation`. Protocole : le worker dépose `context.json` et `sources/` dans l'espace de travail, lance `claude -p` sans shell, relit `events.jsonl` (validé par `agentEventSchema`) puis `result.json` (validé par `runResultSchema`). Annulation et délai maximal tuent le processus.

**Antigravity (`agy`).** `AntigravityAdapter` réutilise le protocole de fichiers et les contrôles de `ClaudeCodeAdapter` (points d'extension : binaire, connexion, arguments, lecture du flux, fichiers propres à l'agent). Différences : connexion testée par `agy models` ; flux `stream-json` (`init` / `result`, `conversation_id` enregistré comme session, reprise par `--conversation`) ; skill dans `~/.gemini/config/skills`. Comme `agy` n'offre pas de liste d'outils et applique les droits globaux de l'utilisateur, la frontière est un hook `PreToolUse` posé dans `workspace/.agents/hooks.json` (script `agy-guard.mjs`, texte dans `antigravity.ts`) : seuls lire/écrire des fichiers sont autorisés, l'écriture reste dans l'espace de travail hors `.agents`, la lecture inclut le dossier du skill. En complément, `--settings` impose `toolPermission: request-review` avec des règles `allow` limitées aux fichiers ; `--dangerously-skip-permissions` n'est jamais utilisé. Le choix du connecteur est porté par chaque tâche (`runs.provider`, CHECK élargi par la migration 0007 qui réécrit le schéma et incrémente `schema_version` pour que toutes les connexions le rechargent).

**Contrôle et correction de chaque sortie de l'agent.** `ClaudeCodeAdapter.execute` boucle : après chaque passage de l'agent (initial ou correctif) `diagnose` classe la sortie — fin sans résultat (`noresult`, 1 correction), ligne d'événement invalide (`event`, 1), `result.json` non conforme à `runResultSchema` après `normalizeResult` (`contract`, 2), site refusé par `validateSite` (`site`, 2) — et relance l'agent dans la même session avec la liste précise des défauts. Au-delà du budget, la tâche échoue avec le dernier défaut (`CONTRACT_VIOLATION`, `INVALID_SITE`, …). Rien de non contrôlé n'atteint `runs.complete`. `normalizeResult` accepte des `validation.checks` écrits comme des phrases (le schéma exige toujours `validation.passed === true`). `validateSite` assemble les modules dans `course.json` et supprime `site/modules/` : la progression lit donc aussi `course.json`, et la consigne de réparation le précise à l'agent.

**Relais entre agents et progression.** Un agent qui s'arrête sur une limite de quota sans résultat exploitable renvoie `QUOTA_EXCEEDED`. Le worker confie alors la même tâche (même espace de travail, donc travail partiel conservé) au premier autre connecteur activé, disponible et compatible avec l'étape (`AGENT_FALLBACK`, activé par défaut) : `runs.switchProvider` change `provider`, oublie la session de l'ancien agent et journalise `run.provider_switched` ; le nouvel agent reçoit une consigne « RELAIS » (continuer, ne pas recommencer). Chaque agent n'est essayé qu'une fois. Pendant une génération, le battement de vie compte les `site/modules/NN-<id>.json` écrits et publie `run.progress` (`done`, `total`, module en cours) quand la valeur change ; l'API l'expose dans `/creation` (`progress`, `handover`). Limite : le motif de quota de `agy` est générique (`quota|rate limit|exhausted…`), à confirmer avec un vrai message.

## Sites générés par le skill (depuis le 2026-11-17)

L'étape `generation` produit un **site statique** au format du skill `build-learning-sites` au lieu d'un JSON de cours :

1. L'adaptateur amorce `workspace/site/` avec le starter du skill (ou la version précédente pour une retouche : `previousSiteLocation`).
2. L'agent (sans shell) écrit `course.json` (en-tête), `modules/NN-<id>.json` (un fichier par module, id = id du plan), `theme.css`, puis `result.json` avec `site: { dir: "site" }`.
3. `validateSite` (`packages/agent-adapters/src/site-bundle.ts`) assemble les modules, applique les limites et contrôles statiques (pas de ressource externe, `eval`, iframe, lien symbolique, extension inconnue, `fetch` hors `course.json`), vérifie que les modules correspondent exactement au plan, puis exécute `validate_course.py` du skill. En cas d'erreur, l'adaptateur relance l'agent (même session) avec la liste, 2 fois au plus.
4. Le worker re-contrôle, copie le dossier dans `DATA_DIR/sites/<tâche>` et `runs.complete` enregistre une `site_version` (`manifest.kind = "static"`, `location` renseigné). L'ancien format (`course`) reste lu.
5. L'API sert les fichiers sous `/api/projects/:id/creation/site/:siteId/files/*` (authentification du projet, CSP `default-src 'none'; script-src 'self'; connect-src 'self'…`, `X-Frame-Options: SAMEORIGIN`), le web les affiche dans un iframe.

Limite connue : le JavaScript du site s'exécute sur la même origine que l'application (contrôles statiques + CSP, pas de bac à sable). Acceptable en usage solo derrière un proxy authentifié ; à isoler (origine distincte ou `iframe sandbox`) avant un usage multi-utilisateur. La progression du site reste dans le navigateur (stockage local).

## File de tâches

- États d'exécution : `en_attente → active → attente_utilisateur / reussie / echouee / annulee` (table de transitions dans `contracts`).
- Une tâche modifiant un projet occupe le projet tant qu'elle est `active` ou `attente_utilisateur` : garanti par un **index unique partiel** SQLite, pas seulement par le code.
- Réservation : `claimNext` (transaction `BEGIN IMMEDIATE`) ; battement de vie toutes les `WORKER_HEARTBEAT_MS` ; `reapStale` marque `echouee` les tâches actives sans battement depuis `RUN_STALE_AFTER_MS`.
- Annulation : directe si en attente ; sinon `cancel_requested_at` lu par le worker, qui interrompt l'agent.

## Fichiers

Les documents sont écrits dans `DATA_DIR/documents/<projet>/<uuid>.bin` (nom interne généré, jamais dérivé du nom d'origine), avec SHA-256, après contrôle de type/contenu. Le chemin est en base mais n'est **jamais** renvoyé par l'API, et aucune route ne sert les originaux. `DATA_DIR` doit rester hors de tout dossier public.

## Versions de site et progression

- `site_versions` : une version `publiee` est **immuable** (triggers SQL bloquant UPDATE/DELETE). Publier = pointer `projects.published_version_id`.
- `progress` : clé `(utilisateur, projet, module)` avec une **signature de module**, indépendante des fichiers générés : régénérer un site ne détruit pas la progression.

## Authentification et frontière de confiance

- `dev` : identité locale fixe ; aucun en-tête client n'est lu. Interdit en production (refus de démarrer).
- `proxy` : l'identité (`PROXY_USER_HEADER`) n'est acceptée que si la requête porte aussi `PROXY_SECRET_HEADER` = `PROXY_SHARED_SECRET` (comparaison à temps constant) et, si défini, vient d'une IP de `TRUSTED_PROXY_IPS`. Le reverse proxy **doit** : authentifier l'utilisateur, supprimer les en-têtes d'identité fournis par le client, puis injecter lui-même l'identité et le secret. Un navigateur qui envoie directement l'en-tête d'identité reçoit 401.
- Anti-CSRF : toute requête d'écriture portant un `Origin` non listé dans `WEB_ORIGINS` est refusée.
- Chaque lecture/écriture de projet est filtrée par propriétaire ; un projet d'autrui répond 404.

## Évolutions prévues (non déployées)

Espaces de travail isolés par génération (`DATA_DIR/workspaces/<run>` déjà créé par le worker), agents lancés sous un utilisateur non-root, séparation du code généré et de la plateforme, aperçus servis depuis une origine distincte, publication de versions immuables. Aucune route n'exécute de commande shell arbitraire.
