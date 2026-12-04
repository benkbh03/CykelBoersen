/* ============================================================
   CYKELBØRSEN – js/city-normalize.js
   Rydder op i det sælgeren har skrevet i byfeltet, før annoncen gemmes.

   Byfeltet på /sell og i "Rediger annonce" er fri tekst med forslag fra
   postnummerlisten. 4. dec. 2026 skrev en sælger "København 2000" uden at
   vælge et forslag. Kortet forstod ikke postnummeret bagerst, og 2000 er
   Frederiksberg, så annoncen kom slet ikke på kortet.

   Reglen: står der et postnummer, er det postnummeret der afgør byen
   ("København 2000" og "2000 København" bliver "Frederiksberg"). Ellers
   bruges bynavnet med listens stavemåde, eller teksten som den er.
   Bruges ved gem (sell-submit.js, listing-edit.js) og som sikring på kortet
   (geocode.js), så ældre annoncer også bliver fundet.

   Ny fil med vilje: de moduler der bruger den, importeres statisk, og en ny
   eksport i en eksisterende fil kan møde en cachet gammel udgave (CLAUDE.md).
   ============================================================ */

import { DK_POSTNUMRE, searchCities, isKnownCity } from './dk-postnumre.js';

const _BY_POSTCODE = new Map(DK_POSTNUMRE.map(row => [row.slice(0, 4), row.slice(5)]));
const _POSTCODES = [..._BY_POSTCODE.keys()].sort();

// Listen har kun det laveste postnummer pr. by. I København (1000-1999) har
// hver gade sit eget nummer, så "1620" findes ikke, men hører til nærmeste
// lavere by på listen (1500 København V). Uden for København er numrene
// egne byer, og der gætter vi ikke.
function _cityForPostcode(pc) {
  if (_BY_POSTCODE.has(pc)) return _BY_POSTCODE.get(pc);
  if (pc >= '1000' && pc < '2000') {
    let best = null;
    for (const p of _POSTCODES) { if (p <= pc) best = p; else break; }
    if (best && best >= '1000') return _BY_POSTCODE.get(best);
  }
  return null;
}

/* Returnerer den by der skal gemmes. Tom streng ind giver tom streng ud. */
export function normalizeCityInput(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';

  const m = text.match(/^(\d{4})\b[\s,]*(.*)$/) || text.match(/^(.*?)[\s,]+(\d{4})$/);
  let name = text;
  if (m) {
    const pc   = /^\d{4}$/.test(m[1]) ? m[1] : m[2];
    const rest = (/^\d{4}$/.test(m[1]) ? m[2] : m[1]).trim();
    const byPc = _cityForPostcode(pc);
    if (byPc) return byPc;
    name = rest || text;
  }

  // Listens stavemåde ("frederiksberg" → "Frederiksberg").
  const hit = searchCities(name, 20).find(c => c.city.toLowerCase() === name.toLowerCase());
  return hit ? hit.city : name;
}

/* Kan kortet placere byen? Samme opslag som ved gem. */
export function isMappableCity(raw) {
  const city = normalizeCityInput(raw);
  return !!city && isKnownCity(city);
}

/* Stille besked under byfeltet, når byen ikke findes på postnummerlisten.
   Annoncen kan stadig gemmes: små landsbyer er ikke postnumre. */
export function attachCityHint(input) {
  if (!input || input._cityHintAttached) return;
  input._cityHintAttached = true;

  const update = () => {
    const anchor = input.closest('.suffix-wrap') || input;
    let hint = anchor.parentElement?.querySelector(':scope > .city-unknown-hint');
    const value = input.value.trim();
    const show = value.length >= 2 && !isMappableCity(value);
    if (!show) { hint?.remove(); return; }
    if (!hint) {
      hint = document.createElement('p');
      hint.className = 'city-unknown-hint';
      anchor.insertAdjacentElement('afterend', hint);
    }
    hint.textContent = 'Vi kan ikke finde byen. Vælg den fra listen, så annoncen kommer på kortet.';
  };

  input.addEventListener('blur', () => setTimeout(update, 200)); // efter et evt. valg i listen
  input.addEventListener('input', () => {
    const hint = (input.closest('.suffix-wrap') || input).parentElement?.querySelector(':scope > .city-unknown-hint');
    if (hint && isMappableCity(input.value)) hint.remove();
  });
  if (input.value.trim()) update();
}
