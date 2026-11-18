import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAsync } from '../hooks';
import { PROJECT_STATE_LABELS, projectNextStep, projectProgress, stateTone } from '../labels';
import { ErrorBox, Loading } from '../ui';

export function Dashboard() {
  const [showArchived, setShowArchived] = useState(false);
  const { data, error, loading, reload } = useAsync(() => api.projects(showArchived), [showArchived]);
  const active = data?.filter((p) => p.state !== 'archive') ?? [];
  const ready = active.filter((p) => p.state === 'apercu_pret' || p.state === 'publie').length;
  const summary = !data ? '' : active.length === 0 ? 'Aucun projet pour l’instant.'
    : `${active.length} projet${active.length > 1 ? 's' : ''} · ${ready} parcours prêt${ready > 1 ? 's' : ''}`;
  return (
    <>
      <header className="page-hero">
        <div>
          <p className="eyebrow">Atelier</p>
          <h1>Tes projets</h1>
          {summary && <p className="lede">{summary}</p>}
        </div>
        <Link to="/projets/nouveau" className="btn">Nouveau projet</Link>
      </header>
      <div className="toolbar">
        <label className="switch"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Afficher les archivés</label>
      </div>
      {loading && !data && <Loading />}
      {error && <ErrorBox message={`Impossible de charger les projets : ${error}`} />}
      {data && (
        <ul className="project-grid">
          {data.map((p) => {
            const next = projectNextStep(p);
            const progress = projectProgress(p);
            return (
              <li key={p.id} className="project-card">
                <div className="project-card__top">
                  <span className={`status status--${stateTone(p.state)}`}>{PROJECT_STATE_LABELS[p.state]}</span>
                  <span className="muted small">{p.documentCount} document{p.documentCount > 1 ? 's' : ''}</span>
                </div>
                <h2><Link to={`/projets/${p.id}/${next.path}`}>{p.name}</Link></h2>
                {p.description && <p className="project-card__desc">{p.description}</p>}
                <div className="project-card__progress">
                  <ol className="mini-steps" aria-label="Avancement du projet">
                    {progress.steps.map((step) => (
                      <li key={step.key} className={step.status}>
                        <span className="sr-only">{step.label} : {step.status === 'done' ? 'terminé' : step.status === 'current' ? 'en cours' : 'à venir'}</span>
                      </li>
                    ))}
                  </ol>
                  <p className="muted small">{progress.caption}</p>
                </div>
                <div className="project-card__foot">
                  {p.state === 'archive'
                    ? <button className="btn secondary sm" onClick={() => api.unarchiveProject(p.id).then(reload)}>Désarchiver</button>
                    : <Link to={`/projets/${p.id}/${next.path}`} className={`btn sm ${progress.complete ? '' : 'secondary'}`}>{next.label}</Link>}
                </div>
              </li>
            );
          })}
          <li>
            <Link to="/projets/nouveau" className="project-card project-card--new">
              <span className="project-card__plus" aria-hidden="true">+</span>
              <strong>Nouveau projet</strong>
              <span className="muted small">Dépose un cours : l’IA en fait un parcours interactif.</span>
            </Link>
          </li>
        </ul>
      )}
    </>
  );
}
