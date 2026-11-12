import type { FastifyInstance } from 'fastify';
import { projectCreateSchema, projectUpdateSchema } from '@learning-labs/contracts';
import { ownedProject, type Ctx } from '../app';

export function registerProjectRoutes(app: FastifyInstance, ctx: Ctx) {
  const { projects } = ctx.repos;

  app.get('/projects', async (req) => {
    const includeArchived = (req.query as any)?.archived === 'true';
    return { projects: projects.list(req.user.id, includeArchived) };
  });

  app.post('/projects', async (req, reply) => {
    const input = projectCreateSchema.parse(req.body);
    return reply.status(201).send({ project: projects.create(req.user.id, input.name, input.description) });
  });

  app.get('/projects/:id', async (req) => ({ project: ownedProject(ctx, req.user.id, (req.params as any).id) }));

  app.patch('/projects/:id', async (req) => {
    const id = (req.params as any).id;
    ownedProject(ctx, req.user.id, id);
    return { project: projects.update(req.user.id, id, projectUpdateSchema.parse(req.body)) };
  });

  app.post('/projects/:id/archive', async (req) => {
    const id = (req.params as any).id;
    ownedProject(ctx, req.user.id, id);
    return { project: projects.archive(req.user.id, id) };
  });

  app.post('/projects/:id/unarchive', async (req) => {
    const id = (req.params as any).id;
    ownedProject(ctx, req.user.id, id);
    return { project: projects.unarchive(req.user.id, id) };
  });
}
