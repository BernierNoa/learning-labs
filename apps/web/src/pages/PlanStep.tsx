import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ACTIVITY_TYPES, type PlanModule } from '@learning-labs/contracts';
import { api } from '../api';
import { useAsync } from '../hooks';
import { ACTIVITY_LABELS } from '../labels';
import { Empty, ErrorBox, Field, Loading } from '../ui';
import { PendingQuestions } from './LearnStep';

const uid = () => Math.random().toString(36).slice(2, 10);
const newModule = (): PlanModule => ({ id: `m-${uid()}`, title: '', objective: '', prerequisites: [], sources: [], activities: [] });

export function PlanStep({ projectId, onChange, awaitingAnswer, approve, approved = false }: {
  projectId: string;
  onChange: () => void;
  awaitingAnswer: boolean;
  approve?: (version: number) => Promise<unknown>;
  approved?: boolean;
}) {
  const navigate = useNavigate();
  const plan = useAsync(() => api.plan(projectId), [projectId]);
  const docs = useAsync(() => api.documents(projectId), [projectId]);
  const [modules, setModules] = useState<PlanModule[]>([]);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [version, setVersion] = useState(0);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [savedModules, setSavedModules] = useState<PlanModule[]>([]);

  useEffect(() => {
    if (plan.data !== undefined) {
      const items = plan.data?.content.modules ?? [];
      setModules(items);
      setSavedModules(items);
      setVersion(plan.data?.version ?? 0);
    }
  }, [plan.data]);

  if (plan.loading && plan.data === undefined) return <Loading />;
  if (plan.error) return <ErrorBox message={plan.error} />;

  const upd = (i: number, patch: Partial<PlanModule>) => setModules((m) => m.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  async function save() {
    setBusy(true); setMsg(null);
    try {
      const saved = await api.savePlan(projectId, { modules }, version);
      setSavedModules(modules);
      setVersion(saved.version); setMsg({ kind: 'ok', text: `Plan enregistré (version ${saved.version}).` }); onChange();
    } catch (e) { setMsg({ kind: 'error', text: (e as Error).message }); } finally { setBusy(false); }
  }

  async function approvePlan() {
    if (!approve) return;
    setBusy(true);
    setMsg(null);
    try {
      const saved = modules === savedModules ? null : await api.savePlan(projectId, { modules }, version);
      if (saved) {
        setSavedModules(modules);
        setVersion(saved.version);
      }
      await approve(saved?.version ?? version);
      onChange();
    } catch (error) {
      setMsg({ kind: 'error', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function launchAgent() {
    setLaunching(true);
    setMsg(null);
    try {
      // L’agent lit la dernière version enregistrée du plan.
      if (modules !== savedModules) {
        const saved = await api.savePlan(projectId, { modules }, version);
        setSavedModules(modules);
        setVersion(saved.version);
        onChange();
      }
      const run = await api.createRun(projectId, 'plan');
      onChange();
      navigate(`../site?run=${encodeURIComponent(run.id)}#activite`);
    } catch (error) {
      setMsg({ kind: 'error', text: (error as Error).message });
    } finally {
      setLaunching(false);
    }
  }

  return (
    <div className={awaitingAnswer ? "profile-workspace" : undefined}>
    <section>
      <div className="section-heading">
        <h2>Plan pédagogique</h2>
        <span className="muted small">{version > 0 ? `Version ${version}` : 'Brouillon'}</span>
      </div>
      {msg && <div className={`alert ${msg.kind === 'error' ? 'error' : msg.kind === 'ok' ? 'ok' : ''}`} role={msg.kind === 'error' ? 'alert' : 'status'}>{msg.text}</div>}
      {modules.length === 0 && <div style={{ marginTop: 16 }}><Empty title="Aucun module">Ajoute des modules pour écrire ton plan manuellement.</Empty></div>}
      <div className="stack" style={{ marginTop: 16 }}>
        {modules.map((m, i) => (
          <article className="module-outline" key={m.id}>
            <h3>
              <button type="button" className="module-toggle" aria-expanded={expanded.includes(m.id)} aria-controls={`module-${m.id}`}
                onClick={() => setExpanded((ids) => ids.includes(m.id) ? ids.filter((id) => id !== m.id) : [...ids, m.id])}>
                <span className="module-index">{i + 1}</span>
                <span className="module-title">
                  <strong>{m.title || 'Module sans titre'}</strong>
                  <span className="muted small">{m.activities.length} activité(s) · {m.sources.length} source(s)</span>
                </span>
                <span className="module-chevron" aria-hidden="true">⌄</span>
              </button>
            </h3>
            <div className="module-fields" id={`module-${m.id}`} hidden={!expanded.includes(m.id)}>
            <div className="module-head">
              <button className="btn danger sm" onClick={() => setModules((x) => x.filter((_, j) => j !== i).map((y) => ({ ...y, prerequisites: y.prerequisites.filter((p) => p !== m.id) })))}>Supprimer</button>
            </div>
            <Field id={`t-${m.id}`} label="Titre"><input id={`t-${m.id}`} type="text" value={m.title} onChange={(e) => upd(i, { title: e.target.value })} /></Field>
            <Field id={`o-${m.id}`} label="Objectif"><textarea id={`o-${m.id}`} value={m.objective} onChange={(e) => upd(i, { objective: e.target.value })} /></Field>
            {modules.length > 1 && (
              <fieldset><legend>Prérequis</legend><div className="checks">
                {modules.filter((x) => x.id !== m.id).map((x) => (
                  <label key={x.id}><input type="checkbox" checked={m.prerequisites.includes(x.id)} onChange={() => upd(i, { prerequisites: m.prerequisites.includes(x.id) ? m.prerequisites.filter((p) => p !== x.id) : [...m.prerequisites, x.id] })} />{x.title || `Module ${modules.indexOf(x) + 1}`}</label>))}
              </div></fieldset>
            )}
            <fieldset><legend>Sources</legend>
              {docs.data?.length ? <div className="checks">{docs.data.map((d) => {
                const on = m.sources.some((s) => s.documentId === d.id);
                return <label key={d.id}><input type="checkbox" checked={on} onChange={() => upd(i, { sources: on ? m.sources.filter((s) => s.documentId !== d.id) : [...m.sources, { documentId: d.id, locator: '' }] })} />{d.originalName}</label>;
              })}</div> : <p className="muted small" style={{ margin: 0 }}>Dépose d’abord des documents pour les référencer.</p>}
            </fieldset>
            <fieldset><legend>Activités</legend>
              <div className="stack">
                {m.activities.map((a, k) => (
                  <div className="activity" key={a.id}>
                    <select aria-label="Type d’activité" value={a.type} onChange={(e) => upd(i, { activities: m.activities.map((x, j) => (j === k ? { ...x, type: e.target.value as typeof a.type } : x)) })}>
                      {ACTIVITY_TYPES.map((t) => <option key={t} value={t}>{ACTIVITY_LABELS[t]}</option>)}
                    </select>
                    <input type="text" aria-label="Titre de l’activité" value={a.title} onChange={(e) => upd(i, { activities: m.activities.map((x, j) => (j === k ? { ...x, title: e.target.value } : x)) })} />
                    <button className="btn danger sm" onClick={() => upd(i, { activities: m.activities.filter((_, j) => j !== k) })}>Retirer</button>
                  </div>))}
                <div><button className="btn secondary sm" onClick={() => upd(i, { activities: [...m.activities, { id: `a-${uid()}`, type: 'lecture', title: '', description: '' }] })}>Ajouter une activité</button></div>
              </div>
            </fieldset>
            </div>
          </article>))}
      </div>
      <div className="plan-actions">
        <button className="btn secondary" onClick={() => {
          const module = newModule();
          setModules((items) => [...items, module]);
          setExpanded((ids) => [...ids, module.id]);
        }}>Ajouter un module</button>
        <button className="btn secondary" disabled={busy || launching || modules.length === 0} onClick={save}>{busy ? 'Enregistrement…' : 'Enregistrer le plan'}</button>
        {approve ? <button className="btn" onClick={approvePlan}
          disabled={busy || !modules.length || (approved && modules === savedModules)}>
          {approved && modules === savedModules ? 'Plan validé' : 'Valider le plan'}
        </button> : <button className="btn" disabled={busy || launching || awaitingAnswer} onClick={launchAgent}>
          {launching ? 'Lancement…' : 'Lancer l’IA sur le plan'}
        </button>}
      </div>
      {!approve && <p className="muted small">L’IA lit tes documents et ton plan, puis peut proposer une nouvelle version.</p>}
    </section>
    {awaitingAnswer && <PendingQuestions projectId={projectId} onChange={onChange} />}
    </div>
  );
}
