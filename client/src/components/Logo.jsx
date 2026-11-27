export default function Logo({ className = '' }) {
  return (
    <span className={`inline-flex items-center gap-2.5 font-bold tracking-tight text-white ${className}`}>
      <svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden="true">
        <rect width="32" height="32" rx="9" fill="#131a33" />
        <path d="M8 20 16 8l8 12M11 24h10" stroke="#5eead4" strokeWidth="2.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span>Nodo<span className="text-brand-400">Logístico</span></span>
    </span>
  );
}
