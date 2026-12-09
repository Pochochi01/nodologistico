import { useEffect, useRef, useState } from 'react';
import { api } from '../services/api';
import Icon from './Icon';
import { Spinner, useToast } from './ui';

/**
 * Acciones de un comprobante de pago A4 (PDF generado en el servidor: services/receipts.js).
 *   tipo: 'venta' | 'pago' · id: venta o pago
 *
 *  - PDF / Imprimir: descarga el PDF con la sesión (no hay links sin login) y lo abre en el visor del navegador,
 *    desde donde se imprime en PC, notebook o tablet; en celulares se descarga.
 *  - Compartir (celular): Web Share API con el ARCHIVO PDF (WhatsApp, mail, etc.) cuando el navegador lo soporta
 *    (detección de capacidad, no de user agent). Si el navegador pierde el "gesto del usuario" mientras se descarga,
 *    el botón queda listo para un segundo toque.
 *  - Enviar por WhatsApp (escritorio y alternativa en celular): abre wa.me con el número del cliente y un mensaje con
 *    los datos y un link firmado que vence (el cliente descarga el PDF sin cuenta). wa.me no admite adjuntar archivos.
 * Navegadores viejos: sin Web Share solo se ofrecen PDF y WhatsApp; sin window.open el link se abre en la misma pestaña.
 */
const PDF_PROBE = () => {
  try { return typeof File !== 'undefined' && !!navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.pdf', { type: 'application/pdf' })] }); }
  catch { return false; }
};

export default function ReceiptActions({ tipo, id, compact = false, className = '' }) {
  const [busy, setBusy] = useState('');
  const [ready, setReady] = useState(null); // File ready to share after a lost user gesture
  const [canShareFile] = useState(PDF_PROBE);
  const toast = useToast();
  const urls = useRef([]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);
  useEffect(() => { setReady(null); }, [tipo, id]);

  const fetchPdf = async () => {
    const r = await api.get(`/receipts/${tipo}/${id}/pdf`, { responseType: 'blob', timeout: 30000 });
    const name = /filename="([^"]+)"/.exec(r.headers['content-disposition'] || '')?.[1] || `comprobante-${id}.pdf`;
    return new File([r.data], name, { type: 'application/pdf' });
  };
  const fail = (e, what) => toast(e?.message ? `${what}: ${e.message}` : what, 'rose');

  const openPdf = async () => {
    // Window opened synchronously with the click (popup blockers), filled when the PDF arrives
    const w = window.open('', '_blank');
    setBusy('pdf');
    try {
      const file = await fetchPdf();
      const url = URL.createObjectURL(file); urls.current.push(url);
      if (w) w.location.href = url;
      else { const a = document.createElement('a'); a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove(); }
    } catch (e) { w?.close(); fail(e, 'No se pudo generar el PDF'); } finally { setBusy(''); }
  };

  const doShare = async (file) => {
    try {
      await navigator.share({ files: [file], title: file.name.replace(/\.pdf$/, ''), text: 'Comprobante de pago' });
      setReady(null);
      api.get(`/receipts/${tipo}/${id}/share`, { params: { canal: 'archivo' } }).catch(() => {}); // audit only
    } catch (e) {
      if (e?.name === 'AbortError') return; // the user closed the share sheet
      if (e?.name === 'NotAllowedError') { setReady(file); toast('El comprobante está listo: tocá "Compartir PDF" de nuevo'); return; }
      fail(e, 'No se pudo compartir el comprobante');
    }
  };
  const sharePdf = async () => {
    if (ready) { await doShare(ready); return; }
    setBusy('share');
    try { await doShare(await fetchPdf()); } catch (e) { fail(e, 'No se pudo generar el PDF'); } finally { setBusy(''); }
  };

  const whatsapp = async () => {
    const w = window.open('', '_blank');
    setBusy('wa');
    try {
      const { data } = await api.get(`/receipts/${tipo}/${id}/share`, { params: { canal: 'whatsapp' } });
      const link = `${window.location.origin}${data.path}`;
      const wa = `https://wa.me/${data.telefono || ''}?text=${encodeURIComponent(data.mensaje.replace('{url}', link))}`;
      if (w) w.location.href = wa; else window.location.href = wa;
      if (!data.telefono) toast('El cliente no tiene un teléfono válido: elegí el contacto en WhatsApp');
    } catch (e) { w?.close(); fail(e, 'No se pudo preparar el envío'); } finally { setBusy(''); }
  };

  const btn = `btn-ghost ${compact ? 'h-9 min-h-0 px-3 text-xs' : ''}`;
  return (
    <div className={`flex flex-wrap gap-2 ${className}`}>
      <button type="button" className={btn} onClick={openPdf} disabled={!!busy}>
        {busy === 'pdf' ? <Spinner className="h-4 w-4" /> : <Icon name="download" className="h-4 w-4" />}PDF A4 / Imprimir
      </button>
      {canShareFile && (
        <button type="button" className={`${btn} ${ready ? 'border-brand-400/50 text-brand-200' : ''}`} onClick={sharePdf} disabled={busy && busy !== 'share'}>
          {busy === 'share' ? <Spinner className="h-4 w-4" /> : <Icon name="share" className="h-4 w-4" />}Compartir PDF
        </button>
      )}
      <button type="button" className={`${btn} text-emerald-300`} onClick={whatsapp} disabled={!!busy}>
        {busy === 'wa' ? <Spinner className="h-4 w-4" /> : <Icon name="whatsapp" className="h-4 w-4" />}Enviar por WhatsApp
      </button>
    </div>
  );
}
