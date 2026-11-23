import type { ProviderId } from '@learning-labs/contracts';
import type { PlatformConfig } from '@learning-labs/contracts';
import { ClaudeCodeAdapter } from './claude-code';
import { AntigravityAdapter } from './antigravity';
import { createAntigravityAdapter, createClaudeCodeAdapter, createCodexAdapter } from './unconfigured';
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

/** Codex reste désactivé ; Claude Code et Antigravity ne sont actifs que s'ils sont listés (AGENT_PROVIDER, AGENT_ENABLED_PROVIDERS). */
export function createDefaultRegistry(cfg?: PlatformConfig): AdapterRegistry {
  const claude = cfg?.enabledProviders.includes('claude_code') ? new ClaudeCodeAdapter(cfg) : createClaudeCodeAdapter();
  const antigravity = cfg?.enabledProviders.includes('antigravity') ? new AntigravityAdapter(cfg) : createAntigravityAdapter();
  return new AdapterRegistry([createCodexAdapter(), claude, antigravity]);
}
