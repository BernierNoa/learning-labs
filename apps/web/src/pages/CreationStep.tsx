import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAsync } from '../hooks';
import { ErrorBox, Loading } from '../ui';
import { PendingQuestions } from './LearnStep';

export function CreationStep({ projectId, onChange }: { projectId: string; onChange: () => void }) {
  const { data, error, loading, reload } = useAsync(() => api.creation(projectId), [projectId]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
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
    try { await action(); reload(); }
    catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }

  if (loading && !data) return <Loading />;
  if (!data) return <ErrorBox message={error ?? 'Parcours inaccessible'} />;

  return <section className="stack">
    <h2>Créer mon parcours avec l’IA</h2>
    <ol className="steps" aria-label="Étapes de création">
      <li><span aria-current="step">Profil d’apprentissage</span></li>
      <li>Plan pédagogique</li>
      <li>Site d’apprentissage</li>
    </ol>
    {(message || error) && <ErrorBox message={message ?? error ?? ''} />}
    {run?.error && <ErrorBox message={run.error} />}
    {!run || run.state === 'echouee' || run.state === 'annulee' ? <>
      <p>L’IA analyse ton profil et tes documents, puis te pose des questions si besoin.</p>
      <div><button className="btn" disabled={busy} onClick={() => act(() => api.startCreation(projectId))}>
        {run ? 'Relancer l’analyse' : 'Lancer l’analyse du profil'}
      </button></div>
    </> : null}
    {run?.state === 'en_attente' && <p role="status">Analyse dans la file d’attente…</p>}
    {run?.state === 'active' && <p role="status">L’IA analyse ton profil…</p>}
    {run?.state === 'attente_utilisateur' && <PendingQuestions projectId={projectId} runId={run.id} onChange={reload} />}
    {run?.state === 'reussie' && <>
      <h3>Synthèse du profil</h3>
      <p style={{ whiteSpace: 'pre-wrap' }}>{data.summary}</p>
      <div className="plan-actions">
        <Link className="btn secondary" to="../apprentissage">Modifier le profil</Link>
        {data.profileApproved ? <p role="status">Profil validé</p> :
          <button className="btn" disabled={busy} onClick={() => act(() => api.approveProfile(projectId, run.id, data.profileVersion))}>Valider le profil</button>}
      </div>
    </>}
  </section>;
}
