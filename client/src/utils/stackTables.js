/**
 * Responsive tables WITHOUT horizontal scroll: on phones (< 768px) every `table.tbl` is shown as stacked cards
 * (CSS in index.css, "Stacked tables"). Each cell needs the text of its column header as a label: this observer
 * copies it into `data-label` for every table on screen, also for rows React adds later (pagination, filters, polling).
 *
 * One place for the whole app: a new table is responsive automatically. A table that must keep its grid on phones
 * (e.g. a dense matrix) opts out with the class `tbl-keep`.
 * Header cells with colSpan are honoured; cells of a row that spans the whole table (empty states, totals) keep no label.
 */
function labelTable(table) {
  const head = table.tHead?.rows[0];
  if (!head) return;
  const labels = [];
  for (const th of head.cells) {
    const text = (th.getAttribute('aria-label') || th.textContent || '').trim();
    for (let i = 0; i < (th.colSpan || 1); i++) labels.push(text);
  }
  const key = labels.join('|');
  for (const body of [...table.tBodies, ...(table.tFoot ? [table.tFoot] : [])]) {
    for (const row of body.rows) {
      if (row.dataset.labels === key) continue; // already labelled with these headers
      let col = 0;
      for (const cell of row.cells) {
        const span = cell.colSpan || 1;
        const label = span >= labels.length ? '' : labels[col] || '';
        if (cell.getAttribute('data-label') !== label) cell.setAttribute('data-label', label);
        col += span;
      }
      row.dataset.labels = key;
    }
  }
}

let scheduled = false;
const run = () => {
  scheduled = false;
  for (const t of document.querySelectorAll('table.tbl:not(.tbl-keep)')) labelTable(t);
};

export function installStackedTables() {
  if (typeof MutationObserver === 'undefined') return;
  const obs = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(run);
  });
  obs.observe(document.body, { childList: true, subtree: true });
  run();
}
