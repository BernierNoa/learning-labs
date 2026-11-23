import { z } from 'zod';
import { PROVIDERS } from './states';

const csv = (v: string | undefined): string[] =>
  (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const int = (def: number, min: number, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce.number().int().min(min).max(max).default(def);

const rawSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  API_PORT: int(8787, 1, 65535),
  WEB_ORIGINS: z.string().default('http://localhost:5173,http://127.0.0.1:5173'),
  DATA_DIR: z.string().default('./data'),
  DATABASE_PATH: z.string().optional(),
  AUTH_MODE: z.enum(['dev', 'proxy']).default('dev'),
  DEV_USER_EMAIL: z.string().default('dev@learning-labs.local'),
  DEV_USER_NAME: z.string().default('Développeur local'),
  PROXY_USER_HEADER: z.string().default('x-forwarded-email').transform((s) => s.toLowerCase()),
  PROXY_SECRET_HEADER: z.string().default('x-proxy-secret').transform((s) => s.toLowerCase()),
  PROXY_SHARED_SECRET: z.string().optional(),
  TRUSTED_PROXY_IPS: z.string().optional(),
  MAX_UPLOAD_BYTES: int(25 * 1024 * 1024, 1),
  MAX_DOCUMENTS_PER_PROJECT: int(50, 1),
  WORKER_POLL_MS: int(2000, 50),
  WORKER_HEARTBEAT_MS: int(5000, 50),
  RUN_STALE_AFTER_MS: int(30000, 100),
  AGENT_PROVIDER: z.enum(['none', ...PROVIDERS]).default('none'),
  PEDAGOGY_GUIDE_PATH: z.string().optional(),
  PEDAGOGY_GUIDE_VERSION: z.string().optional(),
  AGENT_RUN_AS_USER: z.string().default(''),
  CLAUDE_BIN: z.string().default('claude'),
  ANTIGRAVITY_BIN: z.string().default('agy'),
  AGENT_ENABLED_PROVIDERS: z.string().optional(),
  AGENT_FALLBACK: z.enum(['0', '1', 'true', 'false']).default('1'),
  AGENT_TIMEOUT_MS: int(1_800_000, 1000),
  WORKSPACES_DIR: z.string().optional(),
  AGENT_SKILL_NAME: z.string().default('build-learning-sites'),
  AGENT_SKILL_SOURCE: z.string().default('https://github.com/BernierNoa/learning-site-skills'),
});

export type PlatformConfig = {
  nodeEnv: 'development' | 'test' | 'production';
  host: string;
  apiPort: number;
  webOrigins: string[];
  dataDir: string;
  databasePath: string;
  auth: {
    mode: 'dev' | 'proxy';
    devUserEmail: string;
    devUserName: string;
    proxyUserHeader: string;
    proxySecretHeader: string;
    /** Secret : ne doit jamais être sérialisé vers le navigateur. */
    proxySharedSecret: string | null;
    trustedProxyIps: string[];
  };
  maxUploadBytes: number;
  maxDocumentsPerProject: number;
  worker: { pollMs: number; heartbeatMs: number; staleAfterMs: number };
  agentProvider: 'none' | (typeof PROVIDERS)[number];
  /** Connecteurs réellement activés (le fournisseur par défaut y figure toujours). Chacun reste soumis à sa propre vérification de connexion. */
  enabledProviders: (typeof PROVIDERS)[number][];
  guide: { path: string | null; version: string | null };
  agent: {
    /** Utilisateur système sous lequel l'agent est lancé (jamais root). Vide = utilisateur courant s'il n'est pas root. */
    runAsUser: string | null;
    claudeBin: string;
    antigravityBin: string;
    /** Quota atteint : la tâche est poursuivie par un autre agent disponible. */
    fallback: boolean;
    timeoutMs: number;
  };
  /** Espaces de travail isolés par exécution (doit être accessible à l'utilisateur de l'agent). */
  workspacesDir: string;
  /** Skill que l'agent doit posséder ; `source` = où le télécharger s'il est absent (jamais inventée). */
  skill: { name: string; source: string | null };
};

export class ConfigError extends Error {}

