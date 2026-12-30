/* Forklaringer bag et "?" ved feltets overskrift (salgsflowet).
 *
 * Før stod forklaringen som småskrift under eller ved siden af hver
 * overskrift, og formularen blev en væg af grå tekst (brugeren, 30. dec.).
 * Nu ligger teksten i en boble: på en computer vises den når musen er over
 * overskriften, på en telefon når man trykker på overskriften eller "?".
 *
 * Brug:  <label class="has-tip">Geartype ${fieldTip('Indvendig = navgear …')}</label>
 * Teksten er vores egen (ikke brugerdata), men escapes alligevel.
 *
 * Egen fil, fordi nye eksporter i et statisk importeret modul kan møde en
 * cachet gammel udgave (se CLAUDE.md, "Mønstre set mere end én gang").
 */
import { esc } from './utils.js';

let _n = 0;

export function fieldTip(text, { label = 'Vis forklaring', id = '', hidden = false } = {}) {
  const tipId = `field-tip-${++_n}`;
  return `<button type="button" class="field-tip"${id ? ` id="${esc(id)}"` : ''} aria-label="${esc(label)}" aria-expanded="false" aria-describedby="${tipId}"${hidden ? ' hidden' : ''}>?</button>`
    + `<span class="field-tip-bubble" id="${tipId}" role="tooltip">${esc(text)}</span>`;
}

function closeAll(except) {
  document.querySelectorAll('.has-tip.is-tip-open').forEach(el => {
    if (el === except) return;
    el.classList.remove('is-tip-open');
    el.querySelector('.field-tip')?.setAttribute('aria-expanded', 'false');
  });
}

// Boblen starter under overskriftens venstre kant. Står overskriften i
// højre kolonne på en smal skærm, ville den gå ud over kanten: skub den
// så meget til venstre som nødvendigt.
function place(host) {
  const bubble = host.querySelector(':scope > .field-tip-bubble');
  if (!bubble) return;
  bubble.style.left = '0px';
  const r = bubble.getBoundingClientRect();
  if (!r.width) return;
  const over = r.right - (document.documentElement.clientWidth - 12);
  if (over > 0) bubble.style.left = `-${Math.min(over, Math.max(0, r.left - 12))}px`;
}

function toggle(host) {
  const open = !host.classList.contains('is-tip-open');
  closeAll(host);
  host.classList.toggle('is-tip-open', open);
  host.querySelector('.field-tip')?.setAttribute('aria-expanded', String(open));
  if (open) place(host);
}

if (!window.__fieldTipBound) {
  window.__fieldTipBound = true;
  document.addEventListener('click', (e) => {
    const host = e.target.closest?.('.has-tip');
    // Et tryk inde i selve boblen lukker den ikke (man kan markere teksten).
    if (host && !e.target.closest('.field-tip-bubble')) {
      const tip = host.querySelector('.field-tip');
      if (tip && !tip.hidden) { e.preventDefault(); toggle(host); return; }
    }
    if (!e.target.closest?.('.field-tip-bubble')) closeAll(null);
  });
  document.addEventListener('mouseover', (e) => {
    const host = e.target.closest?.('.has-tip');
    if (host && !host.contains(e.relatedTarget)) requestAnimationFrame(() => place(host));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.querySelector('.has-tip.is-tip-open')) closeAll(null);
  });
}
