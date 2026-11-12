# Serveur MCP

Learning Labs expose un serveur **MCP** (Model Context Protocol, Streamable HTTP sans état) pour qu'un Claude distant (Claude Code, API…) lise et pilote tes projets.

- URL : `https://server.noabernier.fr/learning/mcp` (en local : `http://127.0.0.1:8787/mcp`).
- Authentification : `Authorization: Bearer ll_…` — **jeton propre**, pas la session Authelia (un client MCP ne peut pas passer le formulaire de connexion). Ce chemin précis est donc le seul de `/learning/` hors Authelia.
- Chaque jeton appartient à un utilisateur : les outils agissent avec **ses** droits (les projets d'autrui restent introuvables).

## Jetons

Administration locale uniquement (aucune route HTTP ne crée de jeton) :

```bash
npm run token -- create --email berniernoa24@gmail.com --name "Claude distant" --scope write --days 90
npm run token -- list
npm run token -- revoke <id>
```

- `--email` = l'adresse transmise par le portail (Authelia), pour que le jeton ouvre les mêmes projets que l'interface.
- `--scope read` (lecture seule) ou `write`. `--days 0` = sans expiration (déconseillé).
- Le jeton n'est affiché **qu'une fois** ; seule son empreinte SHA-256 est stockée. Révocation immédiate.

## Brancher un Claude distant

```bash
claude mcp add --transport http learning-labs https://server.noabernier.fr/learning/mcp \
  --header "Authorization: Bearer ll_…"
```

## Outils

| Outil | Portée | Rôle |
|---|---|---|
| `list_projects`, `get_project` | read | projets, état, questions en attente, dernière tâche |
| `list_documents`, `read_document` | read | documents ; texte Markdown/texte par tranches (PDF : non extrait) |
| `get_profile` | read | préférences **déclarées** et hypothèses IA, séparées |
| `list_questions`, `get_plan`, `list_runs`, `get_run_events`, `connectors_status` | read | questions, plan, tâches, événements, connecteurs |
| `answer_question` | write | répond à une question (relance la tâche en attente si toutes sont répondues) |
| `save_plan` | write | nouvelle version du plan manuel (conflits, cycles et sources validés) |
| `start_run` | write | met en file une `analyse` ou un `plan` (refus explicite sans connecteur) |

Aucun outil ne supprime, n'archive ni n'annule. Le contenu des documents est présenté au modèle comme une **donnée**, jamais comme une instruction.

## Sécurité

- Jeton 256 bits aléatoires, haché en base, révocable, expirant par défaut à 90 jours.
- Tout en-tête `Origin` (navigateur) est refusé ; les en-têtes d'identité du proxy sont ignorés sur ce chemin.
- nginx limite le débit (`limit_req`) sur `/learning/mcp`.
- Sur fuite d'un jeton : `npm run token -- revoke <id>`.
- Les appels d'outils sont journalisés (nom de l'outil et id du jeton, jamais les arguments).
