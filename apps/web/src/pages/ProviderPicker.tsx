import { useState } from 'react';
import type { ProviderId } from '@learning-labs/contracts';
import { api, preferredProvider } from '../api';
import { useAsync } from '../hooks';
import { Field } from '../ui';

/** Choix de l'agent qui réalise les tâches IA ; affiché seulement quand plusieurs connecteurs sont disponibles. */
export function ProviderPicker({ disabled }: { disabled?: boolean }) {
  const { data } = useAsync(api.connectors, []);
  const [value, setValue] = useState<ProviderId | ''>(preferredProvider.get() ?? '');
  const available = data?.filter((c) => c.available) ?? [];
  if (available.length < 2) return null;
  const stale = value !== '' && !available.some((c) => c.id === value);
  return <Field id="provider" label="Agent IA" hint={stale ? 'Cet agent n’est plus disponible : choisis-en un autre.' : 'Utilisé pour les prochaines tâches (analyse, plan, site).'}>
    <select id="provider" value={value} disabled={disabled} onChange={(event) => {
      const next = event.target.value as ProviderId | '';
      setValue(next);
      preferredProvider.set(next || undefined);
    }}>
      <option value="">Par défaut du serveur</option>
      {data?.map((c) => <option key={c.id} value={c.id} disabled={!c.available}>{c.label}{c.available ? '' : ' — indisponible'}</option>)}
    </select>
  </Field>;
}
