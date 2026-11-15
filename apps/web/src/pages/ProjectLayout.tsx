import { useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAsync } from '../hooks';
import { PROJECT_STATE_LABELS, projectNextStep } from '../labels';
import { ErrorBox, Loading } from '../ui';
import { DocumentsStep } from './DocumentsStep';
import { LearnStep } from './LearnStep';
import { PlanStep } from './PlanStep';
import { CreationStep } from './CreationStep';
import { SiteStep } from './SiteStep';

export function ProjectLayout() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const profileOpen = useLocation().pathname.replace(/\/$/, '').endsWith('/apprentissage');
  const { data: project, error, loading, reload } = useAsync(() => api.project(id), [id]);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  if (loading && !project) return <Loading />;
  if (error || !project) return <ErrorBox message={error ?? 'Projet introuvable'} />;

  async function rename() {
    try { await api.updateProject(id, { name }); setEditing(false); reload(); } catch (e) { setMsg((e as Error).message); }
  }
  async function archive() {
    if (!confirm('Archiver ce projet ? Tu pourras le retrouver ensuite.')) return;
    try { await api.archiveProject(id); nav('/'); } catch (e) { setMsg((e as Error).message); }
  }

  return (
    <>
      <Link className="back-link" to="/">← Projets</Link>
      <div className="project-heading" style={{ display: 'flex', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div>
          {editing ? (
            <form onSubmit={(e) => { e.preventDefault(); rename(); }} style={{ display: 'flex', gap: 8 }}>
              <label className="sr-only" htmlFor="rename">Nom du projet</label>
              <input id="rename" type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus />
              <button className="btn sm">Enregistrer</button>
              <button type="button" className="btn secondary sm" onClick={() => setEditing(false)}>Annuler</button>
            </form>
          ) : (
            <h1 style={{ fontSize: 'clamp(1.8rem, 4vw, 2.8rem)', letterSpacing: '-0.03em', margin: 0 }}>{project.name}</h1>
          )}
          <p className="muted" style={{ margin: '6px 0 0' }}>
            <span className={`badge ${project.state === 'erreur' ? 'err' : 'accent'}`}>{PROJECT_STATE_LABELS[project.state]}</span>
            {project.description && <span> · {project.description}</span>}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn secondary sm" onClick={() => { setName(project.name); setEditing(true); }}>Renommer</button>
          <button className="btn secondary sm" onClick={archive}>Archiver</button>
        </div>
      </div>
      {msg && <ErrorBox message={msg} />}

      <div className="creation-entry">
        {profileOpen
          ? <button className="btn" type="submit" form="learning-profile-form">Créer mon parcours avec l’IA</button>
          : <Link className="btn" to="creation">Créer mon parcours avec l’IA</Link>}
      </div>

      <div className="project-workspace">
      <nav aria-label="Étapes du projet">
        <ol className="steps">
          <li><NavLink to="documents">Documents <span>{project.documentCount}</span></NavLink></li>
          <li><NavLink to="apprentissage">Profil d’apprentissage</NavLink></li>
          <li><NavLink to="plan">Plan pédagogique</NavLink></li>
          <li><NavLink to="site">Aperçu du site</NavLink></li>
        </ol>
      </nav>

      <div className="workspace-content">
      <Routes>
        <Route index element={<Navigate to={projectNextStep(project).path} replace />} />
        <Route path="creation" element={<CreationStep key={id} projectId={id} onChange={reload} />} />
        <Route path="documents" element={<DocumentsStep projectId={id} />} />
        <Route path="apprentissage" element={<LearnStep projectId={id} onChange={reload} />} />
        <Route path="plan" element={<PlanStep projectId={id} onChange={reload} awaitingAnswer={project.state === 'questions_en_attente'} />} />
        <Route path="site" element={<SiteStep projectId={id} state={project.state} onChange={reload} />} />
      </Routes>
      </div>
      </div>
    </>
  );
}
