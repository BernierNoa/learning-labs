import { useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAsync } from '../hooks';
import { PROJECT_STATE_LABELS, projectNextStep, projectProgress, stateTone } from '../labels';
import { ErrorBox, Loading } from '../ui';
import { DocumentsStep } from './DocumentsStep';
import { LearnStep } from './LearnStep';
import { PlanStep } from './PlanStep';
import { CreationStep } from './CreationStep';
import { SiteStep } from './SiteStep';
import { ProviderPicker } from './ProviderPicker';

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

  const progress = projectProgress(project);
  const ready = project.state === 'apercu_pret' || project.state === 'publie';
  return (
    <>
      <Link className="back-link" to="/">← Projets</Link>
      <header className="project-head">
        <div>
          {editing ? (
            <form onSubmit={(e) => { e.preventDefault(); rename(); }} className="rename-form">
              <label className="sr-only" htmlFor="rename">Nom du projet</label>
              <input id="rename" type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus />
              <button className="btn sm">Enregistrer</button>
              <button type="button" className="btn secondary sm" onClick={() => setEditing(false)}>Annuler</button>
            </form>
          ) : (
            <h1>{project.name}</h1>
          )}
          <p className="project-head__meta">
            <span className={`status status--${stateTone(project.state)}`}>{PROJECT_STATE_LABELS[project.state]}</span>
            {project.description && <span className="muted">{project.description}</span>}
          </p>
        </div>
        <div className="project-head__actions">
          <button className="btn secondary sm" onClick={() => { setName(project.name); setEditing(true); }}>Renommer</button>
          <button className="btn secondary sm" onClick={archive}>Archiver</button>
        </div>
      </header>
      {msg && <ErrorBox message={msg} />}
      <ProviderPicker />

      <section className={`next-card ${ready ? 'next-card--ready' : ''}`} aria-label="Prochaine étape">
        <div>
          <p className="eyebrow">{ready ? 'Parcours prêt' : 'Prochaine étape'}</p>
          <p className="next-card__title">{ready ? 'Ton site d’apprentissage est prêt à être utilisé.' : 'Crée ton parcours avec l’IA : profil, plan, puis site.'}</p>
          {!ready && <p className="muted small">{progress.caption}</p>}
        </div>
        <div className="next-card__actions">
          {ready
            ? <>
              <Link className="btn" to="site">Ouvrir le site</Link>
              <Link className="btn secondary" to="creation">Retoucher</Link>
            </>
            : profileOpen
              ? <button className="btn" type="submit" form="learning-profile-form">Créer mon parcours avec l’IA</button>
              : <Link className="btn" to="creation">Créer mon parcours avec l’IA</Link>}
        </div>
      </section>

      <div className="project-workspace">
      <nav aria-label="Étapes du projet">
        <ol className="steps">
          {progress.steps.map((step, index) => (
            <li key={step.key}>
              <NavLink to={step.path} data-status={step.status}>
                <span className="step-dot" aria-hidden="true">{step.status === 'done' ? '✓' : index + 1}</span>
                <span className="step-label">{step.key === 'profil' ? 'Profil d’apprentissage' : step.key === 'plan' ? 'Plan pédagogique' : step.key === 'site' ? 'Aperçu du site' : 'Documents'}</span>
                {step.key === 'documents' && <span className="step-count">{project.documentCount}</span>}
              </NavLink>
            </li>
          ))}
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
