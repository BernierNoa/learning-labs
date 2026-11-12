// Gestion des jetons d'accès MCP (administration locale uniquement : aucune route HTTP ne crée de jeton).
//   npm run token -- create --email moi@exemple.fr [--name "Claude distant"] [--scope read|write] [--days 90]
//   npm run token -- list
//   npm run token -- revoke <id>
import { resolve } from 'node:path';
import { loadPlatformConfig } from '@learning-labs/contracts';
import { createRepositories, migrate, openDatabase } from '@learning-labs/database';

try { process.loadEnvFile('.env'); } catch { /* pas de .env */ }

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
const die = (m: string): never => { console.error(m); process.exit(1); };

const cfg = loadPlatformConfig();
const db = openDatabase(resolve(cfg.databasePath));
migrate(db);
const repos = createRepositories(db);

if (cmd === 'create') {
  const email = flag('email')?.trim().toLowerCase() ?? die('--email requis (celui que le portail transmet, ex. ton adresse Authelia)');
  const scope = (flag('scope') ?? 'write');
  if (scope !== 'read' && scope !== 'write') die('--scope doit valoir read ou write');
  const days = flag('days') ? Number(flag('days')) : 90;
  if (!Number.isFinite(days) || days < 0) die('--days invalide (0 = sans expiration)');
  // Même identité que le mode proxy : `proxy:<email>` (créée si l'utilisateur ne s'est pas encore connecté).
  const user = repos.users.upsert(`proxy:${email}`, email, email.split('@')[0]!);
  const expires = days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
  const { token, record } = repos.tokens.create(user.id, flag('name') ?? 'Claude distant', scope, expires);
  console.log(`Jeton créé (${record.scope}, expire : ${record.expiresAt ?? 'jamais'}, id ${record.id}).`);
  console.log('Copie-le maintenant : il ne sera plus jamais affiché.\n');
  console.log(token);
} else if (cmd === 'list') {
  for (const t of repos.tokens.list()) console.log(`${t.id}  ${t.scope.padEnd(5)}  ${t.name}  créé ${t.createdAt}  expire ${t.expiresAt ?? '—'}  utilisé ${t.lastUsedAt ?? '—'}${t.revokedAt ? '  RÉVOQUÉ' : ''}`);
} else if (cmd === 'revoke') {
  const id = rest[0] ?? die('id requis');
  console.log(repos.tokens.revoke(id) ? 'Jeton révoqué.' : 'Jeton introuvable ou déjà révoqué.');
} else {
  die('Usage : token create --email … | list | revoke <id>');
}
db.close();
