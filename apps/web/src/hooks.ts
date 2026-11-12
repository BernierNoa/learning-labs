import { useCallback, useEffect, useRef, useState } from 'react';

export type Async<T> = { data: T | undefined; error: string | null; loading: boolean; reload: () => void; set: (v: T) => void };

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): Async<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setLoading(true);
    fn().then((d) => { if (live) { setData(d); setError(null); } })
      .catch((e: Error) => { if (live) setError(e.message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, error, loading, reload: useCallback(() => setTick((t) => t + 1), []), set: setData };
}

/** Sauvegarde différée : appelle `save` 800 ms après la dernière modification. */
export function useDebouncedSave<T>(value: T, enabled: boolean, save: (v: T) => Promise<unknown>) {
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const first = useRef(true);
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    if (!enabled) return;
    if (first.current) { first.current = false; return; }
    setStatus('saving');
    const t = setTimeout(() => saveRef.current(value).then(() => setStatus('saved')).catch(() => setStatus('error')), 800);
    return () => clearTimeout(t);
  }, [value, enabled]);
  return status;
}
