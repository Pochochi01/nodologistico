import { useEffect, useId, useState } from 'react';
import { useApi } from '../hooks/useApi';

/**
 * Selector de ubicación con autocompletado por código (A-01-03-02), apto para escritura rápida
 * o lector de códigos. Solo ofrece ubicaciones habilitadas. Devuelve el id por onChange(id, codigo).
 * Controlado: si `value` cambia desde afuera (p. ej. slot dedicado sugerido), el texto se actualiza.
 * `locations`: lista ya cargada por el padre (evita una petición por instancia); si no se pasa, la pide.
 * Reutilizado en Recepción y Reubicación.
 */
export default function LocationPicker({ value, onChange, required, exclude, label = 'Ubicación', locations }) {
  const listId = useId();
  const own = useApi('/locations', { skip: Boolean(locations) });
  const options = (locations || own.data || []).filter((l) => l.estado_operativo === 'HABILITADA' && l.id !== exclude);
  const current = options.find((l) => l.id === Number(value));
  const [text, setText] = useState(current?.codigo || '');

  // Sincroniza el texto cuando el valor se fija desde afuera (o llegan las opciones después del valor)
  useEffect(() => {
    if (current && current.codigo !== text.trim().toUpperCase()) setText(current.codigo);
    if (!value && !current && text && options.some((l) => l.codigo === text.trim().toUpperCase())) setText('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.codigo, value]);

  const handle = (raw) => {
    setText(raw);
    const code = raw.trim().toUpperCase();
    const hit = options.find((l) => l.codigo === code);
    onChange(hit ? hit.id : '', code);
  };

  return (
    <>
      <input
        className={`input num ${value ? '' : 'text-slate-300'}`}
        list={listId}
        required={required}
        placeholder="A-01-01-01"
        value={text}
        onChange={(e) => handle(e.target.value)}
        aria-label={label}
        autoComplete="off"
        pattern="[A-Za-z]{1,4}-\d{2}-\d{2}-\d{2}"
        title="Formato pasillo-módulo-nivel-posición, p. ej. A-01-03-02"
      />
      <datalist id={listId}>
        {options.map((l) => (
          <option key={l.id} value={l.codigo}>
            {l.estado === 'OCUPADA' ? `ocupada · ${l.ocupado}${l.capacidad ? `/${l.capacidad}` : ''}` : 'libre'}
          </option>
        ))}
      </datalist>
    </>
  );
}
