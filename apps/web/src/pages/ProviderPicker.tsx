import { useState } from 'react';
import type { ProviderId } from '@learning-labs/contracts';
import { api, preferredProvider } from '../api';
import { useAsync } from '../hooks';
import { Field } from '../ui';

/** Choix de l'agent qui réalise les tâches IA (Claude Code, Antigravity…). Les agents indisponibles sont grisés avec leur raison. */
export function ProviderPicker({ disabled }: { disabled?: boolean }) {
  const { data } = useAsync(api.connectors, []);
  const [value, setValue] = useState<ProviderId | ''>(preferredProvider.get() ?? '');
  if (!data) return null;
  const chosen = data.find((c) => c.id === value);
  const unavailable = data.filter((c) => !c.available && c.reason && c.reason !== 'Connecteur non configuré');
  const hint = chosen && !chosen.available
    ? `${chosen.label} n’est pas disponible (${chosen.reason ?? 'raison inconnue'}) : choisis un autre agent.`
    : unavailable.length ? unavailable.map((c) => `${c.label} : ${c.reason}`).join(' · ') : 'Utilisé pour les prochaines tâches (analyse, plan, site).';
  return <Field id="provider" label="Agent IA" hint={hint}>
    <select id="provider" value={value} disabled={disabled} aria-describedby="provider-hint" onChange={(event) => {
      const next = event.target.value as ProviderId | '';
      setValue(next);
      preferredProvider.set(next || undefined);
    }}>
      <option value="">Par défaut du serveur</option>
      {data.map((c) => <option key={c.id} value={c.id} disabled={!c.available}>{c.label}{c.available ? '' : ' — indisponible'}</option>)}
    </select>
  </Field>;
}
