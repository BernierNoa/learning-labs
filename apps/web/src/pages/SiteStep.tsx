import { useEffect, useState } from 'react';
import type { EventDto, ProjectState } from '@learning-labs/contracts';
import { api, API_BASE } from '../api';
import { useAsync } from '../hooks';
import { RUN_STATE_LABELS, STEP_LABELS } from '../labels';
import { Empty, ErrorBox, Loading, NOT_CONFIGURED } from '../ui';

const ACTIONS = [
  { step: 'prototype', label: 'Essayer un premier module' },
  { step: 'generation', label: 'Générer le parcours complet' },
  { step: 'revision', label: 'Demander une modification ciblée' },
];

export function SiteStep({ projectId, state, onChange }: { projectId: string; state: ProjectState; onChange: () => void }) {
  const runs = useAsync(() => api.runs(projectId), [projectId]);
  const [msg, setMsg] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<'ordinateur' | 'mobile'>('ordinateur');
  const [events, setEvents] = useState<EventDto[]>([]);

  // Rafraîchit la liste tant qu'une tâche est ouverte.
  const open = runs.data?.some((r) => ['en_attente', 'active', 'attente_utilisateur'].includes(r.state));
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => { runs.reload(); onChange(); }, 3000);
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

  async function trigger(step: string) {
    setMsg(null);
    try { await api.createRun(projectId, step); runs.reload(); onChange(); } catch (e) { setMsg((e as Error).message); }
  }

  return (
    <section>
      <h2 style={{ marginTop: 0 }}>Le site</h2>
      <div className="alert" role="status">Génération réelle indisponible à cette étape : {NOT_CONFIGURED.toLowerCase()}. Rien n’est simulé.</div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {ACTIONS.map((a) => <button key={a.step} className="btn secondary" onClick={() => trigger(a.step)}>{a.label}</button>)}
      </div>
      {msg && <ErrorBox message={msg.startsWith(NOT_CONFIGURED) ? `${msg} (aucune tâche n’a été créée)` : msg} />}

      <h3 style={{ marginTop: 32 }}>Aperçu</h3>
      <div role="group" aria-label="Taille de l’aperçu" style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        {(['ordinateur', 'mobile'] as const).map((v) => <button key={v} className={`btn sm ${view === v ? '' : 'secondary'}`} aria-pressed={view === v} onClick={() => setView(v)}>{v === 'ordinateur' ? 'Ordinateur' : 'Mobile'}</button>)}
      </div>
      <div className="preview">
        <div className="frame" style={view === 'mobile' ? { maxWidth: 320 } : undefined}>
          <div><strong>Aucun aperçu</strong><p className="muted small">{state === 'apercu_pret' || state === 'publie' ? 'Version introuvable.' : 'Le site apparaîtra ici après une génération réussie.'}</p></div>
        </div>
        <div className="stack">
          <div className="card"><h3>Versions</h3><p className="muted small" style={{ margin: 0 }}>Aucune version générée.</p></div>
          <div className="card"><h3>Ajustements</h3><p className="muted small" style={{ margin: 0 }}>Les demandes de retouche apparaîtront ici.</p></div>
        </div>
      </div>

      <h3 style={{ marginTop: 32 }}>Tâches</h3>
      {runs.loading && !runs.data && <Loading />}
      {runs.error && <ErrorBox message={runs.error} />}
      {runs.data?.length === 0 && <Empty title="Aucune tâche">Les tâches de génération et leurs événements s’afficheront ici.</Empty>}
      <ul className="list">
        {runs.data?.map((r) => (
          <li key={r.id}>
            <span><strong>{STEP_LABELS[r.step]}</strong> · {r.provider}<br /><span className="muted small">{new Date(r.createdAt).toLocaleString('fr-FR')}{r.error ? ` · ${r.error}` : ''}</span></span>
            <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span className={`badge ${r.state === 'echouee' ? 'err' : ''}`}>{RUN_STATE_LABELS[r.state]}</span>
              {['en_attente', 'active', 'attente_utilisateur'].includes(r.state) && <button className="btn danger sm" onClick={() => api.cancelRun(projectId, r.id).then(() => { runs.reload(); onChange(); }).catch((e: Error) => setMsg(e.message))}>Annuler</button>}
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
