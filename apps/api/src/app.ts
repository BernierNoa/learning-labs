import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import type { ApiErrorBody, PlatformConfig } from '@learning-labs/contracts';
import { DomainError, type Repositories } from '@learning-labs/database';
import { createDefaultRegistry, type AdapterRegistry } from '@learning-labs/agent-adapters';
import { createAuthHook } from './auth';
import { ApiError, STATUS_FOR_CODE } from './errors';
import { DocumentStorage } from './storage';
import { registerProjectRoutes } from './routes/projects';
import { registerDocumentRoutes } from './routes/documents';
import { registerLearningRoutes } from './routes/learning';
import { registerCreationRoutes } from './routes/creation';
import { registerRunRoutes } from './routes/runs';
import { registerSettingsRoutes } from './routes/settings';
import { registerMcpRoutes } from './mcp';

export type AppDeps = {
  config: PlatformConfig;
  repos: Repositories;
  adapters?: AdapterRegistry;
  /** Dossier du build web à servir (production). */
  webDist?: string;
  logger?: boolean;
};

export type Ctx = {
  config: PlatformConfig;
  repos: Repositories;
  adapters: AdapterRegistry;
  storage: DocumentStorage;
  guide(): Promise<{ version: string | null; digest: string | null }>;
};

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, repos } = deps;
  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 1024 * 1024, trustProxy: false });
  const ctx: Ctx = {
    config, repos,
    adapters: deps.adapters ?? createDefaultRegistry(config),
    storage: new DocumentStorage(config.dataDir),
    async guide() {
      if (!config.guide.path) return { version: config.guide.version, digest: null };
      const digest = createHash('sha256').update(await readFile(config.guide.path)).digest('hex');
      return { version: config.guide.version, digest };
    },
  };

  await app.register(cors, { origin: config.webOrigins, credentials: true });
  await app.register(multipart, { limits: { fileSize: config.maxUploadBytes, files: 1, fields: 5, parts: 6 } });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
  });

  app.setErrorHandler((err: any, _req, reply) => {
    let status = 500; let body: ApiErrorBody;
    if (err instanceof ApiError) {
      status = err.status; body = { error: { code: err.code, message: err.message, details: err.details } };
    } else if (err instanceof DomainError) {
      status = STATUS_FOR_CODE[err.code] ?? 400; body = { error: { code: err.code, message: err.message, details: err.details } };
    } else if (err instanceof ZodError) {
      status = 400;
      body = { error: { code: 'VALIDATION_ERROR', message: err.issues[0]?.message ?? 'Données invalides', details: err.issues.map((i) => ({ path: i.path, message: i.message })) } };
    } else if (err?.code === 'FST_REQ_FILE_TOO_LARGE') {
      status = 413; body = { error: { code: 'FILE_TOO_LARGE', message: 'Fichier trop volumineux' } };
    } else if (err?.statusCode && err.statusCode < 500) {
      status = err.statusCode; body = { error: { code: 'VALIDATION_ERROR', message: err.message } };
    } else {
      app.log.error(err);
      body = { error: { code: 'INTERNAL_ERROR', message: 'Erreur interne' } };
    }
    reply.status(status).send(body);
  });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Route introuvable' } });
    return reply.status(404).send('Not found');
  });

  const authenticate = createAuthHook(config, repos);
  const allowedOrigins = new Set(config.webOrigins);

  await app.register(async (api) => {
    api.get('/health', async () => ({ status: 'ok' }));

    api.register(async (secured) => {
      secured.addHook('onRequest', async (req) => {
        // Anti-CSRF : une requête d'écriture portant un Origin doit venir d'une origine autorisée.
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
          const origin = req.headers.origin;
          if (origin && !allowedOrigins.has(origin)) throw new ApiError(403, 'FORBIDDEN_ORIGIN', 'Origine non autorisée');
        }
        await authenticate(req, undefined as never);
      });
      registerProjectRoutes(secured, ctx);
      registerDocumentRoutes(secured, ctx);
      registerLearningRoutes(secured, ctx);
      registerCreationRoutes(secured, ctx);
      registerRunRoutes(secured, ctx);
      registerSettingsRoutes(secured, ctx);
    });
  }, { prefix: '/api' });

  // MCP : hors du périmètre /api (authentification par jeton Bearer, jamais par en-tête de proxy).
  registerMcpRoutes(app, ctx);

  if (deps.webDist && existsSync(resolve(deps.webDist, 'index.html'))) {
    await app.register(fastifyStatic, { root: resolve(deps.webDist), wildcard: false });
    app.get('/*', (_req, reply) => reply.sendFile('index.html'));
  }
  return app;
}

/** Récupère un projet de l'utilisateur ; 404 identique pour « inexistant » et « à autrui ». */
export function ownedProject(ctx: Ctx, userId: string, id: string) {
  const p = ctx.repos.projects.get(userId, id);
  if (!p) throw new ApiError(404, 'NOT_FOUND', 'Projet introuvable');
  return p;
}
