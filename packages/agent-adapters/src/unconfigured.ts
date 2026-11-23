import type { ProviderId } from '@learning-labs/contracts';
import { CONNECTOR_NOT_CONFIGURED_MESSAGE } from '@learning-labs/contracts';
import { ConnectorNotConfiguredError, type AgentAdapter } from './types';

/**
 * Adaptateur dont l'exécution réelle est volontairement désactivée à cette étape.
 * Il ne produit jamais de faux résultat : toute tentative échoue explicitement.
 */
export class UnconfiguredAdapter implements AgentAdapter {
  readonly supportedSteps = [] as const;
  constructor(public readonly id: ProviderId, public readonly label: string) {}

  async checkAvailability() {
    return { id: this.id, label: this.label, available: false, reason: CONNECTOR_NOT_CONFIGURED_MESSAGE };
  }
  async ensureSkill(): Promise<never> { throw new ConnectorNotConfiguredError(this.id); }
  async start(): Promise<never> { throw new ConnectorNotConfiguredError(this.id); }
  async resume(): Promise<never> { throw new ConnectorNotConfiguredError(this.id); }
  async cancel(): Promise<void> { /* rien à annuler : aucune session n'a pu démarrer */ }
}

export const createCodexAdapter = () => new UnconfiguredAdapter('codex', 'Codex');
export const createClaudeCodeAdapter = () => new UnconfiguredAdapter('claude_code', 'Claude Code');
export const createAntigravityAdapter = () => new UnconfiguredAdapter('antigravity', 'Antigravity (agy)');
