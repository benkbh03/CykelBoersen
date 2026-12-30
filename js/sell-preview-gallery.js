/* Bladring i "Sådan ser annoncen ud" på /sell.
 *
 * Forhåndsvisningen tegnes forfra ved hvert tastetryk (updateSellDesktopPreview),
 * så det valgte billede gemmes her og sættes igen efter hver tegning.
 * Mobil: stryg sidelæns i billedet (scroll-snap). Desktop: klik på et
 * miniaturebillede. Begge veje holder hinanden i takt.
 *
 * Ny fil med vilje: en ny eksport i et eksisterende, statisk importeret modul
 * kan møde en cachet gammel udgave (se CLAUDE.md, "Mønstre set mere end én gang").
 */

let _idx = 0;

/* Billedet i kortets top: alle billeder på én vandret række. */
export function previewHeroHTML(files) {
  if (!files.length) {
    return `<div class="sell-desktop-preview-placeholder">Billede vises her</div>`;
  }
  return `
    <div class="sell-preview-track" data-count="${files.length}">
      ${files.map((f, i) => `
        <img src="${f.url}" alt="Billede ${i + 1} af ${files.length}" class="sell-desktop-preview-img sell-preview-slide" draggable="false">`).join('')}
    </div>`;
}

export function previewThumbsHTML(files) {
  if (files.length < 2) return '';
  return `
    <div class="sell-desktop-preview-thumbs">
      ${files.map((f, i) => `
        <button type="button" class="sell-desktop-preview-thumb" data-idx="${i}" aria-label="Vis billede ${i + 1}">
          <img src="${f.url}" alt="">
        </button>`).join('')}
    </div>`;
}

function markActive(root, idx) {
  root.querySelectorAll('.sell-desktop-preview-thumb').forEach((t) => {
    const on = Number(t.dataset.idx) === idx;
    t.classList.toggle('active', on);
    t.setAttribute('aria-current', on ? 'true' : 'false');
  });
}

/* Kaldes efter hver tegning af forhåndsvisningen i `root`. */
export function mountPreviewGallery(root) {
  if (!root) return;
  const track = root.querySelector('.sell-preview-track');
  if (!track) { _idx = 0; return; }
  const count = Number(track.dataset.count) || 1;
  if (_idx > count - 1) _idx = count - 1;

  // Tilbage til det billede brugeren sidst så, uden animation.
  const w = track.clientWidth;
  if (w) track.scrollLeft = _idx * w;
  markActive(root, _idx);

  let raf = 0;
  track.addEventListener('scroll', () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const width = track.clientWidth || 1;
      const i = Math.max(0, Math.min(count - 1, Math.round(track.scrollLeft / width)));
      if (i !== _idx) { _idx = i; markActive(root, i); }
    });
  }, { passive: true });

  root.querySelectorAll('.sell-desktop-preview-thumb').forEach((btn) => {
    btn.addEventListener('click', () => {
      _idx = Number(btn.dataset.idx) || 0;
      markActive(root, _idx);
      track.scrollTo({ left: _idx * track.clientWidth, behavior: 'smooth' });
    });
  });
}
