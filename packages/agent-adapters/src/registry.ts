import type { ProviderId } from '@learning-labs/contracts';
import type { PlatformConfig } from '@learning-labs/contracts';
import { ClaudeCodeAdapter } from './claude-code';
import { createClaudeCodeAdapter, createCodexAdapter } from './unconfigured';
import type { AgentAdapter } from './types';

export class AdapterRegistry {
  private adapters = new Map<ProviderId, AgentAdapter>();
  constructor(adapters: AgentAdapter[]) {
    for (const a of adapters) this.adapters.set(a.id, a);
  }
  get(id: ProviderId): AgentAdapter | undefined { return this.adapters.get(id); }
  all(): AgentAdapter[] { return [...this.adapters.values()]; }
  async statuses() { return Promise.all(this.all().map((a) => a.checkAvailability())); }
}

/** Codex reste désactivé ; Claude Code n'est actif que si AGENT_PROVIDER=claude_code. */
export function createDefaultRegistry(cfg?: PlatformConfig): AdapterRegistry {
  const claude = cfg && cfg.agentProvider === 'claude_code' ? new ClaudeCodeAdapter(cfg) : createClaudeCodeAdapter();
  return new AdapterRegistry([createCodexAdapter(), claude]);
}
