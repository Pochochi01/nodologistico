import { useState } from 'react';
import { api } from '../services/api';
import Icon from './Icon';
import { Modal, Spinner } from './ui';
import branca from '../../../assets/branca.jpg';

/**
 * Modal shown by the login when the complex cannot enter (server: 403 COMPLEX_BLOCKED, after the password was
 * validated). DEUDA = the payment-pending message; INACTIVO / SUSPENDIDA / CANCELADA get their own wording, never a
 * debt that does not exist. Contact = the one configured by the platform owner (never invented: no contact, no button).
 * The administrator of a complex blocked only for debt can pay right here with Mercado Pago (pago_token, 15 min).
 */
const TEXT = {
  DEUDA: {
    title: 'SUSCRIPCIÓN PENDIENTE DE PAGO',
    body: [
      'Estimado cliente:',
      'Su suscripción correspondiente al mes en curso se encuentra pendiente de pago o registra deudas de períodos anteriores.',
      'Para regularizar su situación y recuperar el acceso a NodoLogístico, comuníquese con el administrador general del sistema.',
      'Muchas gracias.',
    ],
  },
  SUSPENDIDA: { title: 'SUSCRIPCIÓN SUSPENDIDA', body: ['Estimado cliente:', 'La suscripción de su complejo se encuentra suspendida y el acceso a NodoLogístico está restringido.', 'Para más información, comuníquese con el administrador general del sistema.', 'Muchas gracias.'] },
  CANCELADA: { title: 'SUSCRIPCIÓN CANCELADA', body: ['Estimado cliente:', 'La suscripción de su complejo fue cancelada y el acceso a NodoLogístico está restringido.', 'Para más información, comuníquese con el administrador general del sistema.', 'Muchas gracias.'] },
  INACTIVO: { title: 'COMPLEJO INACTIVO', body: ['Estimado cliente:', 'Su complejo se encuentra inactivo y el acceso a NodoLogístico está restringido.', 'Para más información, comuníquese con el administrador general del sistema.', 'Muchas gracias.'] },
};

/**
 * Background: assets/branca.jpg (repository root; imported, so the build copies it into dist/ with a hash — no copy
 * kept in the repo). The photo is landscape (324×220, 1.47:1) and the dialog is portrait, so it is drawn full width
 * ("100% auto": never distorted, never cropped, the least upscaling), starting just below the title (TOP) so the title
 * sits on plain colour, and a gradient fades it into the panel colour exactly where the photo ends:
 * PHOTO_H = min(68vw, 348px) = its height at the dialog width (full width on phones, 512 px from the sm breakpoint).
 */
const TOP = '64px';
const PHOTO_H = 'min(68vw, 348px)';
const PANEL = '#090b10'; // close to the photo's black: no visible seam where it starts
const background = {
  backgroundColor: PANEL,
  backgroundImage: `linear-gradient(to bottom, ${PANEL} 0, rgba(9,11,16,.2) ${TOP}, rgba(9,11,16,.05) calc(${TOP} + ${PHOTO_H} * .35), rgba(9,11,16,.6) calc(${TOP} + ${PHOTO_H} * .8), ${PANEL} calc(${TOP} + ${PHOTO_H})), url(${branca})`,
  backgroundSize: '100% 100%, 100% auto',
  backgroundPosition: `top center, center ${TOP}`,
  backgroundRepeat: 'no-repeat, no-repeat',
};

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
    <Modal open onClose={onClose} title={t.title} subtitle={info.complejo || undefined} footer={footer} panelStyle={background}>
      <div role="img" aria-label="Botella de Fernet Branca" className="h-44 sm:h-60" />
      <div className="space-y-2.5 rounded-2xl bg-ink-950/75 p-4 text-sm leading-relaxed text-slate-200 shadow-xl ring-1 ring-white/10 backdrop-blur-md sm:p-5">
        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-300">
          <Icon name="alert" className="h-4 w-4 shrink-0" />Acceso restringido
        </p>
        {t.body.map((p, i) => <p key={i} className={i === 0 ? 'font-semibold text-white' : ''}>{p}</p>)}
        {c && (
          <p className="flex items-start gap-2 rounded-xl bg-white/[0.06] px-3 py-2 text-xs text-slate-300">
            <Icon name="users" className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 break-words">{[c.nombre, c.email, c.whatsapp].filter(Boolean).join(' · ')}</span>
          </p>
        )}
        {err && <p className="rounded-xl bg-rose-500/15 px-3 py-2 text-xs text-rose-200" role="alert">{err}</p>}
      </div>
    </Modal>
  );
}
