import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAsync } from '../hooks';
import { PROJECT_STATE_LABELS } from '../labels';
import { Empty, ErrorBox, Loading } from '../ui';

export function Dashboard() {
  const [showArchived, setShowArchived] = useState(false);
  const { data, error, loading, reload } = useAsync(() => api.projects(showArchived), [showArchived]);
  return (
    <>
      <section className="hero">
        <h1>Qu’est-ce qu’on apprend aujourd’hui ?</h1>
        <p>Dépose un cours, dis comment tu apprends, et le labo te construit le site qui va avec.</p>
        <Link to="/projets/nouveau" className="btn">Nouveau projet</Link>
      </section>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 12 }}>
        <h2>Tes projets</h2>
        <label className="checks small muted" style={{ display: 'flex', gap: 8 }}><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />Afficher les archivés</label>
      </div>
      {loading && <Loading />}
      {error && <ErrorBox message={`Impossible de charger les projets : ${error}`} />}
      {data && data.length === 0 && (
        <Empty title="Aucun projet pour l’instant">Crée ton premier projet, puis dépose un PDF, un fichier Markdown ou un texte.</Empty>
      )}
      {data && data.length > 0 && (
        <ul className="grid" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {data.map((p) => (
            <li key={p.id} className="card">
              <h3><Link to={`/projets/${p.id}`}>{p.name}</Link></h3>
              {p.description && <p className="muted small">{p.description}</p>}
              <div className="meta">
                <span className={`badge ${p.state === 'erreur' ? 'err' : 'accent'}`}>{PROJECT_STATE_LABELS[p.state]}</span>
                <span className="muted small">{p.documentCount} document{p.documentCount > 1 ? 's' : ''}</span>
              </div>
              {p.state === 'archive'
                ? <button className="btn secondary sm" onClick={() => api.unarchiveProject(p.id).then(reload)}>Désarchiver</button>
                : <Link to={`/projets/${p.id}`} className="btn secondary sm">Reprendre</Link>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
