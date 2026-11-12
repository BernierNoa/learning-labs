import { useEffect, useState } from 'react';
import { ACTIVITY_TYPES, type PlanModule } from '@learning-labs/contracts';
import { api } from '../api';
import { useAsync } from '../hooks';
import { ACTIVITY_LABELS } from '../labels';
import { Empty, ErrorBox, Field, Loading, NOT_CONFIGURED } from '../ui';

const uid = () => Math.random().toString(36).slice(2, 10);
const newModule = (): PlanModule => ({ id: `m-${uid()}`, title: '', objective: '', prerequisites: [], sources: [], activities: [] });

export function PlanStep({ projectId, onChange }: { projectId: string; onChange: () => void }) {
  const plan = useAsync(() => api.plan(projectId), [projectId]);
  const docs = useAsync(() => api.documents(projectId), [projectId]);
  const [modules, setModules] = useState<PlanModule[]>([]);
  const [version, setVersion] = useState(0);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (plan.data !== undefined) { setModules(plan.data?.content.modules ?? []); setVersion(plan.data?.version ?? 0); }
  }, [plan.data]);

  if (plan.loading && plan.data === undefined) return <Loading />;
  if (plan.error) return <ErrorBox message={plan.error} />;

  const upd = (i: number, patch: Partial<PlanModule>) => setModules((m) => m.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  async function save() {
    setBusy(true); setMsg(null);
    try {
      const saved = await api.savePlan(projectId, { modules }, version);
      setVersion(saved.version); setMsg({ kind: 'ok', text: `Plan enregistré (version ${saved.version}).` }); onChange();
    } catch (e) { setMsg({ kind: 'error', text: (e as Error).message }); } finally { setBusy(false); }
  }

  return (
    <section>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <h2 style={{ margin: 0 }}>Le plan {version > 0 && <span className="badge">version {version}</span>}</h2>
        <button className="btn secondary" onClick={() => setMsg({ kind: 'info', text: `${NOT_CONFIGURED} : la proposition automatique de plan est indisponible. Tu peux écrire le plan à la main.` })}>Proposer un plan automatiquement</button>
      </div>
      {msg && <div className={`alert ${msg.kind === 'error' ? 'error' : msg.kind === 'ok' ? 'ok' : ''}`} role={msg.kind === 'error' ? 'alert' : 'status'}>{msg.text}</div>}
      {modules.length === 0 && <div style={{ marginTop: 16 }}><Empty title="Aucun module">Ajoute des modules pour écrire ton plan manuellement.</Empty></div>}
      <div className="stack" style={{ marginTop: 16 }}>
        {modules.map((m, i) => (
          <div className="module" key={m.id}>
            <div className="module-head">
              <h3 style={{ margin: 0 }}>Module {i + 1}</h3>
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
          </div>))}
      </div>
      <div style={{ display: 'flex', gap: 12, marginTop: 20 }}>
        <button className="btn secondary" onClick={() => setModules((m) => [...m, newModule()])}>Ajouter un module</button>
        <button className="btn" disabled={busy || modules.length === 0} onClick={save}>{busy ? 'Enregistrement…' : 'Enregistrer le plan'}</button>
      </div>
    </section>
  );
}
