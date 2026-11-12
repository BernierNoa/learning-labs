import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors';
import { ownedProject, type Ctx } from '../app';
import { detectType, sanitizeDisplayName } from '../storage';

export function registerDocumentRoutes(app: FastifyInstance, ctx: Ctx) {
  const { documents, projects } = ctx.repos;

  app.get('/projects/:id/documents', async (req) => {
    const p = ownedProject(ctx, req.user.id, (req.params as any).id);
    return { documents: documents.list(p.id) };
  });

  app.post('/projects/:id/documents', async (req, reply) => {
    const p = ownedProject(ctx, req.user.id, (req.params as any).id);
    if (p.state === 'archive') throw new ApiError(409, 'INVALID_STATE', 'Projet archivé');
    if (projects.hasOccupyingRun(p.id)) throw new ApiError(409, 'RUN_ALREADY_ACTIVE', 'Une tâche modifie ce projet');
    if (documents.count(p.id) >= ctx.config.maxDocumentsPerProject) {
      throw new ApiError(409, 'TOO_MANY_DOCUMENTS', `Limite de ${ctx.config.maxDocumentsPerProject} documents atteinte`);
    }
    if (!req.isMultipart()) throw new ApiError(400, 'VALIDATION_ERROR', 'Envoi multipart/form-data attendu');
    const file = await req.file();
    if (!file) throw new ApiError(400, 'VALIDATION_ERROR', 'Aucun fichier reçu');
    const originalName = sanitizeDisplayName(file.filename);
    const type = detectType(originalName);
    if (!type) {
      file.file.resume();
      throw new ApiError(415, 'UNSUPPORTED_FILE_TYPE', 'Formats acceptés : PDF, Markdown (.md) et texte (.txt)');
    }
    // Le nom interne est généré ; le nom d'origine n'est qu'une étiquette d'affichage.
    const stored = await ctx.storage.receive(file.file, type, p.id);
    if (documents.findBySha(p.id, stored.sha256)) {
      await ctx.storage.remove(stored.storagePath);
      throw new ApiError(409, 'DUPLICATE_DOCUMENT', 'Ce document est déjà dans le projet');
    }
    try {
      const doc = documents.insert({ id: stored.id, projectId: p.id, originalName, type, sizeBytes: stored.sizeBytes, sha256: stored.sha256, storagePath: stored.storagePath });
      return reply.status(201).send({ document: doc });
    } catch (err) {
      await ctx.storage.remove(stored.storagePath);
      throw err;
    }
  });

  app.delete('/projects/:id/documents/:docId', async (req, reply) => {
    const p = ownedProject(ctx, req.user.id, (req.params as any).id);
    if (projects.hasOccupyingRun(p.id)) throw new ApiError(409, 'RUN_ALREADY_ACTIVE', 'Une tâche modifie ce projet');
    const docId = (req.params as any).docId;
    const path = documents.getStoragePath(p.id, docId);
    if (!path || !documents.delete(p.id, docId)) throw new ApiError(404, 'NOT_FOUND', 'Document introuvable');
    await ctx.storage.remove(path);
    return reply.status(204).send();
  });
}
