import { useEffect, useState } from 'react';

/**
 * Visual viewport (what the user really sees) published as CSS variables on <html>:
 *   --vvh  visible height in px (shrinks when the virtual keyboard opens, also on iOS)
 *   --kb   height covered by the keyboard at the bottom of the layout viewport (0 when closed)
 *   --vvt  offset of the visible area from the top of the layout viewport (iOS pans the page when focusing)
 * and the class `kb-open` while the keyboard is visible.
 *
 * Why: on iOS the keyboard does NOT resize the layout viewport, so `100dvh` and `position: fixed; bottom: 0`
 * end up under the keyboard. Android Chrome resizes the layout thanks to `interactive-widget=resizes-content`
 * (index.html); there --kb stays at 0 and the variables simply follow dvh.
 * Mounted once (main.jsx). Components read the CSS variables, or use useKeyboardOpen() if they need JS.
 */
const KB_THRESHOLD = 120; // px: smaller differences are browser chrome (URL bar), not the keyboard

function read() {
  const vv = window.visualViewport;
  const h = vv ? vv.height : window.innerHeight;
  const kb = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
  // Keyboard open: a text field has focus and the visible area shrank (iOS: kb > 0; Android: innerHeight shrinks)
  const el = document.activeElement;
  const typing = el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'file', 'range'].includes(el.type)) || el.isContentEditable);
  const open = Boolean(typing) && (kb > KB_THRESHOLD || (window.screen?.height || 0) - h > window.screen.height * 0.3);
  return { h, kb: open ? kb : 0, top: vv ? vv.offsetTop : 0, open };
}

let state = { h: 0, kb: 0, top: 0, open: false };
const listeners = new Set();

function publish() {
  state = read();
  const root = document.documentElement;
  root.style.setProperty('--vvh', `${Math.round(state.h)}px`);
  root.style.setProperty('--kb', `${Math.round(state.kb)}px`);
  root.style.setProperty('--vvt', `${Math.round(state.top)}px`);
  root.classList.toggle('kb-open', state.open);
  listeners.forEach((fn) => fn(state));
}

/** Starts the listeners (idempotent). Called from main.jsx. */
export function installVisualViewport() {
  if (typeof window === 'undefined' || installVisualViewport.done) return;
  installVisualViewport.done = true;
  let raf = 0;
  const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(publish); };
  window.visualViewport?.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);
  // focus changes decide whether a height change is the keyboard; the delay lets the keyboard animate in/out
  document.addEventListener('focusin', () => setTimeout(schedule, 50));
  document.addEventListener('focusout', () => setTimeout(schedule, 50));
  publish();
}

/** { open, kb, h }: re-renders only when the keyboard opens/closes. */
export function useKeyboardOpen() {
  const [open, setOpen] = useState(state.open);
  useEffect(() => {
    const fn = (s) => setOpen(s.open);
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, []);
  return open;
}
