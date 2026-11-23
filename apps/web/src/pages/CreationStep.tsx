import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAsync } from '../hooks';
import { ErrorBox, Field, Loading } from '../ui';
import { PendingQuestions } from './LearnStep';
import { PlanStep } from './PlanStep';
import { CoursePreview } from './CoursePreview';
import { ProviderPicker } from './ProviderPicker';

const AGENT_LABELS: Record<string, string> = { claude_code: 'Claude Code', antigravity: 'Antigravity (agy)', codex: 'Codex' };

export function CreationStep({ projectId, onChange }: { projectId: string; onChange: () => void }) {
  const { data, error, loading, reload, set } = useAsync(() => api.creation(projectId), [projectId]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const run = data?.run;
  const running = run?.state === 'active' || run?.state === 'en_attente' || run?.state === 'attente_utilisateur';

  useEffect(() => {
    if (!running) return;
    const interval = window.setInterval(reload, 2000);
    return () => window.clearInterval(interval);
  }, [running, reload]);

  useEffect(() => {
    if (run?.state) onChange();
  }, [run?.state, onChange]);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setMessage(null);
    try { await action(); setFeedback(''); reload(); }
    catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }

  if (loading && !data) return <Loading />;
  if (!data) return <ErrorBox message={error ?? 'Parcours inaccessible'} />;

  const needsAnalysis = !data.profileApproved;
  const creatingSite = data.planApproved;
  const editingPlan = !needsAnalysis && !creatingSite;
  const retry = run?.state === 'echouee' || run?.state === 'annulee';

  return <section className="stack">
    <h2>Créer mon parcours avec l’IA</h2>
    <ProviderPicker disabled={running} />
    <ol className="progress-steps" aria-label="Étapes de création">
      <li aria-current={needsAnalysis ? 'step' : undefined} data-done={data.profileApproved || undefined}><span className="step-dot" aria-hidden="true">{data.profileApproved ? '✓' : 1}</span>Profil d’apprentissage</li>
      <li aria-current={editingPlan ? 'step' : undefined} data-done={data.planApproved || undefined}><span className="step-dot" aria-hidden="true">{data.planApproved ? '✓' : 2}</span>Plan pédagogique</li>
      <li aria-current={creatingSite ? 'step' : undefined} data-done={(data.site?.id && data.site.id === data.approvedSiteId) || undefined}><span className="step-dot" aria-hidden="true">{data.site?.id && data.site.id === data.approvedSiteId ? '✓' : 3}</span>Site d’apprentissage</li>
    </ol>
    {(message || error) && <ErrorBox message={message ?? error ?? ''} />}
    {run?.error && <ErrorBox message={run.error} />}
    {!run || (needsAnalysis && !running && (retry || run.step !== 'analyse')) ? <>
      <p>L’IA analyse ton profil et tes documents, puis te pose des questions si besoin.</p>
      <div><button className="btn" disabled={busy} onClick={() => act(() => api.startCreation(projectId))}>
        {run ? 'Relancer l’analyse' : 'Lancer l’analyse du profil'}
      </button></div>
    </> : null}
    {run?.state === 'en_attente' && <p role="status" className="status-line">Tâche dans la file d’attente…</p>}
    {data.handover && running && <div className="alert" role="status">Le quota de l’agent précédent est atteint : la tâche continue avec <strong>{AGENT_LABELS[data.handover.to] ?? data.handover.to}</strong>, sans repartir de zéro.</div>}
    {run?.state === 'active' && <p role="status" className="status-line status-line--busy">{run.step === 'analyse' ? 'L’IA analyse ton profil…' : run.step === 'generation' ? 'L’IA construit ton site d’apprentissage…' : 'L’IA prépare ton plan pédagogique…'}</p>}
    {run?.state === 'active' && data.progress && <div>
      <progress max={data.progress.total} value={data.progress.done} aria-label="Avancement de la génération" style={{ width: '100%' }} />
      <p className="muted small">{data.progress.done} module{data.progress.done > 1 ? 's' : ''} sur {data.progress.total} écrit{data.progress.done > 1 ? 's' : ''}{data.progress.current ? ` · en cours : ${data.progress.current}` : ' · contrôle final en cours'}</p>
    </div>}
    {run?.state === 'attente_utilisateur' && <PendingQuestions projectId={projectId} runId={run.id} onChange={reload} />}
    {running && run && <div><button className="btn secondary" disabled={busy} onClick={() => act(() => api.cancelRun(projectId, run.id))}>Annuler la tâche</button></div>}
    {needsAnalysis && run?.step === 'analyse' && run.state === 'reussie' && <>
      <h3>Synthèse du profil</h3>
      <p style={{ whiteSpace: 'pre-wrap' }}>{data.summary}</p>
      <div className="plan-actions">
        <Link className="btn secondary" to="../apprentissage">Modifier le profil</Link>
        <button className="btn" disabled={busy} onClick={() => act(() => api.approveProfile(projectId, run.id, data.profileVersion))}>
          Valider le profil et créer le plan
        </button>
        {data.planVersion && <button className="btn secondary" disabled={busy}
          onClick={() => act(() => api.approveProfile(projectId, run.id, data.profileVersion, true))}>
          Valider le profil et reprendre mon plan
        </button>}
      </div>
    </>}
    {editingPlan && run && !running && <>
      {(run.state === 'reussie' || run.step === 'generation') && <PlanStep projectId={projectId} onChange={() => { reload(); onChange(); }} awaitingAnswer={false}
        approved={data.planApproved} approve={async (version) => set(await api.approveCreationPlan(projectId, run.id, version))} />}
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        void act(() => api.reviseCreationPlan(projectId, run.id, feedback));
      }}>
        <Field id="plan-feedback" label={retry ? 'Précisions pour la relance (facultatif)' : 'Que veux-tu ajuster dans le plan ?'}>
          <textarea id="plan-feedback" value={feedback} onChange={(event) => setFeedback(event.target.value)} maxLength={5000} />
        </Field>
        <div><button className="btn secondary" disabled={busy || (!retry && !feedback.trim())}>
          {retry ? 'Relancer la création du plan' : 'Demander une révision du plan'}
        </button></div>
      </form>
    </>}
    {creatingSite && run && !running && <>
      {data.site && <>
        <div><Link className="btn secondary" to={`../cours/${data.site.id}`}>Ouvrir en pleine page</Link></div>
        <CoursePreview key={data.site.id} projectId={projectId} siteId={data.site.id} />
        <div className="plan-actions">
          {data.approvedSiteId === data.site.id ? <>
            <p role="status">Cette version est validée.</p>
            <Link className="btn" to={`../cours/${data.site.id}`}>Ouvrir le site d’apprentissage</Link>
          </> : <button className="btn" disabled={busy}
            onClick={() => act(() => api.approveCreationSite(projectId, data.site!.id))}>Valider cette version</button>}
        </div>
      </>}
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        void act(() => api.reviseCreationSite(projectId, run.id, feedback));
      }}>
        <Field id="site-feedback" label={retry ? 'Précisions pour la relance (facultatif)' : 'Que veux-tu ajuster dans le site ?'}>
          <textarea id="site-feedback" value={feedback} onChange={(event) => setFeedback(event.target.value)} maxLength={5000} />
        </Field>
        <div><button className="btn secondary" disabled={busy || (!retry && !feedback.trim())}>
          {retry ? 'Relancer la génération du site' : 'Demander une retouche'}
        </button></div>
      </form>
    </>}
  </section>;
}
