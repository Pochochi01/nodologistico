import { useEffect, useState } from 'react';
import Icon from './Icon';

/**
 * <img> with a placeholder when there is no image or it fails to load (404, file missing on disk, network).
 * Lazy and async decoding by default. `className` applies to the image and to the placeholder (same box).
 * `fallbackClassName` adds classes only to the placeholder (e.g. its own background).
 */
export default function SafeImage({ src, alt = '', className = '', fallbackClassName = '', label, loading = 'lazy', ...rest }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]); // a new URL (replaced image) gets a new chance
  if (!src || failed) {
    return (
      <span role="img" aria-label={alt || 'Sin imagen'} title={failed ? 'No se pudo cargar la imagen' : undefined}
        className={`${className} ${fallbackClassName} grid place-items-center bg-white/[0.04] text-slate-600`}>
        <span className="flex flex-col items-center gap-1 text-[11px]">
          <Icon name="box" className="h-5 w-5" />
          {label}
        </span>
      </span>
    );
  }
  return <img src={src} alt={alt} loading={loading} decoding="async" onError={() => setFailed(true)} className={className} {...rest} />;
}
