import { Link } from 'react-router-dom';
import Logo from '../components/Logo';
import Icon from '../components/Icon';
import TiltCard from '../components/TiltCard';
import { useReveal } from '../hooks/useReveal';
import { useAuth, homeFor } from '../context/AuthContext';

const FLOW = [
  { step: '01', title: 'Inbound', img: '/img/flow-inbound.webp', icon: 'truck', accent: 'text-amber-300', ring: 'from-amber-400/40',
    text: 'Recepción de múltiples proveedores por remito. Cada entrega genera lotes con vencimiento y ubicación en rack.' },
  { step: '02', title: 'Almacén', img: '/img/flow-storage.webp', icon: 'layers', accent: 'text-brand-300', ring: 'from-brand-400/40',
    text: 'Stock por lote con rotación FEFO/FIFO automática. Alertas de vencimiento y valorización al costo.' },
  { step: '03', title: 'Picking multicanal', img: '/img/flow-picking.webp', icon: 'scan', accent: 'text-violet-300', ring: 'from-violet-400/40',
    text: 'Pedidos de minoristas, supermercados, mayoristas y HORECA con precios por canal y descuentos por volumen.' },
  { step: '04', title: 'Outbound', img: '/img/flow-outbound.webp', icon: 'arrow', accent: 'text-emerald-300', ring: 'from-emerald-400/40',
    text: 'Confirmación de picking posición por posición y expedición con trazabilidad completa del lote.' },
];

const CHANNELS = ['Minorista', 'Drugstore', 'Supermercados', 'Mayorista', 'HORECA'];

function Reveal({ children, delay = 0, className = '' }) {
  const [ref, visible] = useReveal();
  return (
    <div
      ref={ref}
      className={`transition-[opacity,transform] duration-700 ease-out ${visible ? 'translate-y-0 opacity-100' : 'translate-y-6 opacity-0'} ${className}`}
      style={{ transitionDelay: `${delay}ms` }}
    >
      {children}
    </div>
  );
}

/** Escena isométrica 3D de racks construida con CSS transforms. */
function RackScene() {
  const cols = [0, 1, 2, 3];
  const rows = [0, 1, 2];
  return (
    <div className="relative mx-auto aspect-square w-full max-w-[460px] [perspective:1400px]" aria-hidden="true">
      <div className="absolute inset-0 animate-float [transform-style:preserve-3d]">
        <div className="absolute inset-[8%] [transform:rotateX(58deg)_rotateZ(-38deg)] [transform-style:preserve-3d]">
          {/* Piso */}
          <div className="absolute inset-0 rounded-3xl border border-brand-400/20 bg-[linear-gradient(rgba(94,234,212,0.08)_1px,transparent_1px),linear-gradient(90deg,rgba(94,234,212,0.08)_1px,transparent_1px)] bg-[size:28px_28px] shadow-[0_0_120px_-20px_rgba(45,212,191,0.5)]" />
          {/* Racks */}
          {cols.map((c) => (
            <div key={c} className="absolute [transform-style:preserve-3d]" style={{ left: `${12 + c * 20}%`, top: '14%', width: '10%', height: '58%' }}>
              {rows.map((r) => (
                <div
                  key={r}
                  className="absolute inset-0 rounded-md border border-white/10 [transform-style:preserve-3d]"
                  style={{ transform: `translateZ(${18 + r * 34}px)`, background: 'rgba(19,26,51,0.85)' }}
                >
                  {[0, 1, 2].map((b) => (
                    <div
                      key={b}
                      className="absolute left-[12%] right-[12%] rounded-sm"
                      style={{
                        top: `${8 + b * 31}%`, height: '24%',
                        background: (c + r + b) % 4 === 0 ? '#a78bfa' : (c + r + b) % 3 === 0 ? '#fbbf24' : '#5eead4',
                        opacity: 0.85 - r * 0.12,
                        transform: 'translateZ(10px)',
                        boxShadow: '0 0 18px rgba(94,234,212,0.25)',
                      }}
                    />
                  ))}
                </div>
              ))}
            </div>
          ))}
          {/* Ruta de picking animada */}
          <svg className="absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" style={{ transform: 'translateZ(2px)' }}>
            <path d="M6 90 H92 V80 H8 V76" fill="none" stroke="#5eead4" strokeWidth="0.8" strokeDasharray="3 3" className="animate-flow" />
          </svg>
        </div>
      </div>
    </div>
  );
}

