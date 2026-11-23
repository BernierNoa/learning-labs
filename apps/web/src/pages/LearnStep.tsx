import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { DEFAULT_PROFILE, EXPLANATION_STYLES, type ProfileDto, type ProfileInput, type QuestionDto } from '@learning-labs/contracts';
import { api } from '../api';
import { useAsync, useDebouncedSave } from '../hooks';
import { ASSESSMENT_LABELS, DENSITY_LABELS, PROGRESSION_LABELS, STYLE_LABELS, TONE_LABELS } from '../labels';
import { Empty, ErrorBox, Field, Loading, NOT_CONFIGURED } from '../ui';

export function LearnStep({ projectId, onChange }: { projectId: string; onChange: () => void }) {
  const { data, error, loading } = useAsync(() => api.profile(projectId), [projectId]);
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox message={error ?? 'Erreur'} />;
  return (
    <div className="profile-workspace">
      <ProfileForm projectId={projectId} initial={editable(data.profile)} />
      <Exchanges projectId={projectId} hypotheses={data.hypotheses} onChange={onChange} />
    </div>
  );
}

/** Retire les champs en lecture seule (le schéma d'écriture est strict). */
function editable(dto: ProfileDto): ProfileInput {
  const { projectId: _p, updatedAt: _u, ...rest } = dto;
  return rest;
}

const SAVE_LABEL = { idle: '', saving: 'Enregistrement…', saved: 'Brouillon enregistré', error: 'Échec de l’enregistrement' } as const;

