import { useState } from 'react';
import { api } from '../services/api';
import Icon from './Icon';
import { Modal, Spinner } from './ui';

/**
 * Modal shown by the login when the complex cannot enter (server: 403 COMPLEX_BLOCKED, after the password was
 * validated). DEUDA = the payment-pending message; INACTIVO / SUSPENDIDA / CANCELADA get their own wording, never a
 * debt that does not exist. Contact = the one configured by the platform owner (never invented: no contact, no button).
 * The administrator of a complex blocked only for debt can pay right here with Mercado Pago (pago_token, 15 min).
 */
const TEXT = {
  DEUDA: {
    title: 'SUSCRIPCIÓN PENDIENTE',
    body: [
      'Estimado cliente:',
      'Le informamos que no se registra el pago correspondiente al mes en curso o que su cuenta presenta deudas pendientes.',
      'Por este motivo, el acceso al sistema se encuentra temporalmente restringido.',
      'Para regularizar su situación, comuníquese con el administrador general del sistema.',
      'Muchas gracias.',
    ],
  },
  SUSPENDIDA: { title: 'SUSCRIPCIÓN SUSPENDIDA', body: ['Estimado cliente:', 'La suscripción de su complejo se encuentra suspendida y el acceso al sistema está restringido.', 'Para más información, comuníquese con el administrador general del sistema.', 'Muchas gracias.'] },
  CANCELADA: { title: 'SUSCRIPCIÓN CANCELADA', body: ['Estimado cliente:', 'La suscripción de su complejo fue cancelada y el acceso al sistema está restringido.', 'Para más información, comuníquese con el administrador general del sistema.', 'Muchas gracias.'] },
  INACTIVO: { title: 'COMPLEJO INACTIVO', body: ['Estimado cliente:', 'Su complejo se encuentra inactivo y el acceso al sistema está restringido.', 'Para más información, comuníquese con el administrador general del sistema.', 'Muchas gracias.'] },
};

/** Local photo (client/public/img/fernet-branca-750.webp). Until an authorized photo is placed there, a neutral
 *  unbranded bottle drawing is shown instead of a broken image. */
function Bottle() {
  const [failed, setFailed] = useState(false);
  if (!failed) {
    return (
      <img src="/img/fernet-branca-750.webp" alt="Botella de Fernet Branca de 750 cm³" width="160" height="400" loading="eager" decoding="async"
        onError={() => setFailed(true)} className="mx-auto h-48 w-auto object-contain drop-shadow-xl sm:h-56" />
    );
  }
  return (
    <svg viewBox="0 0 120 300" role="img" aria-label="Ilustración de una botella de 750 cm³" className="mx-auto h-48 w-auto sm:h-56">
      <defs>
        <linearGradient id="bt-glass" x1="0" x2="1"><stop offset="0" stopColor="#1f1a14" /><stop offset=".45" stopColor="#3a3126" /><stop offset="1" stopColor="#14110d" /></linearGradient>
      </defs>
      <rect x="47" y="6" width="26" height="16" rx="3" fill="#b9975b" />
      <path d="M50 22h20v48c0 10 28 22 28 52v158c0 8-6 14-14 14H36c-8 0-14-6-14-14V122c0-30 28-42 28-52z" fill="url(#bt-glass)" stroke="#5b4a35" strokeWidth="1.5" />
      <rect x="30" y="150" width="60" height="78" rx="6" fill="#f3ead8" />
      <rect x="36" y="160" width="48" height="5" rx="2" fill="#8b1e1e" />
      <rect x="40" y="176" width="40" height="3" rx="1.5" fill="#3a3126" opacity=".5" />
      <rect x="44" y="186" width="32" height="3" rx="1.5" fill="#3a3126" opacity=".35" />
      <text x="60" y="218" textAnchor="middle" fontSize="10" fontWeight="700" fill="#3a3126">750 cm³</text>
      <path d="M36 128c4-14 14-22 16-30" stroke="#fff" strokeOpacity=".12" strokeWidth="5" fill="none" strokeLinecap="round" />
    </svg>
  );
}

const waLink = (n) => `https://wa.me/${String(n).replace(/\D/g, '')}`;

export default function SubscriptionBlockedModal({ info, onClose }) {
  const t = TEXT[info.motivo] || TEXT.INACTIVO;
  const c = info.contacto;
  const [paying, setPaying] = useState(false);
  const [err, setErr] = useState(null);
  const contactHref = c?.whatsapp ? waLink(c.whatsapp) : c?.email ? `mailto:${c.email}?subject=${encodeURIComponent(`Suscripción NodoLogístico${info.complejo ? ` · ${info.complejo}` : ''}`)}` : null;

  const pay = async () => {
    // the Mercado Pago page is opened from the click itself (not after the await: popup blockers)
    const win = window.open('', '_blank');
    setPaying(true); setErr(null);
    try {
      const { data } = await api.post('/public/subscription/pay', { pago_token: info.pago_token });
      if (win) win.location.href = data.init_point; else window.location.assign(data.init_point);
    } catch (e) { win?.close(); setErr(e.message); } finally { setPaying(false); }
  };

  const footer = (
    <div className="grid gap-2 sm:flex sm:justify-end">
      {info.pago_token && (
        <button type="button" className="btn-primary min-h-[48px] sm:order-3" onClick={pay} disabled={paying}>
          {paying ? <Spinner /> : 'PAGAR CON MERCADO PAGO'}
        </button>
      )}
      {contactHref && (
        <a className="btn-ghost min-h-[48px] justify-center sm:order-2" href={contactHref} target="_blank" rel="noreferrer">CONTACTAR AL ADMINISTRADOR</a>
      )}
      <button type="button" className="btn-ghost min-h-[48px] sm:order-1" onClick={onClose} autoFocus>ENTENDIDO</button>
    </div>
  );

  return (
    <Modal open onClose={onClose} title={`⚠️ ${t.title}`} subtitle={info.complejo || undefined} footer={footer}>
      <div className="grid gap-5 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center">
        <div className="rounded-2xl bg-gradient-to-b from-amber-400/[0.08] to-transparent px-6 py-4"><Bottle /></div>
        <div className="space-y-2.5 text-sm leading-relaxed text-slate-300">
          {t.body.map((p, i) => <p key={i} className={i === 0 ? 'font-medium text-white' : ''}>{p}</p>)}
          {c && (
            <p className="flex items-start gap-2 rounded-xl bg-white/[0.04] px-3 py-2 text-xs text-slate-400">
              <Icon name="users" className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 break-words">{[c.nombre, c.email, c.whatsapp].filter(Boolean).join(' · ')}</span>
            </p>
          )}
          {err && <p className="rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-200" role="alert">{err}</p>}
        </div>
      </div>
    </Modal>
  );
}
