// RÉSERVÉ AUX TESTS : jamais enregistré dans le registre de production.
import type { ProviderId } from '@learning-labs/contracts';
import type { AgentAdapter, AgentEventSink, AgentOutcome, AgentResumeRequest, AgentStartRequest, SkillCheckRequest } from './types';

export class ScriptedAdapter implements AgentAdapter {
  readonly label = 'Scripted (tests)';
  readonly supportedSteps = ['analyse', 'plan', 'prototype', 'generation', 'verification', 'revision'] as const;
  cancelled: string[] = [];
  constructor(
    public readonly id: ProviderId,
    private script: (req: AgentStartRequest, sink: AgentEventSink) => Promise<AgentOutcome>,
  ) {}
  async checkAvailability() { return { id: this.id, label: this.label, available: true, reason: null }; }
  /** Dossier du skill utilisé pour contrôler un site généré (tests). */
  skillDirPath: string | null = null;
  async skillDir() { if (!this.skillDirPath) throw new Error('skillDirPath non défini'); return this.skillDirPath; }
  skillChecks: string[] = [];
  skillPresent = true;
  async ensureSkill(req: SkillCheckRequest) {
    this.skillChecks.push(req.skillName);
    return this.skillPresent ? { present: true, installed: false } : { present: false, installed: req.source !== null };
  }
  start(req: AgentStartRequest, sink: AgentEventSink) { return this.script(req, sink); }
  resume(req: AgentResumeRequest, sink: AgentEventSink) { return this.script(req, sink); }
  async cancel(runId: string) { this.cancelled.push(runId); }
}

/** Faux binaire `claude` (script Node) : comportement piloté par FAKE_SCENARIO. Réservé aux tests. */
export const FAKE_CLAUDE_SCRIPT = `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log('0.0.0-fake'); process.exit(0); }
if (a[0] === 'auth') { console.log(JSON.stringify({ loggedIn: process.env.FAKE_LOGGED_IN !== '0' })); process.exit(0); }
const sc = process.env.FAKE_SCENARIO;
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-42' }));
fs.writeFileSync('args.txt', JSON.stringify(a));
const ok = { summary: 'analyse faite', validation: { passed: true, checks: [{ name: 'lecture', passed: true }] }, artifacts: [] };
const q = { type: 'question.requested', payload: { questionId: 'q1', kind: 'texte_libre', prompt: 'Objectif ?', options: [] } };
if (sc === 'bad-json-once') { if (a.includes('--resume')) fs.appendFileSync('events.jsonl', JSON.stringify(q) + '\\n'); else { fs.appendFileSync('events.jsonl', '{"type":"question.requested","payload":{"questionId":"q1"\\n'); fs.writeFileSync('result.json', JSON.stringify(ok)); } }
else if (sc === 'site-flow' || sc === 'site-flow-long') {
  const n = fs.existsSync('n.txt') ? Number(fs.readFileSync('n.txt', 'utf8')) + 1 : 1; fs.writeFileSync('n.txt', String(n));
  const res = (extra) => fs.writeFileSync('result.json', JSON.stringify({ summary: 'site', validation: { passed: true, checks: ['contrôle a', 'contrôle b'] }, site: { dir: 'site' }, ...extra }));
  if (n === 1) { fs.mkdirSync('site/modules', { recursive: true }); fs.writeFileSync('site/modules/01-m1.json', '{"id":"m1"}'); fs.writeFileSync('site/theme.css', 'BAD'); res({}); }
  else if (n === 2) { fs.writeFileSync('site/theme.css', 'ok'); res(sc === 'site-flow-long' ? { summary: 'x'.repeat(6000) } : {}); }
  else res({});
}
else if (sc === 'long-summary-once') { fs.writeFileSync('result.json', JSON.stringify({ ...ok, summary: a.includes('--resume') ? 'court' : 'x'.repeat(6000) })); }
else if (sc === 'forgot-once') { if (a.includes('--resume')) fs.writeFileSync('result.json', JSON.stringify(ok)); }
else if (sc === 'complete') { fs.writeFileSync('result.json', JSON.stringify(ok)); }
else if (sc === 'question') { fs.appendFileSync('events.jsonl', JSON.stringify(q) + '\\n'); }
else if (sc === 'bad-event') { fs.appendFileSync('events.jsonl', '{"type":"inconnu"}\\n'); fs.writeFileSync('result.json', JSON.stringify(ok)); }
else if (sc === 'quota') {
  fs.writeFileSync('result.json', JSON.stringify(ok));
  console.log(JSON.stringify({type:'result',is_error:true,result:"You've hit your session limit"}));
  process.exit(1);
}
else if (sc === 'quota-nothing') {
  console.log(JSON.stringify({type:'result',is_error:true,result:"You've hit your usage limit"}));
  process.exit(1);
}
else if (sc === 'fail') { console.error('boum'); process.exit(3); }
else if (sc === 'hang') { setInterval(() => {}, 1000); return; }
else if (sc === 'nothing') { }
console.log(JSON.stringify({ type: 'result', is_error: false, result: 'ok', session_id: 'sess-42' }));
`;
