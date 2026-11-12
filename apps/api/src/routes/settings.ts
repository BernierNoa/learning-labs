import type { FastifyInstance } from 'fastify';
import { ALLOWED_DOCUMENT_TYPES, type SettingsDto } from '@learning-labs/contracts';
import type { Ctx } from '../app';

export function registerSettingsRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/connectors', async () => ({ connectors: await ctx.adapters.statuses() }));

  // Configuration NON sensible uniquement : jamais de secret, de chemin serveur ni d'en-tête d'authentification.
  app.get('/settings', async (req): Promise<{ settings: SettingsDto }> => ({
    settings: {
      environment: ctx.config.nodeEnv,
      authMode: ctx.config.auth.mode,
      maxUploadBytes: ctx.config.maxUploadBytes,
      maxDocumentsPerProject: ctx.config.maxDocumentsPerProject,
      allowedDocumentTypes: ALLOWED_DOCUMENT_TYPES,
      webOrigins: ctx.config.webOrigins,
      agentProvider: ctx.config.agentProvider,
      workerHeartbeatMs: ctx.config.worker.heartbeatMs,
      runStaleAfterMs: ctx.config.worker.staleAfterMs,
      connectors: await ctx.adapters.statuses(),
      user: { id: req.user.id, email: req.user.email, displayName: req.user.displayName },
    },
  }));
}
