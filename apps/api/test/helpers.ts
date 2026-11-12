import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { loadPlatformConfig, type PlatformConfig } from '@learning-labs/contracts';
import { createRepositories, migrate, openDatabase } from '@learning-labs/database';
import type { AdapterRegistry } from '@learning-labs/agent-adapters';
import { buildApp } from '../src/app';

export const PROXY_SECRET = 'secret-de-test-0123456789';

export async function makeApp(env: Record<string, string> = {}, adapters?: AdapterRegistry) {
  const dataDir = mkdtempSync(join(tmpdir(), 'll-test-'));
  const config: PlatformConfig = loadPlatformConfig({ NODE_ENV: 'test', DATA_DIR: dataDir, ...env });
  const db = openDatabase(':memory:');
  migrate(db);
  const repos = createRepositories(db);
  const app: FastifyInstance = await buildApp({ config, repos, adapters });
  return { app, repos, config, dataDir, close: async () => { await app.close(); db.close(); rmSync(dataDir, { recursive: true, force: true }); } };
}

export function multipart(filename: string, content: Buffer | string, field = 'file') {
  const boundary = '----llboundary' + Math.random().toString(16).slice(2);
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`;
  const payload = Buffer.concat([Buffer.from(head), Buffer.isBuffer(content) ? content : Buffer.from(content), Buffer.from(`\r\n--${boundary}--\r\n`)]);
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