export default function Landing() {
  const { user } = useAuth();
  const cta = user ? { to: homeFor(user), label: 'Ir a mi panel' } : { to: '/login', label: 'Ingresar al sistema' };

  return (
    <div className="relative overflow-x-clip">
      {/* Fondo hero */}
      <div className="absolute inset-x-0 top-0 -z-10 h-[110vh]">
        <img src="/img/hero.webp" alt="" className="h-full w-full object-cover opacity-40" fetchpriority="high" />
        <div className="absolute inset-0 bg-gradient-to-b from-ink-950/40 via-ink-950/70 to-ink-950" />
      </div>

      <header className="mx-auto flex max-w-7xl items-center justify-between px-4 py-5 sm:px-6">
        <Logo />
        <Link to={cta.to} className="btn-ghost min-h-[40px] backdrop-blur">{user ? 'Mi panel' : 'Ingresar'}</Link>
      </header>

      {/* Hero */}
      <section className="mx-auto grid max-w-7xl items-center gap-10 px-4 pb-20 pt-10 sm:px-6 lg:grid-cols-[1.1fr_1fr] lg:pt-20">
        <div>
          <p className="animate-fade-up inline-flex items-center gap-2 rounded-full border border-brand-400/20 bg-brand-400/10 px-3 py-1 text-xs font-medium text-brand-300">
            <span className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-brand-400" /> Plataforma multi-complejo
          </p>
          <h1 className="animate-fade-up mt-5 text-4xl font-extrabold leading-[1.05] tracking-tight text-white [animation-delay:80ms] sm:text-6xl">
            Del muelle de carga<br />
            <span className="bg-gradient-to-r from-brand-300 via-sky-300 to-violet-300 bg-clip-text text-transparent">a cada canal de venta.</span>
          </h1>
          <p className="animate-fade-up mt-6 max-w-xl text-base text-slate-300 [animation-delay:160ms] sm:text-lg">
            Gestioná depósitos centrales, lotes con vencimiento, listas de precios diferenciadas y pedidos de minoristas,
            supermercados, mayoristas y HORECA desde un solo lugar. Cada complejo aislado, todos bajo control.
          </p>
          <div className="animate-fade-up mt-8 flex flex-col gap-3 [animation-delay:240ms] sm:flex-row">
            <Link to={cta.to} className="btn-primary btn-xl group">
              {cta.label}
              <Icon name="arrow" className="h-5 w-5 transition-transform duration-200 ease-out group-hover:translate-x-1" />
            </Link>
            <a href="#flujo" className="btn-ghost btn-xl">Ver el flujo</a>
          </div>
          <div className="animate-fade-up mt-10 flex flex-wrap gap-2 [animation-delay:320ms]">
            {CHANNELS.map((c) => (
              <span key={c} className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-slate-300">{c}</span>
            ))}
          </div>
        </div>
        <div className="animate-fade-up [animation-delay:200ms]"><RackScene /></div>
      </section>

      {/* Flujo logístico */}
      <section id="flujo" className="mx-auto max-w-7xl scroll-mt-10 px-4 py-20 sm:px-6">
        <Reveal>
          <p className="text-sm font-semibold uppercase tracking-widest text-brand-400">Flujo operativo</p>
          <h2 className="mt-2 max-w-2xl text-3xl font-bold tracking-tight text-white sm:text-4xl">Cuatro etapas, una sola fuente de verdad.</h2>
        </Reveal>

        <div className="relative mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {/* Conector */}
          <div className="pointer-events-none absolute left-0 right-0 top-1/2 hidden h-px bg-gradient-to-r from-transparent via-brand-400/30 to-transparent lg:block" />
          {FLOW.map((f, i) => (
            <Reveal key={f.step} delay={i * 90}>
              <TiltCard className="h-full rounded-3xl">
                <article className={`relative h-full overflow-hidden rounded-3xl bg-gradient-to-b ${f.ring} to-white/5 p-px`}>
                  <div className="h-full rounded-[calc(1.5rem-1px)] bg-ink-900">
                    <div className="relative h-40 overflow-hidden rounded-t-[calc(1.5rem-1px)]">
                      <img src={f.img} alt="" loading="lazy" className="h-full w-full object-cover transition-transform duration-700 ease-out group-hover:scale-105" />
                      <div className="absolute inset-0 bg-gradient-to-t from-ink-900 to-transparent" />
                      <span className="num absolute left-4 top-4 rounded-md bg-ink-950/70 px-2 py-0.5 text-xs text-slate-300 backdrop-blur">{f.step}</span>
                    </div>
                    <div className="p-5 [transform:translateZ(30px)]">
                      <div className={`mb-3 inline-flex rounded-xl bg-white/5 p-2.5 ${f.accent}`}><Icon name={f.icon} /></div>
                      <h3 className="text-lg font-semibold text-white">{f.title}</h3>
                      <p className="mt-2 text-sm leading-relaxed text-slate-400">{f.text}</p>
                    </div>
                  </div>
                </article>
              </TiltCard>
            </Reveal>
          ))}
        </div>
      </section>

      {/* Roles */}
      <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
        <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-4">
          {[
            ['Super Administrador', 'Alta y baja de complejos logísticos, asignación de administradores.', 'building'],
            ['Admin de complejo', 'Productos, stock por lotes, listas de precios por canal, pedidos en vivo.', 'grid'],
            ['Operario', 'Recepción y picking con botones grandes, listo para móviles y lectores RF.', 'scan'],
            ['Cliente de canal', 'Catálogo con su precio de canal y descuentos por volumen automáticos.', 'cart'],
          ].map(([t, d, ic], i) => (
            <Reveal key={t} delay={i * 80}>
              <div className="card h-full p-6">
                <Icon name={ic} className="h-6 w-6 text-brand-400" />
                <h3 className="mt-4 font-semibold text-white">{t}</h3>
                <p className="mt-2 text-sm text-slate-400">{d}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* CTA final */}
      <section className="mx-auto max-w-7xl px-4 pb-24 sm:px-6">
        <Reveal>
          <div className="relative overflow-hidden rounded-3xl border border-white/10 p-8 sm:p-14">
            <img src="/img/login.webp" alt="" loading="lazy" className="absolute inset-0 -z-10 h-full w-full object-cover opacity-50" />
            <div className="absolute inset-0 -z-10 bg-gradient-to-r from-ink-950 via-ink-950/80 to-transparent" />
            <h2 className="max-w-lg text-3xl font-bold tracking-tight text-white sm:text-4xl">Tu operación, lista para escalar.</h2>
            <p className="mt-3 max-w-md text-slate-300">Ingresá con tu usuario de complejo o como administrador general.</p>
            <Link to={cta.to} className="btn-primary btn-xl mt-8">{cta.label}<Icon name="arrow" /></Link>
          </div>
        </Reveal>
      </section>

      <footer className="border-t border-white/[0.06] py-8 text-center text-xs text-slate-500">
        © {new Date().getFullYear()} NodoLogístico · Gestión de depósitos y distribución multicanal
      </footer>
    </div>
  );
}