function enabledProviders(primary: string, extra: string | undefined): (typeof PROVIDERS)[number][] {
  const out = new Set<(typeof PROVIDERS)[number]>();
  for (const name of [primary, ...csv(extra)]) {
    if (name === 'none') continue;
    if (!(PROVIDERS as readonly string[]).includes(name)) throw new ConfigError(`AGENT_ENABLED_PROVIDERS : fournisseur inconnu « ${name} »`);
    out.add(name as (typeof PROVIDERS)[number]);
  }
  return [...out];
}

export function loadPlatformConfig(env: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {}): PlatformConfig {
  const parsed = rawSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError('Configuration invalide : ' + parsed.error.issues.map((i) => `${i.path.join('.')} (${i.message})`).join(', '));
  }
  const r = parsed.data;
  const cfg: PlatformConfig = {
    nodeEnv: r.NODE_ENV,
    host: r.HOST,
    apiPort: r.API_PORT,
    webOrigins: csv(r.WEB_ORIGINS),
    dataDir: r.DATA_DIR,
    databasePath: r.DATABASE_PATH ?? `${r.DATA_DIR.replace(/\/+$/, '')}/learning-labs.sqlite`,
    auth: {
      mode: r.AUTH_MODE,
      devUserEmail: r.DEV_USER_EMAIL,
      devUserName: r.DEV_USER_NAME,
      proxyUserHeader: r.PROXY_USER_HEADER,
      proxySecretHeader: r.PROXY_SECRET_HEADER,
      proxySharedSecret: r.PROXY_SHARED_SECRET || null,
      trustedProxyIps: csv(r.TRUSTED_PROXY_IPS),
    },
    maxUploadBytes: r.MAX_UPLOAD_BYTES,
    maxDocumentsPerProject: r.MAX_DOCUMENTS_PER_PROJECT,
    worker: { pollMs: r.WORKER_POLL_MS, heartbeatMs: r.WORKER_HEARTBEAT_MS, staleAfterMs: r.RUN_STALE_AFTER_MS },
    agentProvider: r.AGENT_PROVIDER,
    enabledProviders: enabledProviders(r.AGENT_PROVIDER, r.AGENT_ENABLED_PROVIDERS),
    guide: { path: r.PEDAGOGY_GUIDE_PATH || null, version: r.PEDAGOGY_GUIDE_VERSION || null },
    agent: { runAsUser: r.AGENT_RUN_AS_USER.trim() || null, claudeBin: r.CLAUDE_BIN, antigravityBin: r.ANTIGRAVITY_BIN, fallback: r.AGENT_FALLBACK === '1' || r.AGENT_FALLBACK === 'true', timeoutMs: r.AGENT_TIMEOUT_MS },
    workspacesDir: r.WORKSPACES_DIR || `${r.DATA_DIR.replace(/\/+$/, '')}/workspaces`,
    skill: { name: r.AGENT_SKILL_NAME, source: r.AGENT_SKILL_SOURCE.trim() || null },
  };
  assertAuthConfig(cfg);
  if (cfg.worker.staleAfterMs <= cfg.worker.heartbeatMs * 2) {
    throw new ConfigError('RUN_STALE_AFTER_MS doit être supérieur à deux fois WORKER_HEARTBEAT_MS');
  }
  return cfg;
}

/** En production, l'identité locale est interdite et le mode proxy exige un secret partagé. */
export function assertAuthConfig(cfg: PlatformConfig): void {
  if (cfg.nodeEnv === 'production') {
    if (cfg.auth.mode !== 'proxy') {
      throw new ConfigError("AUTH_MODE=dev est interdit en production : configurer AUTH_MODE=proxy");
    }
  }
  if (cfg.auth.mode === 'proxy' && !cfg.auth.proxySharedSecret) {
    throw new ConfigError('AUTH_MODE=proxy exige PROXY_SHARED_SECRET');
  }
  if (cfg.auth.mode === 'proxy' && cfg.auth.proxySharedSecret && cfg.auth.proxySharedSecret.length < 16) {
    throw new ConfigError('PROXY_SHARED_SECRET doit contenir au moins 16 caractères');
  }
}
