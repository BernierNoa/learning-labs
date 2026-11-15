import { Link, NavLink, Route, Routes, useMatch } from 'react-router-dom';
import { api } from './api';
import { useAsync } from './hooks';
import { Dashboard } from './pages/Dashboard';
import { NewProject } from './pages/NewProject';
import { ProjectLayout } from './pages/ProjectLayout';
import { CoursePage } from './pages/CoursePage';
import { Settings } from './pages/Settings';

function ConnectorPill() {
  const { data, error } = useAsync(api.connectors, []);
  const ready = data?.filter((c) => c.available).length ?? 0;
  const label = error ? 'API injoignable' : !data ? 'Connecteurs…' : ready > 0 ? `Connecteurs : ${ready}/${data.length} prêts` : 'Connecteurs : non configurés';
  return (
    <Link to="/reglages" className="pill" aria-label={label}>
      <span className={`dot ${ready > 0 ? 'ok' : ''}`} aria-hidden="true" />{label}
    </Link>
  );
}

export function App() {
  const course = useMatch('/projets/:id/cours/:siteId');
  if (course) return <CoursePage key={course.pathname} projectId={course.params.id!} siteId={course.params.siteId!} />;

  return (
    <>
      <a href="#contenu" className="skip">Aller au contenu</a>
      <header className="header">
        <Link to="/" className="brand">Learning Labs</Link>
        <nav className="nav" aria-label="Navigation principale">
          <NavLink to="/" end>Projets</NavLink>
          <NavLink to="/reglages">Réglages</NavLink>
        </nav>
        <ConnectorPill />
      </header>
      <main id="contenu">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/projets/nouveau" element={<NewProject />} />
          <Route path="/projets/:id/*" element={<ProjectLayout />} />
          <Route path="/reglages" element={<Settings />} />
          <Route path="*" element={<p>Page introuvable. <Link to="/">Retour aux projets</Link></p>} />
        </Routes>
      </main>
    </>
  );
}
