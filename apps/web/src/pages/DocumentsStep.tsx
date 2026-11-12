import { useRef, useState, type DragEvent } from 'react';
import { api } from '../api';
import { useAsync } from '../hooks';
import { ANALYSIS_LABELS, formatBytes } from '../labels';
import { Empty, ErrorBox, Loading } from '../ui';

type Upload = { key: string; name: string; state: 'envoi' | 'erreur'; message?: string };

export function DocumentsStep({ projectId }: { projectId: string }) {
  const { data: docs, error, loading, reload } = useAsync(() => api.documents(projectId), [projectId]);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [delError, setDelError] = useState<string | null>(null);

  async function send(files: FileList | File[]) {
    for (const file of Array.from(files)) {
      const key = `${file.name}-${Date.now()}-${Math.random()}`;
      setUploads((u) => [...u, { key, name: file.name, state: 'envoi' }]);
      try {
        await api.uploadDocument(projectId, file);
        setUploads((u) => u.filter((x) => x.key !== key));
        reload();
      } catch (e) {
        setUploads((u) => u.map((x) => (x.key === key ? { ...x, state: 'erreur', message: (e as Error).message } : x)));
      }
    }
  }
  const onDrop = (e: DragEvent) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) void send(e.dataTransfer.files); };

  async function remove(id: string, name: string) {
    if (!confirm(`Retirer « ${name} » du projet ?`)) return;
    setDelError(null);
    try { await api.deleteDocument(projectId, id); reload(); } catch (e) { setDelError((e as Error).message); }
  }

  return (
    <section>
      <div className={`dropzone ${over ? 'over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
        <p style={{ margin: '0 0 12px' }}><strong>Glisse tes fichiers ici</strong></p>
        <p className="muted small" style={{ margin: '0 0 16px' }}>PDF, Markdown (.md) ou texte (.txt) · 25 Mio maximum par fichier</p>
        <button className="btn" onClick={() => input.current?.click()}>Choisir des fichiers</button>
        <input ref={input} type="file" multiple accept=".pdf,.md,.markdown,.txt,.text" className="sr-only" aria-label="Choisir des fichiers à déposer" onChange={(e) => { if (e.target.files) void send(e.target.files); e.target.value = ''; }} />
      </div>

      {delError && <ErrorBox message={delError} />}
      {loading && !docs && <Loading />}
      {error && <ErrorBox message={error} />}
      <ul className="list" aria-label="Documents du projet">
        {uploads.map((u) => (
          <li key={u.key}>
            <span className="name">{u.name}</span>
            {u.state === 'envoi' ? <span className="badge">Envoi en cours…</span> : (
              <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span className="badge err" role="alert">{u.message}</span>
                <button className="btn secondary sm" onClick={() => setUploads((x) => x.filter((y) => y.key !== u.key))}>Fermer</button>
              </span>
            )}
          </li>
        ))}
        {docs?.map((d) => (
          <li key={d.id}>
            <span><span className="name">{d.originalName}</span><br /><span className="muted small">{d.type} · {formatBytes(d.sizeBytes)} · {ANALYSIS_LABELS[d.analysisState]}</span></span>
            <button className="btn danger sm" onClick={() => remove(d.id, d.originalName)} aria-label={`Retirer ${d.originalName}`}>Retirer</button>
          </li>
        ))}
      </ul>
      {docs && docs.length === 0 && uploads.length === 0 && <Empty title="Aucun document">Dépose au moins un fichier pour que le labo ait de la matière.</Empty>}
    </section>
  );
}
