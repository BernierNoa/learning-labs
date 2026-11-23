import type { RunStep as _RunStep, AgentEvent, ConnectorStatusDto, Course, ProfileInput, ProviderId, QuestionDto, RunStep, PlanContent } from '@learning-labs/contracts';

/** Contexte EXPLICITE fourni à l'agent : la conversation de l'agent n'est jamais la mémoire du projet. */
export type AgentContext = {
  projectId: string;
  projectName: string;
  profile: ProfileInput;
  documents: { id: string; originalName: string; type: string; sha256: string }[];
  answeredQuestions: Pick<QuestionDto, 'id' | 'prompt' | 'answer'>[];
  currentPlan: PlanContent | null;
  analysisSummary?: string;
  feedback?: string;
  previousCourse?: Course;
};

export type GuideRef = { version: string | null; digest: string | null };

/** Fichier source privé à mettre à disposition de l'agent dans son espace de travail. */
export type DocumentFile = { id: string; originalName: string; sourcePath: string };

export type AgentStartRequest = {
  runId: string;
  step: RunStep;
  /** Espace de travail isolé par exécution (à fournir par l'orchestrateur ; jamais le dépôt de la plateforme). */
  workspaceDir: string;
  context: AgentContext;
  documentFiles: DocumentFile[];
  guide: GuideRef;
  /** Génération : dossier de la version précédente du site, à reprendre pour une retouche. */
  previousSiteDir?: string;
  /** Relais : un autre agent a déjà travaillé dans cet espace de travail (quota atteint) ; il faut poursuivre, pas recommencer. */
  continuation?: { previousAgent: string };
  signal: AbortSignal;
};

export type AgentResumeRequest = AgentStartRequest & {
  externalSessionId: string | null;
  /** Réponses utilisateur apportées depuis la dernière interruption. */
  newAnswers: { questionId: string; answer: string | string[] }[];
};

/** Destination des événements et métadonnées de session produits par l'agent. */
export interface AgentEventSink {
  emit(event: AgentEvent): void | Promise<void>;
  recordSession(externalSessionId: string): void | Promise<void>;
}

export type AgentOutcome =
  | { kind: 'completed'; result: unknown }
  | { kind: 'awaiting_user' }
  | { kind: 'failed'; code: string; message: string };

export type SkillCheckRequest = {
  skillName: string;
  /** Où télécharger le skill s'il est absent ; null = aucune source configurée. */
  source: string | null;
  workspaceDir: string;
  signal: AbortSignal;
};

export type SkillCheckResult = { present: boolean; installed: boolean; detail?: string };

export class ConnectorNotConfiguredError extends Error {
  constructor(public provider: ProviderId) {
    super('Connecteur non configuré');
  }
}

export interface AgentAdapter {
  readonly id: ProviderId;
  readonly label: string;
  /** Étapes réellement prises en charge ; les autres sont refusées explicitement. */
  readonly supportedSteps: readonly _RunStep[];
  checkAvailability(): Promise<ConnectorStatusDto>;
  /**
   * Règle des workers de lancement : demander à l'IA si elle possède le skill ;
   * sinon le lui faire télécharger (depuis `source`) avant de démarrer.
   */
  ensureSkill(req: SkillCheckRequest): Promise<SkillCheckResult>;
  /** Dossier du skill installé pour cet agent (valideur et starter), si le connecteur en dispose. */
  skillDir?(): Promise<string>;
  start(req: AgentStartRequest, sink: AgentEventSink): Promise<AgentOutcome>;
  resume(req: AgentResumeRequest, sink: AgentEventSink): Promise<AgentOutcome>;
  /** Demande d'arrêt de la session externe (en plus du signal d'annulation). */
  cancel(runId: string, externalSessionId: string | null): Promise<void>;
}
