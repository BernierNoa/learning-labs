import { api } from '../api';
import { useAsync } from '../hooks';
import { formatBytes } from '../labels';
import { ErrorBox, Loading } from '../ui';
import { ProviderPicker } from './ProviderPicker';

export function Settings() {
  const { data: s, error, loading } = useAsync(api.settings, []);
  return (
    <>
      <h1 style={{ fontSize: '2.4rem', letterSpacing: '-0.03em', margin: '0 0 8px' }}>Réglages</h1>
      <p className="muted">Configuration non sensible du service. Aucune clé ni fichier d’authentification n’est exposé au navigateur.</p>
      {loading && <Loading />}
      {error && <ErrorBox message={error} />}
      {s && (
        <div className="stack">
          <div className="card"><h3>Service</h3>
            <dl className="kv">
              <dt>Environnement</dt><dd>{s.environment}</dd>
              <dt>Identité</dt><dd>{s.authMode === 'dev' ? 'Utilisateur local (développement)' : 'Reverse proxy authentifié'} · {s.user.email}</dd>
              <dt>Taille max. par fichier</dt><dd>{formatBytes(s.maxUploadBytes)}</dd>
              <dt>Documents par projet</dt><dd>{s.maxDocumentsPerProject}</dd>
              <dt>Types acceptés</dt><dd>{s.allowedDocumentTypes.join(', ')}</dd>
              <dt>Origines autorisées</dt><dd>{s.webOrigins.join(', ')}</dd>
              <dt>Battement de vie</dt><dd>{s.workerHeartbeatMs / 1000} s (tâche interrompue après {s.runStaleAfterMs / 1000} s)</dd>
              <dt>Fournisseur par défaut</dt><dd>{s.agentProvider === 'none' ? 'Aucun' : s.agentProvider}</dd>
            </dl>
          </div>
          <div className="card"><h3>Connecteurs d’agents</h3>
            <ProviderPicker />
            <ul className="list">
              {s.connectors.map((c) => (
                <li key={c.id}><strong>{c.label}</strong><span className={`badge ${c.available ? '' : 'err'}`}>{c.available ? 'Disponible' : c.reason ?? 'Indisponible'}</span></li>))}
            </ul>
          </div>
        </div>
      )}
    </>
  );
}
