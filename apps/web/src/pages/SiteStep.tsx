import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { EventDto, ProjectState } from '@learning-labs/contracts';
import { api, API_BASE } from '../api';
import { useAsync } from '../hooks';
import { RUN_STATE_LABELS, STEP_LABELS } from '../labels';
import { CoursePreview } from './CoursePreview';
import { Empty, ErrorBox, Loading } from '../ui';

export function SiteStep({ projectId, state, onChange }: { projectId: string; state: ProjectState; onChange: () => void }) {
  const creation = useAsync(() => api.creation(projectId), [projectId]);
  const runs = useAsync(() => api.runs(projectId), [projectId]);
  const [msg, setMsg] = useState<string | null>(null);
  const [searchParams] = useSearchParams();
  const launchedRun = searchParams.get('run');
  const [selected, setSelected] = useState(launchedRun);
  useEffect(() => {
    if (launchedRun) document.getElementById('activite')?.scrollIntoView();
  }, [launchedRun]);
  const [events, setEvents] = useState<EventDto[]>([]);

  // Rafraîchit la liste tant qu'une tâche est ouverte.
  const open = runs.data?.some((r) => ['en_attente', 'active', 'attente_utilisateur'].includes(r.state));
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => { runs.reload(); creation.reload(); onChange(); }, 3000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Événements en direct (Server-Sent Events) pour la tâche sélectionnée.
  useEffect(() => {
    setEvents([]);
    if (!selected) return;
    const es = new EventSource(`${API_BASE}/projects/${projectId}/runs/${selected}/events/stream`);
    const onEvent = (m: MessageEvent) => setEvents((prev) => { const e = JSON.parse(m.data) as EventDto; return prev.some((x) => x.seq === e.seq) ? prev : [...prev, e]; });
    for (const t of ['run.queued', 'run.started', 'run.skill_checked', 'run.awaiting_user', 'run.resumed', 'run.succeeded', 'run.cancelled', 'run.interrupted', 'question.requested', 'plan.proposed', 'design.proposed', 'artifact.ready', 'validation.completed', 'run.failed']) es.addEventListener(t, onEvent);
    es.addEventListener('end', () => es.close());
    return () => es.close();
  }, [projectId, selected]);

  return (
    <section>
      <div className="section-heading"><h2>Aperçu du site</h2></div>
      {creation.loading && !creation.data ? <Loading /> : creation.error ? <ErrorBox message={creation.error} /> :
        creation.data?.approvedSiteId ? <>
          <p><Link className="btn" to={`../cours/${creation.data.approvedSiteId}`}>Ouvrir le site d’apprentissage</Link></p>
          <CoursePreview key={creation.data.approvedSiteId} projectId={projectId} siteId={creation.data.approvedSiteId} />
        </> :
        <div className="site-empty">
          <Empty title="Aucun site validé">
            <Link className="btn secondary" to="../creation">{creation.data?.site ? 'Essayer et valider l’aperçu' : 'Ouvrir le parcours de création'}</Link>
          </Empty>
        </div>}

      <h3 id="activite">Activité du projet</h3>
      {state === 'questions_en_attente' && (
        <Link className="btn" to="../apprentissage">Répondre aux questions</Link>
      )}
      {msg && <ErrorBox message={msg} />}
      {runs.loading && !runs.data && <Loading />}
      {runs.error && <ErrorBox message={runs.error} />}
      {runs.data?.length === 0 && <Empty title="Aucune tâche">Les analyses et les autres tâches du projet apparaîtront ici.</Empty>}
      <ul className="list">
        {runs.data?.map((r) => (
          <li key={r.id}>
            <span><strong>{STEP_LABELS[r.step]}</strong> · {r.provider}<br /><span className="muted small">{new Date(r.createdAt).toLocaleString('fr-FR')}{r.error ? ` · ${r.error}` : ''}</span></span>
            <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span className={`badge ${r.state === 'echouee' ? 'err' : ''}`}>{RUN_STATE_LABELS[r.state]}</span>
              {['en_attente', 'active', 'attente_utilisateur'].includes(r.state) && <button className="btn danger sm" onClick={() => api.cancelRun(projectId, r.id).then(() => { runs.reload(); creation.reload(); onChange(); }).catch((e: Error) => setMsg(e.message))}>Annuler</button>}
              <button className="btn secondary sm" aria-pressed={selected === r.id} onClick={() => setSelected(selected === r.id ? null : r.id)}>Événements</button>
            </span>
          </li>))}
      </ul>
      {selected && (
        <pre className="events" aria-label="Événements de la tâche">{events.length ? events.map((e) => `#${e.seq} ${e.type} ${JSON.stringify(e.payload)}`).join('\n') : 'Aucun événement.'}</pre>
      )}
    </section>
  );
}
