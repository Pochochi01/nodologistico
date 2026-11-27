import { useCallback, useEffect, useRef, useState } from 'react';
import { api, eventsStreamUrl } from '../services/api';

/** GET con estado de carga/error y recarga manual. */
export function useApi(url, { params, skip = false } = {}) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(!skip);
  const key = JSON.stringify(params || {});

  const ctrl = useRef(null);

  const reload = useCallback(async () => {
    if (skip || !url) return;
    // Cancels the previous request still in flight (e.g. successive searches): its response never overwrites the latest one
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setLoading(true);
    try {
      const res = await api.get(url, { params, signal: c.signal });
      if (c.signal.aborted) return;
      setData(res.data);
      setError(null);
    } catch (e) {
      if (e.canceled || c.signal.aborted) return;
      setError(e);
    } finally {
      if (ctrl.current === c) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, key, skip]);

  useEffect(() => { reload(); }, [reload]);
  useEffect(() => () => ctrl.current?.abort(), []);
  return { data, error, loading, reload, setData };
}

/**
 * Suscripción SSE a eventos del complejo activo (pedidos y transferencias).
 * `entity` filtra por tipo ('order' | 'transfer'); sin filtro recibe todo lo que el rol puede ver.
 */
export function useLiveEvents(onEvent, entity) {
  const ref = useRef(onEvent);
  ref.current = onEvent;
  const [live, setLive] = useState(false);
  useEffect(() => {
    const es = new EventSource(eventsStreamUrl());
    es.onopen = () => setLive(true);
    es.onerror = () => setLive(false);
    es.onmessage = (e) => {
      try {
        const payload = JSON.parse(e.data);
        if (!entity || payload.entity === entity) ref.current(payload);
      } catch { /* ignore */ }
    };
    return () => es.close();
  }, [entity]);
  return live;
}

/** Compatibilidad: eventos de pedidos de clientes. */
export const useOrderEvents = (onEvent) => useLiveEvents(onEvent, 'order');
