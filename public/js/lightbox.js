// Vollbildansicht für Fotos und Videos (antippen = groß ansehen).
import { html, setHtml } from './util.js';

export function openLightbox(items, start = 0) {
  if (!items.length) return;
  let index = start;
  const dlg = document.createElement('dialog');
  dlg.className = 'lightbox';
  document.body.append(dlg);

  function show() {
    const it = items[index];
    const media = it.mime?.startsWith('video/')
      ? html`<video src="${it.src}" controls autoplay playsinline></video>`
      : html`<img src="${it.src}" alt="${it.name || 'Foto'}">`;
    setHtml(dlg, html`
      <div class="lb-bar lb-top">
        <span>${index + 1} / ${items.length}</span>
        <span class="row">
          <a class="icon-btn" href="${it.src}" target="_blank" rel="noopener" aria-label="In neuem Tab öffnen" title="In neuem Tab öffnen">⤢</a>
          <button class="icon-btn" data-lb-close aria-label="Schließen">×</button>
        </span>
      </div>
      <div class="lb-stage">${media}</div>
      ${items.length > 1 ? html`<div class="lb-bar lb-bottom">
        <button class="icon-btn" data-lb-prev aria-label="Vorheriges">‹</button>
        <button class="icon-btn" data-lb-next aria-label="Nächstes">›</button>
      </div>` : ''}`);
  }

  const go = (d) => {
    index = (index + d + items.length) % items.length;
    show();
  };
  const close = () => {
    dlg.close();
    dlg.remove();
  };

  dlg.addEventListener('click', (e) => {
    if (e.target.closest('[data-lb-close]')) close();
    else if (e.target.closest('[data-lb-prev]')) go(-1);
    else if (e.target.closest('[data-lb-next]')) go(1);
    else if (e.target.classList.contains('lb-stage')) close();
  });
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') go(-1);
    if (e.key === 'ArrowRight') go(1);
  });
  dlg.addEventListener('close', () => dlg.remove());

  let touchX = null;
  dlg.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
  dlg.addEventListener('touchend', (e) => {
    if (touchX === null || items.length < 2) return;
    const dx = e.changedTouches[0].clientX - touchX;
    if (Math.abs(dx) > 60) go(dx < 0 ? 1 : -1);
    touchX = null;
  });

  show();
  dlg.showModal();
}

/** Globale Klickbehandlung für alle Vorschaubilder mit data-lb. */
export function installLightboxHandler() {
  document.addEventListener('click', (e) => {
    const thumb = e.target.closest('[data-lb]');
    if (!thumb || e.target.closest('.thumb-remove')) return;
    e.preventDefault();
    const group = [...(thumb.closest('.thumbs') || thumb.parentElement).querySelectorAll('[data-lb]')];
    openLightbox(
      group.map((t) => ({ src: t.dataset.src, mime: t.dataset.mime, name: t.title })),
      group.indexOf(thumb),
    );
  });
}
