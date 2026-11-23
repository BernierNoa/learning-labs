import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AdapterRegistry } from '@learning-labs/agent-adapters';
import { ScriptedAdapter } from '@learning-labs/agent-adapters/testing';
import { makeApp, multipart } from './helpers';

let current: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await current?.close(); current = undefined; });

async function setup(adapters?: AdapterRegistry, env: Record<string, string> = {}) {
  const t = (current = await makeApp(env, adapters));
  const db = t.repos.db;
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(t.app.server.address() as { port: number }).port}/mcp`;
  const user = t.repos.users.upsert('dev:dev@learning-labs.local', 'dev@learning-labs.local', 'Dev');
  const other = t.repos.users.upsert('t:autre', 'autre@t', 'Autre');
  const connect = async (token: string) => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    return client;
  };
  return { ...t, db, url, user, other, connect };
}
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  return { isError: !!r.isError, text: r.content[0]!.text, json: () => JSON.parse(r.content[0]!.text) };
};

describe('authentification MCP', () => {
  it('refuse sans jeton, avec un faux jeton, révoqué ou expiré', async () => {
    const t = await setup();
    const post = (h: Record<string, string>) => fetch(t.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...h }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    expect((await post({})).status).toBe(401);
    expect((await post({ authorization: 'Bearer ll_faux' })).status).toBe(401);
    expect((await post({ authorization: 'Bearer ll_' + 'a'.repeat(43) })).status).toBe(401);
    const { token, record } = t.repos.tokens.create(t.user.id, 'x', 'read');
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(200);
    t.repos.tokens.revoke(record.id);
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(401);
    const expired = t.repos.tokens.create(t.user.id, 'old', 'read', new Date(Date.now() - 1000).toISOString());
    expect((await post({ authorization: `Bearer ${expired.token}` })).status).toBe(401);
  });

  it('n\'accepte aucun en-tête d\'identité du proxy ni d\'Origin de navigateur ; GET refusé', async () => {
    const t = await setup(undefined, { AUTH_MODE: 'proxy', PROXY_SHARED_SECRET: 'secret-de-test-0123456789' });
    const h = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-proxy-secret': 'secret-de-test-0123456789', 'x-forwarded-email': 'dev@learning-labs.local' };
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect((await fetch(t.url, { method: 'POST', headers: h, body })).status).toBe(401);
    const { token } = t.repos.tokens.create(t.user.id, 'x', 'read');
    expect((await fetch(t.url, { method: 'POST', headers: { ...h, authorization: `Bearer ${token}`, origin: 'https://evil.example' }, body })).status).toBe(403);
    expect((await fetch(t.url, { method: 'GET', headers: { authorization: `Bearer ${token}` } })).status).toBe(405);
  });

  it('ne conserve que le hachage du jeton', async () => {
    const t = await setup();
    const { token } = t.repos.tokens.create(t.user.id, 'x', 'read');
    const rows = t.db.prepare('SELECT * FROM api_tokens').all() as Record<string, unknown>[];
    expect(JSON.stringify(rows)).not.toContain(token);
  });
});

describe('outils MCP', () => {
  it('lit projets, documents, profil, plan et questions du propriétaire uniquement', async () => {
    const t = await setup();
    const p = t.repos.projects.create(t.user.id, 'Probas', 'desc');
    const secret = t.repos.projects.create(t.other.id, 'Secret', '');
    const m = multipart('cours.md', '# Titre\nContenu du cours');
    const up = await t.app.inject({ method: 'POST', url: `/api/projects/${p.id}/documents`, payload: m.payload, headers: m.headers });
    const docId = up.json().document.id;
    t.repos.profiles.update(p.id, { objective: 'Partiel' });
    t.repos.questions.create(p.id, null, { id: 'q1', kind: 'texte_libre', prompt: 'Objectif ?', options: [] });
    const c = await t.connect(t.repos.tokens.create(t.user.id, 'r', 'read').token);

    expect((await c.listTools()).tools.map((x) => x.name)).toEqual(expect.arrayContaining(['list_projects', 'read_document', 'answer_question', 'save_plan', 'start_run']));
    expect((await call(c, 'list_projects')).json().map((x: { name: string }) => x.name)).toEqual(['Probas']);
    expect((await call(c, 'get_project', { project_id: secret.id })).isError).toBe(true); // projet d'autrui
    const docs = (await call(c, 'list_documents', { project_id: p.id })).text;
    expect(docs).toContain('cours.md'); expect(docs).not.toMatch(/storage|\.bin/);
    const read = (await call(c, 'read_document', { project_id: p.id, document_id: docId, max_chars: 8 })).json();
    expect(read).toMatchObject({ text: '# Titre\n', offset: 0, nextOffset: 8 });
    expect((await call(c, 'get_profile', { project_id: p.id })).json().declared.objective).toBe('Partiel');
    expect((await call(c, 'list_questions', { project_id: p.id })).json()).toHaveLength(1);
    expect((await call(c, 'get_plan', { project_id: p.id })).text).toBe('null');
    expect((await call(c, 'connectors_status')).json()).toHaveLength(3);
    await c.close();
  });

  it('un jeton « read » ne peut rien écrire ; un jeton « write » peut répondre et enregistrer un plan', async () => {
    const t = await setup();
    const p = t.repos.projects.create(t.user.id, 'P', '');
    t.repos.questions.create(p.id, null, { id: 'q1', kind: 'texte_libre', prompt: 'Objectif ?', options: [] });
    const ro = await t.connect(t.repos.tokens.create(t.user.id, 'r', 'read').token);
    for (const [name, args] of [['answer_question', { project_id: p.id, question_id: 'q1', answer: 'x' }], ['save_plan', { project_id: p.id, plan: { modules: [] } }], ['start_run', { project_id: p.id, step: 'analyse' }]] as const) {
      const r = await call(ro, name, args);
      expect(r.isError, name).toBe(true); expect(r.text).toContain('lecture seule');
    }
    expect(t.repos.questions.get(p.id, 'q1')?.status).toBe('en_attente');

    const rw = await t.connect(t.repos.tokens.create(t.user.id, 'w', 'write').token);
    expect((await call(rw, 'answer_question', { project_id: p.id, question_id: 'q1', answer: 'Réussir' })).json().question.status).toBe('repondue');
    const plan = { modules: [{ id: 'a', title: 'Intro' }, { id: 'b', title: 'Suite', prerequisites: ['a'] }] };
    expect((await call(rw, 'save_plan', { project_id: p.id, plan, base_version: 0 })).json()).toMatchObject({ version: 1, author: 'utilisateur' });
    const cycle = { modules: [{ id: 'a', title: 'A', prerequisites: ['b'] }, { id: 'b', title: 'B', prerequisites: ['a'] }] };
    expect((await call(rw, 'save_plan', { project_id: p.id, plan: cycle })).isError).toBe(true);
    // aucun outil destructif
    expect((await rw.listTools()).tools.map((x) => x.name).filter((n) => /delete|archive|remove|cancel/.test(n))).toEqual([]);
  });

  it('start_run : refusé sans connecteur, mis en file avec un connecteur disponible', async () => {
    const t = await setup();
    const p = t.repos.projects.create(t.user.id, 'P', '');
    const rw = await t.connect(t.repos.tokens.create(t.user.id, 'w', 'write').token);
    const refused = await call(rw, 'start_run', { project_id: p.id, step: 'analyse' });
    expect(refused.isError).toBe(true); expect(refused.text).toContain('Connecteur non configuré');
    expect(t.repos.runs.listForProject(p.id)).toHaveLength(0);
    await rw.close(); await t.app.close();

    const adapter = new ScriptedAdapter('claude_code', async () => ({ kind: 'failed', code: 'x', message: 'x' }));
    const t2 = await setup(new AdapterRegistry([adapter]), { AGENT_PROVIDER: 'claude_code' });
    const p2 = t2.repos.projects.create(t2.user.id, 'P', '');
    const c2 = await t2.connect(t2.repos.tokens.create(t2.user.id, 'w', 'write').token);
    expect((await call(c2, 'start_run', { project_id: p2.id, step: 'analyse' })).json()).toMatchObject({ state: 'en_attente', provider: 'claude_code' });
  });
});