function ProfileForm({ projectId, initial }: { projectId: string; initial: ProfileInput }) {
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);
  const [p, setP] = useState<ProfileInput>({ ...DEFAULT_PROFILE, ...initial });
  const [formError, setFormError] = useState<string | null>(null);
  const [interests, setInterests] = useState(p.analogyInterests.join(', '));
  const set = <K extends keyof ProfileInput>(k: K, v: ProfileInput[K]) => setP((x) => ({ ...x, [k]: v }));
  const status = useDebouncedSave(p, !leaving, (v) => api.saveProfile(projectId, v).then(() => setFormError(null)).catch((e: Error) => { setFormError(e.message); throw e; }));
  const toggle = (s: (typeof EXPLANATION_STYLES)[number]) => set('explanationStyles', p.explanationStyles.includes(s) ? p.explanationStyles.filter((x) => x !== s) : [...p.explanationStyles, s]);

  async function openCreation() {
    if (leaving) return;
    setLeaving(true);
    try {
      await api.saveProfile(projectId, p);
      navigate('../creation');
    } catch (error) {
      setFormError((error as Error).message);
      setLeaving(false);
    }
  }

  return (
    <section>
      <div className="section-heading">
        <h2>Profil d’apprentissage</h2>
        <span className="save-state" role="status">{SAVE_LABEL[status]}</span>
      </div>
      <form id="learning-profile-form" className="stack profile-form" onSubmit={(e) => { e.preventDefault(); void openCreation(); }}>
        <Field id="objective" label="Objectif"><textarea id="objective" value={p.objective} onChange={(e) => set('objective', e.target.value)} /></Field>
        <div className="row">
          <Field id="level" label="Niveau actuel"><input id="level" type="text" value={p.declaredLevel} onChange={(e) => set('declaredLevel', e.target.value)} /></Field>
          <Field id="deadline" label="Échéance"><input id="deadline" type="date" value={p.deadline ?? ''} onChange={(e) => set('deadline', e.target.value || null)} /></Field>
          <Field id="time" label="Temps disponible (min / semaine)"><input id="time" type="number" min={0} max={10080} value={p.weeklyMinutes ?? ''} onChange={(e) => set('weeklyMinutes', e.target.value === '' ? null : Number(e.target.value))} /></Field>
        </div>
        <Field id="diff" label="Difficultés"><textarea id="diff" value={p.difficulties} onChange={(e) => set('difficulties', e.target.value)} /></Field>
        <Field id="interests" label="Intérêts pour les analogies" hint="Sépare par des virgules (ex. football, cuisine, jeux vidéo)">
          <input id="interests" type="text" aria-describedby="interests-hint" value={interests} onChange={(e) => { setInterests(e.target.value); set('analogyInterests', e.target.value.split(',').map((s) => s.trim()).filter(Boolean)); }} />
        </Field>
        <fieldset><legend>Préférences d’explication</legend>
          <p className="muted small">Enregistrées pour toi : tes prochains projets les reprennent automatiquement.</p>
          <div className="checks">{EXPLANATION_STYLES.map((s) => (
            <label key={s}><input type="checkbox" checked={p.explanationStyles.includes(s)} onChange={() => toggle(s)} />{STYLE_LABELS[s]}</label>))}</div>
        </fieldset>
        <div className="row">
          <Field id="tone" label="Ton"><select id="tone" value={p.tone} onChange={(e) => set('tone', e.target.value as ProfileInput['tone'])}>{Object.entries(TONE_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field id="density" label="Densité"><select id="density" value={p.density} onChange={(e) => set('density', e.target.value as ProfileInput['density'])}>{Object.entries(DENSITY_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        </div>
        <Field id="visual" label="Préférences visuelles" hint="Ambiance, couleurs, sobre ou coloré…"><textarea id="visual" value={p.visualPreferences} onChange={(e) => set('visualPreferences', e.target.value)} /></Field>
        <div className="row">
          <Field id="assess" label="Évaluations"><select id="assess" value={p.assessmentMode} onChange={(e) => set('assessmentMode', e.target.value as ProfileInput['assessmentMode'])}>{Object.entries(ASSESSMENT_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field id="prog" label="Passage entre modules"><select id="prog" value={p.progressionMode} onChange={(e) => set('progressionMode', e.target.value as ProfileInput['progressionMode'])}>{Object.entries(PROGRESSION_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        </div>
        {formError && <ErrorBox message={formError} />}
      </form>
    </section>
  );
}

function Exchanges({ projectId, hypotheses, onChange }: { projectId: string; hypotheses: { id: string; field: string; value: string; status: string }[]; onChange: () => void }) {
  const { data: questions, error, loading, reload } = useAsync(() => api.questions(projectId), [projectId]);
  const connectors = useAsync(api.connectors, []);
  const anyReady = connectors.data?.some((c) => c.available);
  return (
    <aside className="project-exchanges" aria-labelledby="exchanges-heading">
      <h2 id="exchanges-heading">Échanges</h2>
      {!anyReady && connectors.data && (
        <div className="alert" role="status"><strong>{NOT_CONFIGURED}.</strong> Aucun agent n’est branché : aucune conversation n’est simulée. Les questions de l’IA apparaîtront ici dès qu’un connecteur sera actif.</div>
      )}
      {loading && !questions && <Loading />}
      {error && <ErrorBox message={error} />}
      {questions && questions.length === 0 && <Empty title="Aucune question pour l’instant">Les questions posées par l’IA sont enregistrées ici avec tes réponses.</Empty>}
      <div className="stack">{[...(questions ?? [])].sort((a, b) => Number(a.status === 'repondue') - Number(b.status === 'repondue')).map((q) => <QuestionCard key={q.id} q={q} projectId={projectId} onSaved={() => { reload(); onChange(); }} />)}</div>
      <h3 style={{ marginTop: 32 }}>Hypothèses de l’IA</h3>
      <p className="muted small">Séparées de tes préférences : elles restent des suppositions tant que tu ne les confirmes pas.</p>
      {hypotheses.length === 0 ? <p className="muted small">Aucune hypothèse pour l’instant.</p> : (
        <ul className="list">{hypotheses.map((h) => <li key={h.id}><span><strong>{h.field}</strong> : {h.value}</span><span className="badge">{h.status}</span></li>)}</ul>
      )}
    </aside>
  );
}

export function PendingQuestions({ projectId, onChange, runId }: { projectId: string; onChange: () => void; runId?: string }) {
  const { data, error, loading, reload } = useAsync(() => api.questions(projectId), [projectId]);
  const pending = data?.filter((question) => question.status !== 'repondue' && (!runId || question.runId === runId));
  return (
    <aside className="project-exchanges" aria-labelledby="pending-heading">
      <h2 id="pending-heading">À traiter</h2>
      {loading && !data && <Loading />}
      {error && <ErrorBox message={error} />}
      {pending?.length === 0 && <p className="muted">Aucune question en attente.</p>}
      <div className="stack">
        {pending?.map((question) => (
          <QuestionCard key={question.id} q={question} projectId={projectId} onSaved={() => { reload(); onChange(); }} />
        ))}
      </div>
    </aside>
  );
}

function QuestionCard({ q, projectId, onSaved }: { q: QuestionDto; projectId: string; onSaved: () => void }) {
  const initial = useMemo(() => q.answer ?? (q.kind === 'choix_multiple' ? [] : ''), [q.answer, q.kind]);
  const [value, setValue] = useState<string | string[]>(initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setValue(initial), [initial]);
  const empty = Array.isArray(value) ? value.length === 0 : !value.trim();

  async function save() {
    setBusy(true); setErr(null);
    try { await api.answer(projectId, q.id, value); onSaved(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const name = `q-${q.id}`;
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <fieldset style={{ border: 0, padding: 0 }}>
        <legend style={{ padding: 0, fontSize: '1.05rem' }}>{q.prompt}</legend>
        <p style={{ margin: '8px 0' }}><span className={`badge ${q.status === 'repondue' ? '' : 'pending'}`}>{q.status === 'repondue' ? 'Répondu' : 'En attente de ta réponse'}</span></p>
        {q.kind === 'choix_unique' && q.options.map((o) => (
          <label key={o.id} className="checks" style={{ display: 'flex', gap: 8, margin: '6px 0' }}><input type="radio" name={name} checked={value === o.id} onChange={() => setValue(o.id)} />{o.label}</label>))}
        {q.kind === 'choix_multiple' && q.options.map((o) => {
          const arr = Array.isArray(value) ? value : [];
          return <label key={o.id} className="checks" style={{ display: 'flex', gap: 8, margin: '6px 0' }}><input type="checkbox" checked={arr.includes(o.id)} onChange={() => setValue(arr.includes(o.id) ? arr.filter((x) => x !== o.id) : [...arr, o.id])} />{o.label}</label>;
        })}
        {q.kind === 'texte_libre' && <><label className="sr-only" htmlFor={name}>Ta réponse</label><textarea id={name} value={typeof value === 'string' ? value : ''} onChange={(e) => setValue(e.target.value)} /></>}
      </fieldset>
      {err && <ErrorBox message={err} />}
      <button className="btn sm" disabled={busy || empty} style={{ marginTop: 12 }}>{busy ? 'Envoi…' : 'Enregistrer la réponse'}</button>
    </form>
  );
}
