import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAsync } from '../hooks';
import { PROJECT_STATE_LABELS, projectNextStep } from '../labels';
import { Empty, ErrorBox, Loading } from '../ui';

export function Dashboard() {
  const [showArchived, setShowArchived] = useState(false);
  const { data, error, loading, reload } = useAsync(() => api.projects(showArchived), [showArchived]);
  return (
    <>
      <div className="page-heading">
        <h1>Projets</h1>
        <Link to="/projets/nouveau" className="btn">Nouveau projet</Link>
      </div>
      <label className="archive-filter"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Afficher les archivés</label>
      {loading && <Loading />}
      {error && <ErrorBox message={`Impossible de charger les projets : ${error}`} />}
      {data && data.length === 0 && (
        <Empty title="Aucun projet pour l’instant">Crée ton premier projet, puis dépose un PDF, un fichier Markdown ou un texte.</Empty>
      )}
      {data && data.length > 0 && (
        <ul className="project-list">
          {data.map((p) => {
            const next = projectNextStep(p);
            return (
            <li key={p.id} className="project-row">
              <div className="project-name"><h2><Link to={`/projets/${p.id}/${next.path}`}>{p.name}</Link></h2>
              {p.description && <p className="muted small">{p.description}</p>}</div>
              <div className="meta">
                <span className={`badge ${p.state === 'erreur' ? 'err' : 'accent'}`}>{PROJECT_STATE_LABELS[p.state]}</span>
                <span className="muted small">{p.documentCount} document{p.documentCount > 1 ? 's' : ''}</span>
              </div>
              {p.state === 'archive'
                ? <button className="btn secondary sm" onClick={() => api.unarchiveProject(p.id).then(reload)}>Désarchiver</button>
                : <Link to={`/projets/${p.id}/${next.path}`} className="btn secondary sm">{next.label}</Link>}
            </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
