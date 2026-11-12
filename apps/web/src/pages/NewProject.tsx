import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { ErrorBox, Field } from '../ui';

export function NewProject() {
  const nav = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try { nav(`/projets/${(await api.createProject(name, description)).id}`); }
    catch (err) { setError((err as Error).message); setBusy(false); }
  }

  return (
    <section style={{ maxWidth: 620 }}>
      <h1 style={{ fontSize: '2.4rem', letterSpacing: '-0.03em', margin: '0 0 24px' }}>Nouveau projet</h1>
      <form className="stack" onSubmit={submit}>
        <Field id="name" label="Nom du projet"><input id="name" type="text" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
        <Field id="desc" label="Description" hint="Optionnel : de quoi parle le cours ?"><textarea id="desc" maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        {error && <ErrorBox message={error} />}
        <div><button className="btn" disabled={busy || !name.trim()}>{busy ? 'Création…' : 'Créer le projet'}</button></div>
      </form>
    </section>
  );
}
