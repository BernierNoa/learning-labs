import type {
  ConnectorStatusDto, Course, DocumentDto, EventDto, HypothesisDto, PlanContent, PlanVersionDto, ProfileDto, ProfileInput,
  ProjectDto, ProviderId, QuestionDto, RunDto, SettingsDto,
} from '@learning-labs/contracts';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

/** Préfixe des appels API : suit le chemin de base de la construction (`/` ou `/learning/`). */
export const API_BASE = `${import.meta.env.BASE_URL}api`;

/** Connecteur d'agent choisi par l'utilisateur (navigateur seulement) ; absent = fournisseur par défaut du serveur. */
export const preferredProvider = {
  get(): ProviderId | undefined {
    try { return (window.localStorage.getItem('ll-provider') as ProviderId | null) ?? undefined; } catch { return undefined; }
  },
  set(id: ProviderId | undefined) {
    try { if (id) window.localStorage.setItem('ll-provider', id); else window.localStorage.removeItem('ll-provider'); } catch { /* stockage indisponible */ }
  },
};
const withProvider = <T extends object>(body?: T) => ({ ...body, provider: preferredProvider.get() });

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: body === undefined || body instanceof FormData ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const reason = data?.error?.details?.reason;
    throw new ApiError(res.status, data?.error?.code ?? 'ERROR', (data?.error?.message ?? `Erreur ${res.status}`) + (reason ? ` — ${reason}` : ''));
  }
  return data as T;
}

export type Creation = {
  run: RunDto | null;
  /** Génération en cours : modules déjà écrits par l'agent. */
  progress: { done: number; total: number; current: string | null } | null;
  /** Relais vers un autre agent après un quota atteint. */
  handover: { from: string; to: string } | null;
  profileVersion: string | null;
  profileApproved: boolean;
  planVersion: number | null;
  planApproved: boolean;
  site: { id: string; version: number } | null;
  approvedSiteId: string | null;
  summary: string | null;
};

export type CourseVersion = { kind?: undefined; id: string; version: number; approved: boolean; course: Course; plan: PlanContent };
export type StaticSiteVersion = { kind: 'static'; id: string; version: number; approved: boolean; title: string; modules: { id: string; title: string; objective?: string }[] };
export type SiteVersion = CourseVersion | StaticSiteVersion;

export const api = {
  creationSite: (id: string, siteId: string) =>
    request<SiteVersion>('GET', `/projects/${id}/creation/site/${siteId}`),
  reviseCreationSite: (id: string, runId: string, feedback: string) =>
    request<Creation>('POST', `/projects/${id}/creation/site`, withProvider({ runId, feedback })),
  approveCreationSite: (id: string, siteId: string) =>
    request<Creation>('POST', `/projects/${id}/creation/approve-site`, { siteId }),
  creation: (id: string) => request<Creation>('GET', `/projects/${id}/creation`),
  startCreation: (id: string) => request<void>('POST', `/projects/${id}/creation/analyse`, withProvider()),
  approveProfile: (id: string, runId: string, profileVersion: string | null, useExistingPlan = false) =>
    request<Creation>('POST', `/projects/${id}/creation/approve-profile`, withProvider({ runId, profileVersion, useExistingPlan })),
  reviseCreationPlan: (id: string, runId: string, feedback: string) =>
    request<Creation>('POST', `/projects/${id}/creation/plan`, withProvider({ runId, feedback })),
  approveCreationPlan: (id: string, runId: string, planVersion: number) =>
    request<Creation>('POST', `/projects/${id}/creation/approve-plan`, withProvider({ runId, planVersion })),
  projects: (archived = false) => request<{ projects: ProjectDto[] }>('GET', `/projects${archived ? '?archived=true' : ''}`).then((r) => r.projects),
  project: (id: string) => request<{ project: ProjectDto }>('GET', `/projects/${id}`).then((r) => r.project),
  createProject: (name: string, description: string) => request<{ project: ProjectDto }>('POST', '/projects', { name, description }).then((r) => r.project),
  updateProject: (id: string, patch: Partial<Pick<ProjectDto, 'name' | 'description'>>) => request<{ project: ProjectDto }>('PATCH', `/projects/${id}`, patch).then((r) => r.project),
  unarchiveProject: (id: string) => request<{ project: ProjectDto }>('POST', `/projects/${id}/unarchive`).then((r) => r.project),
  cancelRun: (id: string, runId: string) => request<{ run: RunDto }>('POST', `/projects/${id}/runs/${runId}/cancel`).then((r) => r.run),
  archiveProject: (id: string) => request<{ project: ProjectDto }>('POST', `/projects/${id}/archive`).then((r) => r.project),
  documents: (id: string) => request<{ documents: DocumentDto[] }>('GET', `/projects/${id}/documents`).then((r) => r.documents),
  uploadDocument: (id: string, file: File) => { const f = new FormData(); f.append('file', file); return request<{ document: DocumentDto }>('POST', `/projects/${id}/documents`, f).then((r) => r.document); },
  deleteDocument: (id: string, docId: string) => request<void>('DELETE', `/projects/${id}/documents/${docId}`),
  profile: (id: string) => request<{ profile: ProfileDto; hypotheses: HypothesisDto[] }>('GET', `/projects/${id}/profile`),
  saveProfile: (id: string, patch: Partial<ProfileInput>) => request<{ profile: ProfileDto }>('PATCH', `/projects/${id}/profile`, patch).then((r) => r.profile),
  questions: (id: string) => request<{ questions: QuestionDto[] }>('GET', `/projects/${id}/questions`).then((r) => r.questions),
  answer: (id: string, qid: string, answer: string | string[]) => request<{ question: QuestionDto }>('PUT', `/projects/${id}/questions/${encodeURIComponent(qid)}/answer`, { answer }).then((r) => r.question),
  plan: (id: string) => request<{ plan: PlanVersionDto | null }>('GET', `/projects/${id}/plan`).then((r) => r.plan),
  savePlan: (id: string, plan: PlanContent, baseVersion: number) => request<{ plan: PlanVersionDto }>('PUT', `/projects/${id}/plan`, { plan, baseVersion }).then((r) => r.plan),
  runs: (id: string) => request<{ runs: RunDto[] }>('GET', `/projects/${id}/runs`).then((r) => r.runs),
  createRun: (id: string, step: string) => request<{ run: RunDto }>('POST', `/projects/${id}/runs`, { step }).then((r) => r.run),
  runEvents: (id: string, runId: string) => request<{ events: EventDto[] }>('GET', `/projects/${id}/runs/${runId}/events`).then((r) => r.events),
  connectors: () => request<{ connectors: ConnectorStatusDto[] }>('GET', '/connectors').then((r) => r.connectors),
  settings: () => request<{ settings: SettingsDto }>('GET', '/settings').then((r) => r.settings),
};
