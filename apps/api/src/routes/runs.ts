import type { FastifyInstance } from 'fastify';
import { CONNECTOR_NOT_CONFIGURED_MESSAGE, runCreateSchema, type ProviderId } from '@learning-labs/contracts';
import { ApiError } from '../errors';
import { ownedProject, type Ctx } from '../app';

export function registerRunRoutes(app: FastifyInstance, ctx: Ctx) {
  const { runs, events } = ctx.repos;
  const ownedRun = (req: any) => {
    const p = ownedProject(ctx, req.user.id, req.params.id);
    const r = runs.get(req.params.runId);
    if (!r || r.projectId !== p.id) throw new ApiError(404, 'NOT_FOUND', 'Exécution introuvable');
    return r;
  };

  app.get('/projects/:id/runs', async (req) => ({ runs: runs.listForProject(ownedProject(ctx, req.user.id, (req.params as any).id).id) }));
  app.get('/projects/:id/runs/:runId', async (req) => ({ run: ownedRun(req) }));

  /**
   * Demande d'exécution agent. Sans connecteur disponible : refus explicite, aucune tâche créée,
   * aucune génération simulée.
   */
  app.post('/projects/:id/runs', async (req, reply) => {
    const p = ownedProject(ctx, req.user.id, (req.params as any).id);
    const input = runCreateSchema.parse(req.body);
    const provider: ProviderId | undefined = input.provider ?? (ctx.config.agentProvider === 'none' ? undefined : ctx.config.agentProvider);
    const adapter = provider ? ctx.adapters.get(provider) : undefined;
    const status = adapter ? await adapter.checkAvailability() : undefined;
    if (!provider || !status?.available) {
      throw new ApiError(409, 'CONNECTOR_NOT_CONFIGURED', CONNECTOR_NOT_CONFIGURED_MESSAGE, { provider: provider ?? null, reason: status?.reason ?? null });
    }
    if (!adapter!.supportedSteps.includes(input.step)) {
      throw new ApiError(409, 'STEP_NOT_SUPPORTED', `Étape « ${input.step} » non disponible avec ce connecteur`, { provider, supported: adapter!.supportedSteps });
    }
    const guide = await ctx.guide();
    const run = runs.enqueue({ projectId: p.id, step: input.step, provider, guide });
    return reply.status(201).send({ run });
  });

  app.post('/projects/:id/runs/:runId/cancel', async (req) => {
    const r = ownedRun(req);
    return { run: runs.cancel(r.id) };
  });

  app.get('/projects/:id/runs/:runId/events', async (req) => {
    const r = ownedRun(req);
    const after = Number((req.query as any)?.after ?? 0) || 0;
    return { events: events.list(r.id, after) };
  });

  // Server-Sent Events : relit la base (le worker est un autre processus) ; reprise via Last-Event-ID.
  app.get('/projects/:id/runs/:runId/events/stream', async (req, reply) => {
    const r = ownedRun(req);
    const lastHeader = Number(req.headers['last-event-id'] ?? (req.query as any)?.after ?? 0) || 0;
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      ...(reply.getHeaders() as Record<string, string>),
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    let last = lastHeader;
    let closed = false;
    const pump = () => {
      if (closed) return;
      for (const e of events.list(r.id, last)) {
        raw.write(`id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
        last = e.seq;
      }
      const state = runs.get(r.id)?.state;
      if (state && ['reussie', 'echouee', 'annulee'].includes(state) && events.list(r.id, last, 1).length === 0) {
        raw.write(`event: end\ndata: ${JSON.stringify({ state })}\n\n`);
        stop(); raw.end();
      }
    };
    const timer = setInterval(pump, 1000);
    const ping = setInterval(() => !closed && raw.write(': ping\n\n'), 15000);
    const stop = () => { closed = true; clearInterval(timer); clearInterval(ping); };
    req.raw.on('close', stop);
    raw.write('retry: 3000\n\n');
    pump();
  });
}
