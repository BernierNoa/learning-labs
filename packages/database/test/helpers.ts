import { createRepositories, migrate, openDatabase } from '../src';

export function memoryRepos() {
  const db = openDatabase(':memory:');
  migrate(db);
  const repos = createRepositories(db);
  const alice = repos.users.upsert('t:alice', 'alice@test', 'Alice');
  const bob = repos.users.upsert('t:bob', 'bob@test', 'Bob');
  return { db, repos, alice, bob };
}

export const validResult = {
  summary: 'ok',
  validation: { passed: true, checks: [{ name: 'structure', passed: true }] },
};
