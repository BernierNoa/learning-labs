import { useState } from 'react';
import type { ProviderId } from '@learning-labs/contracts';
import { api, preferredProvider } from '../api';
import { useAsync } from '../hooks';

/** Choix de l'agent IA (Claude Code, Antigravity…) pour les prochaines tâches. Les agents indisponibles sont grisés, la raison est affichée. */
export function ProviderPicker() {
  const { data } = useAsync(api.connectors, []);
  const [value, setValue] = useState<ProviderId | ''>(preferredProvider.get() ?? '');
  if (!data) return null;
  const chosen = data.find((c) => c.id === value);
  const problems = data.filter((c) => !c.available && c.reason && c.reason !== 'Connecteur non configuré');
  const hint = chosen && !chosen.available
    ? `${chosen.label} n’est pas disponible (${chosen.reason ?? 'raison inconnue'}) : choisis un autre agent.`
    : problems.map((c) => `${c.label} : ${c.reason}`).join(' · ');
  return <div className="provider-picker">
    <label htmlFor="provider">Agent IA</label>
    <select id="provider" value={value} aria-describedby={hint ? 'provider-hint' : undefined} onChange={(event) => {
      const next = event.target.value as ProviderId | '';
      setValue(next);
      preferredProvider.set(next || undefined);
    }}>
      <option value="">Par défaut du serveur</option>
      {data.map((c) => <option key={c.id} value={c.id} disabled={!c.available}>{c.label}{c.available ? '' : ' — indisponible'}</option>)}
    </select>
    {hint && <span className="hint" id="provider-hint">{hint}</span>}
  </div>;
}
