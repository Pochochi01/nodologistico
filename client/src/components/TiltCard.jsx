import { useRef } from 'react';

/**
 * Tarjeta con inclinación 3D sutil siguiendo el puntero (solo dispositivos con hover fino).
 * Usa transform directo vía ref (sin re-render) para mantener 60fps.
 */
export default function TiltCard({ children, className = '', max = 8 }) {
  const ref = useRef(null);
  const canTilt = typeof window !== 'undefined'
    && window.matchMedia('(hover: hover) and (pointer: fine)').matches
    && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const onMove = (e) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    el.style.transform = `perspective(900px) rotateX(${(-y * max).toFixed(2)}deg) rotateY(${(x * max).toFixed(2)}deg) translateZ(0)`;
    el.style.setProperty('--gx', `${(x + 0.5) * 100}%`);
    el.style.setProperty('--gy', `${(y + 0.5) * 100}%`);
  };
  const onLeave = () => { if (ref.current) ref.current.style.transform = ''; };

  return (
    <div
      ref={ref}
      onPointerMove={canTilt ? onMove : undefined}
      onPointerLeave={canTilt ? onLeave : undefined}
      className={`group relative [transform-style:preserve-3d] transition-transform duration-300 ease-out will-change-transform ${className}`}
    >
      {children}
      {/* Brillo especular que sigue al cursor */}
      <div
        className="pointer-events-none absolute inset-0 rounded-[inherit] opacity-0 transition-opacity duration-300 group-hover:opacity-100"
        style={{ background: 'radial-gradient(400px circle at var(--gx,50%) var(--gy,50%), rgba(255,255,255,0.08), transparent 45%)' }}
      />
    </div>
  );
}
