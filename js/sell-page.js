/* ============================================================
   SELL PAGE MODULE
   Factory for OPRET ANNONCE MODAL + OPRET ANNONCE SIDE (#/sell)
   ============================================================ */

import { BIKE_COLORS } from './config.js';
import { bikeTitle, iconShield, iconWrench, iconBike } from './utils.js';
import { renderColorSwatches, getSelectedColors, setSelectedColors } from './color-swatches.js';
import { parseImportedListing } from './import-parse.js';
import { startSellFlow, trackSellStep } from './sell-funnel.js';
import { prepareSellImage } from './sell-image-prep.js';
import { enableDragReorder } from './drag-reorder.js';
import { cleanAiSuggestion, cleanText, NOT_BIKE_MESSAGE } from './ai-suggestion-clean.js';
import { mountUpgradesEditor, normalizeUpgrades, UPGRADE_PROMINENT_TYPES } from './bike-upgrades.js';
import { bikePath } from './bike-url.js';
import { conditionTagClass } from './condition-tag.js';
import { attachCityHint } from './city-normalize.js';
import { readActingAs, readBikeForm, validateBikeForm, buildBikeRow } from './sell-submit.js';
import { readDraftFields, writeDraftFields, clearDraft, readDraftImages, writeDraftImages } from './sell-draft-store.js';

/**
 * @param {object} deps
 * @param {object}   deps.supabase
 * @param {Function} deps.showToast
 * @param {Function} deps.esc
 * @param {Function} deps.debounce
 * @param {Function} deps.btnLoading
 * @param {Function} deps.enableFocusTrap
 * @param {Function} deps.disableFocusTrap
 * @param {Function} deps.updateSEOMeta
 * @param {Function} deps.attachCityAutocomplete
 * @param {Function} deps.blockIfPendingDealer       - () => boolean
 * @param {Function} deps.openLoginModal             - () => void
 * @param {Function} deps.navigateTo                 - (...args) => void
 * @param {Function} deps.showDetailView             - () => void
 * @param {Function} deps.showListingView            - () => void
 * @param {Function} deps.loadBikes                  - (...args) => void
 * @param {Function} deps.updateFilterCounts         - (...args) => void
 * @param {Function} deps.notifySavedSearches        - (...args) => void
 * @param {Function} deps.getSelectedFiles           - () => Array
 * @param {Function} deps.validateImageFile          - (file) => boolean
 * @param {Function} deps.uploadImages               - (...args) => Promise
 * @param {Function} deps.uploadImagesNoInsert       - (adminId, onProgress) => Promise<Array<{url,is_primary}>>
 * @param {Function} deps.openCropModal              - (...args) => void
 * @param {Function} deps.getCurrentUser             - () => object|null
 * @param {Function} deps.getCurrentProfile          - () => object|null
 */
export function createSellPage({
  supabase,
  showToast,
  esc,
  debounce,
  btnLoading,
  enableFocusTrap,
  disableFocusTrap,
  updateSEOMeta,
  attachCityAutocomplete,
  blockIfPendingDealer,
  openLoginModal,
  navigateTo,
  showDetailView,
  showListingView,
  loadBikes,
  updateFilterCounts,
  notifySavedSearches,
  getSelectedFiles,
  validateImageFile,
  uploadImages,
  uploadImagesNoInsert,
  openCropModal,
  compressForAI,
  getCurrentUser,
  getCurrentProfile,
  accessoryTypes,
}) {
  /* ----------------------------------------------------------
     Module-local state
  ---------------------------------------------------------- */
  let _sellStep = 1;
  let _aiSuggestionPending = null;
  let _aiApplied = false;
  // _aiAutoFired: auto-analysen kører ÉN gang pr. kladde, ikke pr. tilføjet billede
  // (hvert kald koster et Claude-kald). _aiRunning: guard mod overlappende kald.
  let _aiAutoFired = false;
  let _aiRunning = false;
  // id → værdien AI'en skrev. Bruges af "Analysér igen" til at rydde egne
  // forslag uden at røre felter brugeren selv har rettet.
  let _aiFilledValues = {};
  // Link-import (DBA m.fl.): sat når felter er udfyldt fra den hentede
  // annonce-TEKST. Bevidst adskilt fra _aiApplied — der har IKKE kørt en
  // AI-analyse, og trin 1 skal ikke påstå det.
  let _importApplied = false;
  let _importHost = null;
  let _sellFormCache = {};
  // Guard mod dobbelt-submit: sættes til true mens submitSellPage() kører,
  // så hurtige klik (hvor knappen ikke når at blive deaktiveret) ikke kan
  // oprette annoncen to gange.
  let _submittingSell = false;

  /* Tragten (sell-funnel.js). Et nyt forsøg startes kun når det forrige
     blev gennemført eller er over 30 min. gammelt; ellers talte "Fortsæt"
     på en kladde og "Start forfra" som nye personer (17 starter var ca. 11
     besøg i okt.). Admin og "på vegne af forhandler" logges slet ikke.
     Intet gemmes om hvem man er; der logges bare ingenting. */
  const FUNNEL_RESTART_MS = 30 * 60 * 1000;
  let _funnelStartedAt = 0;
  let _funnelDone = true;
  function _funnelOff() {
    return !!getCurrentProfile()?.is_admin || _isActingAs();
  }
  function _track(step, meta = {}) {
    if (_funnelOff()) return;
    trackSellStep(supabase, step, { category: _sellCategory, ...meta });
  }
  // Kører analysen stadig, når brugeren går videre, er felterne alligevel
  // udfyldt af AI'en. Før talte de som manuelle.
  function _prefilledNow() {
    if (_importApplied) return 'import';
    if (_aiApplied || _aiRunning || _aiState === 'analyzing') return 'ai';
    return null;
  }

  // Tælles op hver gang sælg-siden eller kategorivalget tegnes. Billeder
  // der stadig er ved at blive gjort klar, når brugeren forlader siden,
  // må ikke lande i det næste forsøgs liste.
  let _sellRenderToken = 0;
  let _prepQueue = Promise.resolve();

  // Top-level kategori for det aktive salg. 'cykel' = uændret cykel-wizard.
  // 'tilbehoer' = SAMME wizard-design/-flow, men med tilbehørs-felter (ingen
  // cykel-specs). Sættes af renderSellPage(category) via kategori-vælgeren.
  let _sellCategory = 'cykel';
  const _isAcc = () => _sellCategory === 'tilbehoer';
  const ACC_TYPES = Array.isArray(accessoryTypes) ? accessoryTypes : [];

  // Notificér følgere (forhandler ELLER privat sælger) når en ny annonce oprettes.
  function notifyDealerFollowers(newBike) {
    const profile = getCurrentProfile();
    if (!profile || !newBike?.id) return;
    supabase.functions.invoke('notify-followers', {
      body: { bike_id: newBike.id, dealer_id: profile.id },
    }).catch(() => {});
  }

  /* ── GIVES VÆK ──────────────────────────────────────────────
     Selve tilstanden ligger i et skjult tekstfelt ('1' eller ''), ikke i
     checkbox'en. Grunden er saveSellDraft(), som gemmer kladden ved at læse
     el.value på hvert felt i SELL_DRAFT_FIELDS — og en checkbox har altid
     value "on", uanset om den er krydset af. Det skjulte felt gør at kladden
     virker uændret, og at gaven overlever at man forlader fanen midt i. */
  function giveawayToggleHtml(c, isDealer) {
    // Kun private. En forhandler forærer ikke sit varelager væk, og feltet
    // ville bare være endnu en linje at scrolle forbi i et flow hvor de
    // allerede har flere felter end privatpersoner.
    if (isDealer) return '';
    const on = c['sell-giveaway'] === '1';
    return `
      <label class="sell-giveaway">
        <input type="checkbox" id="sell-giveaway-cb"${on ? ' checked' : ''} onchange="toggleSellGiveaway(this)">
        <span>Jeg giver den væk gratis</span>
      </label>
      <input type="hidden" id="sell-giveaway" value="${on ? '1' : ''}">`;
  }

  function toggleSellGiveaway(cb) {
    const on = !!cb?.checked;
    const hidden = document.getElementById('sell-giveaway');
    if (hidden) hidden.value = on ? '1' : '';
    _sellFormCache['sell-giveaway'] = on ? '1' : '';

    // Prisen ryddes OG deaktiveres. Ryddes, fordi et tal der stadig står i
    // feltet ville blive gemt i kladden og dukke op igen hvis man fjerner
    // fluebenet på et senere trin. Deaktiveres, så det er tydeligt at feltet
    // ikke skal udfyldes frem for at man tror man har glemt noget.
    const price = document.getElementById('sell-price');
    if (price) {
      price.disabled = on;
      if (on) { price.value = ''; _sellFormCache['sell-price'] = ''; }
    }
    // Førpris er forhandlerens vejledende udsalgspris. Den giver ingen mening
    // på noget der foræres væk, og ville vise en falsk "Spar 5.999 kr."
    const orig = document.getElementById('sell-original-price');
    if (orig) {
      orig.disabled = on;
      if (on) { orig.value = ''; _sellFormCache['sell-original-price'] = ''; }
    }
    // Prisforslaget ("andre Trek Domane ligger på 12-18.000") er irrelevant
    // og virker nærmest bebrejdende når man forærer noget væk.
    const sugg = document.getElementById('price-suggestion');
    if (sugg) sugg.style.display = on ? 'none' : '';

    saveSellDraft();
  }

  const SELL_DRAFT_FIELDS = [
    'sell-brand', 'sell-model', 'sell-type', 'sell-size', 'sell-size-cm', 'sell-wheel-size',
    'sell-year', 'sell-condition', 'sell-city', 'sell-colors', 'sell-desc',
    'sell-price', 'sell-giveaway', 'sell-original-price', 'sell-warranty', 'sell-external-url', 'sell-frame-number',
    // Cykel-specifikke strukturerede felter (kan auto-udfyldes af AI fra billeder)
    'sell-groupset', 'sell-frame-material', 'sell-brake-type',
    'sell-electronic-shifting', 'sell-weight-kg',
    // El-cykel-specifikke felter
    'sell-motor', 'sell-motor-position', 'sell-battery-wh',
    // Affjedring (MTB/gravel/el-MTB)
    'sell-suspension',
    // Geartype (indvendig/udvendig) — relevant for alle typer
    'sell-geartype',
    // Stel-type (indstigning) — relevant for alle typer
    'sell-step-type',
    // Opgraderinger: ligger i cachen som JSON-tekst (intet DOM-felt med dette
    // id), så kladden kan gemme dem som de andre felter.
    'sell-upgrades',
  ];

  function _cachedUpgrades() {
    try { return normalizeUpgrades(JSON.parse(_sellFormCache['sell-upgrades'] || '[]')); }
    catch { return []; }
  }
  // Admin på vegne af en forhandler går gennem admin-create-bike, der ikke
  // kender feltet. Sektionen vises derfor ikke i det flow.
  function _isActingAs() {
    return !!readActingAs();
  }

  // Cykeltyper hvor "Avancerede detaljer"-sektion er mest relevant
  const _PERF_TYPES = ['Racercykel', 'Mountainbike', 'Gravel'];
  // Cykeltyper hvor affjedring giver mening (hardtail/fully)
  const _SUSPENSION_TYPES = ['Mountainbike', 'Gravel', 'El-cykel'];
  // Kanonisk affjedrings-liste — skal matche filter/kort/Cykelagent (eksakt match)
  const _SUSPENSION_OPTS = ['Forgaffel (hardtail)', 'Fuld affjedring (fully)'];

  // Gængse el-cykel motor-mærker (Promovec er dansk-udbredt)
  const _MOTORS_HINT = [
    'Bosch Active Line', 'Bosch Active Line Plus', 'Bosch Performance Line',
    'Bosch Performance Line CX', 'Bosch Performance Line Speed',
    'Shimano STEPS E5000', 'Shimano STEPS E6100', 'Shimano STEPS E7000',
    'Shimano STEPS E8000', 'Shimano EP6', 'Shimano EP8',
    'Promovec', 'Yamaha', 'Bafang', 'Mahle', 'Brose', 'Fazua',
  ];

  // Liste til groupset-autocomplete (kan udvides senere)
  const _GROUPSETS_HINT = [
    'Shimano Tourney', 'Shimano Claris', 'Shimano Sora', 'Shimano Tiagra',
    'Shimano 105', 'Shimano Ultegra', 'Shimano Dura-Ace',
    'Shimano 105 Di2', 'Shimano Ultegra Di2', 'Shimano Dura-Ace Di2',
    'SRAM Apex', 'SRAM Rival', 'SRAM Force', 'SRAM Red',
    'SRAM Rival AXS', 'SRAM Force AXS', 'SRAM Red AXS',
    'Shimano GRX 400', 'Shimano GRX 600', 'Shimano GRX 800', 'Shimano GRX Di2',
    'SRAM Apex XPLR', 'SRAM Rival XPLR', 'SRAM Force XPLR', 'SRAM Red XPLR',
    'Campagnolo Ekar', 'Campagnolo Ekar GT',
    'Campagnolo Centaur', 'Campagnolo Chorus', 'Campagnolo Record', 'Campagnolo Super Record',
    'Shimano Altus', 'Shimano Acera', 'Shimano Alivio', 'Shimano Deore',
    // 'Shimano XT' SKAL stå her. Sidebar-filteret matcher som prefix
    // (ilike 'Shimano XT*'), og "Shimano Deore XT" starter ikke med
    // "Shimano XT". Uden denne værdi gav filtervalget "Shimano XT (MTB)"
    // nul resultater for alt oprettet gennem sælg-flowet.
    'Shimano SLX', 'Shimano XT', 'Shimano Deore XT', 'Shimano XTR',
    'SRAM SX Eagle', 'SRAM NX Eagle', 'SRAM GX Eagle', 'SRAM X01 Eagle', 'SRAM XX1 Eagle',
  ];

  /* ----------------------------------------------------------
     "+ SÆT TIL SALG": går til /sell (den gamle #modal er fjernet)
  ---------------------------------------------------------- */

  function openModal() {
    const currentUser = getCurrentUser();
    if (!currentUser) { openLoginModal(); showToast('Log ind for at oprette en annonce', 'advarsel'); return; }
    if (blockIfPendingDealer()) return;
    navigateTo('/sell');
  }

  // Tilbehørs-submit: samme wizard, men category='tilbehoer' og kun generiske
  // felter (ingen cykel-specs, stelnr-tjek, AI eller cykelagent-notifikation).
  async function _submitAccessoryListing(currentUser) {
    const getVal = readSellField;
    // "null"/"undefined" som tekst er aldrig et mærke eller en titel.
    const title = cleanText(getVal('sell-model')) || '';
    const brand = cleanText(getVal('sell-brand')) || '';
    const type  = getVal('sell-type');
    const cond  = getVal('sell-condition');
    const _accIsDealer = getCurrentProfile()?.seller_type === 'dealer';
    const giveaway = !_accIsDealer && getVal('sell-giveaway') === '1';
    const price = giveaway ? 0 : parseInt(getVal('sell-price'));
    const desc  = getVal('sell-desc');
    const city  = getVal('sell-city');

    if (!title || !type || !cond || !city) { showToast('Udfyld alle påkrævede felter (*)', 'advarsel'); return; }
    // Prisen valideres kun når der ER en pris. En gave har prisen 0, hvilket
    // reglen "mindst 1 kr." ellers ville afvise.
    if (!giveaway && (!Number.isFinite(price) || price < 1 || price > 9999999)) { showToast('Angiv en gyldig pris mellem 1 og 9.999.999 kr.', 'advarsel'); return; }
    if (getSelectedFiles().length === 0) { showToast('Tilføj mindst ét billede', 'advarsel'); return; }

    const visibleCtas = document.querySelectorAll('.sell-wizard-cta, .sell-desktop-cta');
    visibleCtas.forEach(b => { b.disabled = true; b.dataset.origText = b.innerHTML; b.innerHTML = '<span class="btn-spinner"></span>Opretter…'; });
    try {
      const fullTitle = ((brand ? brand + ' ' : '') + title).trim();
      const bikeData = {
        user_id: currentUser.id,
        category: 'tilbehoer',
        type,                       // underkategori (Hjelm, Lygter, …)
        brand: brand || '',
        model: title,               // titel/navn — kort-visning bruger bikeTitle(brand, model)
        title: fullTitle,
        price,
        original_price: price,      // ingen falsk rabat for private
        is_giveaway: giveaway,
        condition: cond,
        city,
        description: desc || null,
        is_active: true,
      };
      const res = await supabase.from('bikes').insert(bikeData).select().single();
      if (res.error) { showToast(res.error.hint === 'listing_blocked_content' ? res.error.message : 'Noget gik galt – prøv igen', 'fejl'); console.error('Tilbehør-insert fejl:', res.error); return; }
      const newBike = res.data;
      await uploadImages(newBike.id, () => {});
      loadBikes();
      // brand=fullTitle/model='' → ren titel i success-modalen
      showListingSuccessModal({ id: newBike.id, brand: fullTitle, model: '', price });
    } finally {
      visibleCtas.forEach(b => { b.disabled = false; if (b.dataset.origText) { b.innerHTML = b.dataset.origText; delete b.dataset.origText; } });
    }
  }

  // Læs fra DOM først, ellers fra _sellFormCache (trin 2-felterne er væk på trin 3)
  function readSellField(id) {
    const dom = document.getElementById(id)?.value;
    const trimmed = dom != null ? String(dom).trim() : '';
    if (trimmed) return trimmed;
    return String(_sellFormCache[id] ?? '').trim();
  }

  // Deaktivér de synlige CTA-knapper (mobil + desktop) mens oprettelsen
  // kører. Returnerer funktionen der låser dem op igen.
  function lockSellCtas() {
    const ctas = document.querySelectorAll('.sell-wizard-cta, .sell-desktop-cta');
    ctas.forEach(b => {
      b.disabled = true;
      b.dataset.origText = b.innerHTML;
      b.innerHTML = '<span class="btn-spinner"></span>Opretter…';
    });
    return () => ctas.forEach(b => {
      b.disabled = false;
      if (b.dataset.origText) {
        b.innerHTML = b.dataset.origText;
        delete b.dataset.origText;
      }
    });
  }

  function showUploadProgress(current, total) {
    const btn = document.getElementById('sell-submit-btn');
    if (btn) btn.textContent = `Uploader ${current}/${total}…`;
  }

  /* Admin-flow: upload billeder først (returnerer URLs), send alt til
     admin-create-bike, der atomisk opretter bike + bike_images med
     service-role (omgår RLS der ellers ville blokere admin-insert).
     Returnerer den nye annonce, eller null efter en fejl-toast. */
  async function createBikeAsDealer(actingAs, bikeData, currentUser) {
    let images = [];
    if (getSelectedFiles().length > 0) {
      images = await uploadImagesNoInsert(currentUser.id, showUploadProgress);
    }
    const { data, error } = await supabase.functions.invoke('admin-create-bike', {
      body: { target_user_id: actingAs.id, bike: bikeData, images },
    });
    if (error || data?.error) {
      // supabase-js skjuler edge function-fejlteksten bag en generisk
      // "Edge Function returned a non-2xx status code" — udtræk den
      // rigtige JSON-fejl fra error.context (Response-objektet) hvis muligt.
      let serverMsg = data?.error;
      if (!serverMsg && error?.context) {
        try {
          const body = await error.context.clone().json();
          serverMsg = body?.error;
        } catch {}
      }
      showToast((serverMsg || error?.message || 'Kunne ikke oprette på vegne af forhandler'), 'fejl');
      console.error('admin-create-bike fejl:', serverMsg || error || data?.error);
      return null;
    }
    // Bevar acting-as-tilstand efter oprettelse — admin opretter ofte
    // flere annoncer i træk for samme forhandler og skal ikke vælge
    // "Opret annonce" igen for hver. Stoppes manuelt via "✕ Stop"-knappen.
    showToast(`Annonce oprettet på vegne af ${actingAs.name}`, 'ok');
    return { id: data.bike_id, ...bikeData };
  }

  // Almindelig oprettelse: insert, derefter billeder. null efter en fejl-toast.
  async function createOwnBike(bikeData) {
    const res = await supabase.from('bikes').insert(bikeData).select().single();
    if (res.error) { showToast(res.error.hint === 'listing_blocked_content' ? res.error.message : 'Noget gik galt – prøv igen', 'fejl'); console.error(res.error); return null; }
    if (getSelectedFiles().length > 0) await uploadImages(res.data.id, showUploadProgress);
    return res.data;
  }

  // Alt der sker når annoncen er gemt.
  function afterBikeCreated(newBike, frameNumber) {
    // Stelnummer (fire-and-forget — annoncen er allerede oprettet).
    // Edge-functionen gemmer KUN de sidste 4 cifre og kasserer resten.
    // Nummeret sendes ikke videre til noget eksternt register.
    if (frameNumber && newBike?.id) {
      supabase.functions.invoke('check-frame-number', {
        body: { bike_id: newBike.id, frame_number: frameNumber },
      }).catch(() => {});
    }

    loadBikes();
    updateFilterCounts();

    // Under 200 kr. holder databasen annoncen tilbage til admin har set den
    // (add_low_price_review.sql). Så må ingen få besked om den endnu.
    if (!newBike?.held_for_review) {
      notifySavedSearches(newBike);
      notifyDealerFollowers(newBike);
    }

    // Tragtens slutpunkt. Ligger efter at annoncen er gemt, så 'complete'
    // kun tælles når der faktisk kom en annonce ud af det.
    _track('complete', { prefilled: _prefilledNow() });
    _funnelDone = true;

    clearSellDraft();
    if (returnToBuyOffer(newBike)) return;
    showListingSuccessModal(newBike);
  }

  async function submitSellPage() {
    // Hård guard: kør ALDRIG to gange samtidigt
    if (_submittingSell) return;
    const currentUser = getCurrentUser();
    if (!currentUser) { showToast('Log ind for at oprette en annonce', 'advarsel'); return; }
    if (blockIfPendingDealer()) return;
    if (_isAcc()) {
      _submittingSell = true;
      try { await _submitAccessoryListing(currentUser); }
      finally { _submittingSell = false; }
      return;
    }
    _submittingSell = true;
    const restore = btnLoading('sell-submit-btn', 'Opretter...');
    const unlockCtas = lockSellCtas();
    try {
      const actingAs = readActingAs();
      const form = readBikeForm(readSellField, {
        colors: Array.isArray(_sellFormCache['sell-colors']) ? _sellFormCache['sell-colors'] : [],
        // Admin på vegne af en forhandler går gennem admin-create-bike, der
        // ikke kender opgraderinger.
        upgrades: actingAs ? [] : _cachedUpgrades(),
        isDealerListing: getCurrentProfile()?.seller_type === 'dealer' || !!actingAs,
      });

      const problem = validateBikeForm(form);
      if (problem) { showToast(problem, 'advarsel'); return; }
      if (!form.model && !confirm('Du har ikke angivet cykel-modellen.\n\nMed model er annoncen lettere at finde for købere, der søger på den.\n\nVil du udgive uden model alligevel?')) {
        return;
      }

      const bikeData = buildBikeRow(form, actingAs ? actingAs.id : currentUser.id);
      const newBike = actingAs
        ? await createBikeAsDealer(actingAs, bikeData, currentUser)
        : await createOwnBike(bikeData);
      if (!newBike) return;

      afterBikeCreated(newBike, form.frameNumber);
    } finally {
      restore();
      unlockCtas();
      _submittingSell = false;
    }
  }

  /* ----------------------------------------------------------
     OPRET ANNONCE SIDE (#/sell)
  ---------------------------------------------------------- */

  // "Hvad vil du sælge?"-vælgeren (/sell). Cykel → renderSellPage(),
  // Tilbehør → renderSellPage('tilbehoer'). Samme wizard, forskellige felter.
  function renderSellChooser() {
    // Kommer sælgeren fra "Tilbyd din cykel" på /opkoeb, er det en cykel.
    if (pendingBuyOffer()) { renderSellPage(); return; }
    const currentUser = getCurrentUser();
    if (!currentUser) {
      openLoginModal();
      showToast('Log ind for at oprette en annonce', 'advarsel');
      navigateTo('/');
      return;
    }
    if (blockIfPendingDealer()) return;
    showDetailView();
    document.body.classList.add('on-sell-page');
    window.scrollTo({ top: 0, behavior: 'auto' });
    document.title = 'Opret annonce – Cykelbørsen';
    updateSEOMeta('Sælg din cykel eller cykeltilbehør gratis på Cykelbørsen. Opret en annonce på under 2 minutter.', '/sell');
    getSelectedFiles().splice(0);
    _sellRenderToken++;

    const BACK = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M15 18l-6-6 6-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    const BIKE = `<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="17" r="4"/><circle cx="19" cy="17" r="4"/><path d="M5 17l5-8h7l2 8M10 9l2.5 8L17 9M10 9l-.5-2.5M8.5 6.5h2.5M17 9l-.5-3h2a1.5 1.5 0 0 1 0 3"/></svg>`;
    const ACC = `<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 9h14l-1 11a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1z"/><path d="M8 9V7a4 4 0 0 1 8 0v2M5 13h14"/></svg>`;
    const CSS = `
      .sell-wizard--chooser{max-width:900px;}
      .sell-wizard--chooser .sell-step-heading,
      .sell-wizard--chooser .sell-step-subtitle{text-align:center;}
      .acc-chooser{display:grid;grid-template-columns:1fr 1fr;gap:var(--space-4);margin-top:var(--space-8);}
      .acc-choice{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:var(--space-3);background:var(--cream);border:1px solid var(--border);border-radius:var(--radius-md);padding:var(--space-12) var(--space-6);cursor:pointer;font-family:var(--font-sans);color:var(--charcoal);transition:border-color .15s;}
      .acc-choice:hover{border-color:var(--forest);}
      .acc-choice:focus-visible{outline:2px solid var(--forest);outline-offset:2px;}
      .acc-choice-ic{display:flex;color:var(--forest);}
      .acc-choice-ic svg{width:40px;height:40px;}
      .acc-choice-title{font-size:var(--text-lg);font-weight:var(--weight-semibold);color:var(--charcoal);}
      .acc-choice-sub{font-size:var(--text-sm);color:var(--muted);line-height:1.5;max-width:28ch;margin:var(--space-1) auto 0;}
      @media(max-width:640px){
        .acc-chooser{grid-template-columns:1fr;gap:var(--space-3);margin-top:var(--space-6);}
        .acc-choice{flex-direction:row;justify-content:flex-start;text-align:left;padding:var(--space-4);gap:var(--space-4);}
        .acc-choice-ic svg{width:32px;height:32px;}
        .acc-choice-sub{margin:var(--space-1) 0 0;}
      }
    `;

    document.getElementById('detail-view').innerHTML = `
      <style>${CSS}</style>
      <div class="sell-wizard sell-wizard--chooser">
        <div class="sell-wizard-top">
          <button class="sell-wizard-back-btn" onclick="navigateTo('/')" aria-label="Tilbage">${BACK}</button>
          <div style="width:40px"></div>
        </div>
        <div class="sell-wizard-body">
          <h1 class="sell-step-heading">Hvad vil du sælge?</h1>
          <p class="sell-step-subtitle">Vælg kategori, så tilpasser vi formularen.</p>
          ${draftChooserHTML()}
          <div class="acc-chooser">
            <button class="acc-choice" onclick="renderSellPage()">
              <div class="acc-choice-ic">${BIKE}</div>
              <div><div class="acc-choice-title">Cykel</div>
              <div class="acc-choice-sub">Racer, mountainbike, el-cykel, citybike m.m.</div></div>
            </button>
            <button class="acc-choice" onclick="renderSellPage('tilbehoer')">
              <div class="acc-choice-ic">${ACC}</div>
              <div><div class="acc-choice-title">Tilbehør &amp; udstyr</div>
              <div class="acc-choice-sub">Hjelm, lygter, lås, computer, tasker m.m.</div></div>
            </button>
          </div>
        </div>
      </div>`;
  }

  // Påbegyndt cykelannonce: vis den over kategorivalget, så man ikke skal
  // vide at "Cykel" fører tilbage til kladden.
  function draftChooserHTML() {
    if (_isActingAs()) return '';
    const draft = readDraftFields(getCurrentUser()?.id);
    if (!draft) return '';
    const title = [draft['sell-brand'], draft['sell-model']].filter(Boolean).join(' ') || 'Cykel uden titel';
    return `
      <div class="sell-draft-notice sell-draft-notice--chooser">
        <span>Du har en annonce i gang: <strong>${esc(title)}</strong>, gemt ${esc(draftAgeText(draft._savedAt))}.</span>
        <button type="button" class="btn-primary" onclick="renderSellPage()">Fortsæt</button>
      </div>`;
  }

  function renderSellPage(category) {
    const currentUser = getCurrentUser();
    if (!currentUser) {
      openLoginModal();
      showToast('Log ind for at oprette en annonce', 'advarsel');
      navigateTo('/');
      return;
    }
    if (blockIfPendingDealer()) return;
    _sellCategory = (category === 'tilbehoer') ? 'tilbehoer' : 'cykel';
    showDetailView();
    document.body.classList.add('on-sell-page');
    window.scrollTo({ top: 0, behavior: 'auto' });
    document.title = _isAcc() ? 'Sælg tilbehør – Cykelbørsen' : 'Opret annonce – Cykelbørsen';
    updateSEOMeta(
      _isAcc()
        ? 'Sælg brugt cykeltilbehør og -udstyr gratis på Cykelbørsen.'
        : 'Sælg din brugte cykel gratis på Cykelbørsen.',
      '/sell');
    getSelectedFiles().splice(0);
    _sellRenderToken++;
    _sellStep = 1;
    _aiApplied = false;
    _aiAutoFired = false;
    _aiRunning = false;
    _aiState = 'idle';
    _aiFilledValues = {};
    _aiSuggestionPending = null;
    _importApplied = false;
    _importHost = null;
    _sellFormCache = {};

    /* Nyt tragt-forsøg. Placeret her, hvor al anden flow-state nulstilles, så
       en bruger der opretter to annoncer i træk tæller som to forsøg og ikke
       som ét langt. */
    if (!_funnelOff()) {
      if (_funnelDone || Date.now() - _funnelStartedAt > FUNNEL_RESTART_MS) {
        startSellFlow();
        _funnelStartedAt = Date.now();
        _funnelDone = false;
      }
      _track('start');
    }

    // Banner når admin opretter på vegne af forhandler (acting-as-mode)
    let actingAs = null;
    try {
      const raw = sessionStorage.getItem('_adminActingAs');
      if (raw) actingAs = JSON.parse(raw);
    } catch {}

    // Forhåndsudfyld by — fra FORHANDLERENS profil i acting-as-tilstand
    // (annoncen tilhører forhandleren, så admins egen by er forkert),
    // ellers fra brugerens egen profil. Kan altid overskrives i feltet.
    if (actingAs) {
      _sellFormCache['sell-city'] = actingAs.city || '';
    } else {
      const _profile = getCurrentProfile();
      if (_profile?.city) {
        _sellFormCache['sell-city'] = _profile.city;
      }
    }
    const actingAsBanner = actingAs ? `
      <div class="sell-acting-as-banner">
        <div class="sell-acting-as-content">
          <span class="sell-acting-as-icon">${iconWrench(16)}</span>
          <div>
            <div class="sell-acting-as-title">Du opretter annonce på vegne af <strong>${esc(actingAs.name)}</strong></div>
            <div class="sell-acting-as-sub">Annoncen tilhører forhandleren, ikke dig. Du kan ikke svare på beskeder eller redigere bagefter.</div>
          </div>
          <button class="sell-acting-as-stop" onclick="stopActingAsDealer()" title="Stop acting-as-tilstand">✕ Stop</button>
        </div>
      </div>
    ` : '';

    const offer = !_isAcc() && !actingAs ? pendingBuyOffer() : null;
    const offerBanner = offer ? `
      <div class="sell-offer-banner">
        <p>Når annoncen er oprettet, sendes den til <strong>${esc(offer.dealer || 'forhandleren')}</strong> med din besked. Annoncen ligger også til salg for alle andre.</p>
        <button type="button" class="br-link-btn" onclick="try{sessionStorage.removeItem('buy_offer_return')}catch(e){};this.closest('.sell-offer-banner').remove()">Send den ikke</button>
      </div>` : '';

    document.getElementById('detail-view').innerHTML = `
      <div class="sell-wizard">
        ${actingAsBanner}
        ${offerBanner}
        <div class="sell-wizard-top">
          <button class="sell-wizard-back-btn" onclick="backSell()">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M15 18l-6-6 6-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div style="width:40px"></div>
        </div>

        <div class="sell-wizard-desktop-header">
          <!-- Kun én stor overskrift pr. trin (16. nov.): sidens navn står som
               lille linje sammen med trinnet, og trinnets egen h1 er overskriften. -->
          <div id="sell-desktop-step-label" class="sell-wizard-step-label">${_sellPageName()} · Trin 1 af 3</div>
        </div>

        <div class="sell-wizard-layout">
          <div class="sell-wizard-main">
            <div id="sell-wizard-progress" class="sell-wizard-progress"></div>
            <div id="sell-step-body" class="sell-wizard-body"></div>
            <div id="sell-desktop-footer" class="sell-wizard-desktop-footer"></div>
          </div>

          <aside id="sell-desktop-preview" class="sell-wizard-desktop-preview"></aside>
        </div>

        <div id="sell-wizard-footer" class="sell-wizard-footer"></div>
      </div>
    `;

    setSellStep(1);
    restoreSellDraft();
  }

  function _sellPageName() {
    return _isAcc() ? 'Sæt dit tilbehør til salg' : 'Sæt din cykel til salg';
  }

  function renderSellProgressHTML(step) {
    const steps = [
      { n: 1, label: 'Billeder' },
      { n: 2, label: _isAcc() ? 'Om tilbehøret' : 'Om cyklen' },
      { n: 3, label: 'Publicer' },
    ];
    return `<div class="sell-progress-row">${steps.map((s, i) => {
      const done = step > s.n;
      const active = step === s.n;
      const dotClass = active ? 'active' : done ? 'done' : 'pending';
      const labelClass = active ? 'active' : done ? '' : 'pending';
      const connector = i < steps.length - 1
        ? `<div class="sell-progress-line" style="background:${done ? 'var(--forest)' : 'var(--border)'}"></div>`
        : '';
      return `
        <button class="sell-progress-step" ${done ? `onclick="setSellStep(${s.n})" style="cursor:pointer"` : 'style="cursor:default"'}>
          <div class="sell-progress-dot ${dotClass}">${done ? '✓' : s.n}</div>
          <span class="sell-progress-label ${labelClass}">${s.label}</span>
        </button>${connector}`;
    }).join('')}</div>`;
  }

  function renderSellStep1HTML() {
    // På en telefon kan man ikke trække billeder; man trykker og får valget
    // mellem kamera og bibliotek.
    const touch = !!window.matchMedia?.('(hover: none) and (pointer: coarse)').matches;
    return `
      <h1 class="sell-step-heading">Start med billeder</h1>
      <p class="sell-step-subtitle">${_isAcc()
        ? 'Gode billeder sælger bedre. Tilføj mindst ét, gerne fra flere vinkler.'
        : 'Læg billederne ind, så udfylder vi resten for dig.'}</p>

      <div class="sell-drop-zone" id="sell-drop-zone" onclick="document.getElementById('sell-file-input').click()"
        ondragover="event.preventDefault();this.classList.add('dragover')"
        ondragleave="this.classList.remove('dragover')"
        ondrop="event.preventDefault();this.classList.remove('dragover');previewSellImages({files:event.dataTransfer.files})">
        <div class="sell-drop-icon">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none"><path d="M12 16V4m0 0l-4 4m4-4l4 4M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </div>
        <div class="sell-drop-title">${touch ? 'Tryk for at tage eller vælge billeder' : 'Træk billeder hertil'}</div>
        ${touch ? '' : '<div class="sell-drop-sub">eller klik for at vælge billeder</div>'}
        <div class="sell-drop-badge">Op til 8 billeder</div>
      </div>
      <p id="sell-img-busy" class="sell-img-busy" role="status" aria-live="polite" hidden>Gør billederne klar…</p>
      <input type="file" id="sell-file-input" accept="image/*" multiple style="display:none" onchange="previewSellImages(this)">

      ${_isAcc() || _importApplied ? '' : `
      <p class="sell-ai-notice">Vi udfylder felterne ud fra dine billeder. Tjek bagefter, at de passer.</p>`}

      ${_isAcc() ? '' : `
      <div class="sell-import-link">
        <div class="sell-import-title">Har du din annonce på DBA?</div>
        <div class="sell-import-sub">Indsæt linket, så henter vi billede, tekst og pris.</div>
        <div class="sell-import-row">
          <input type="url" id="sell-import-url" inputmode="url" autocomplete="off"
            placeholder="Indsæt link til din DBA-annonce"
            onkeydown="if(event.key==='Enter'){event.preventDefault();importSellFromLink()}">
          <button type="button" id="sell-import-btn" class="btn-secondary" onclick="importSellFromLink()">Hent annonce</button>
        </div>
        <div id="sell-import-status" class="ai-suggest-status"></div>
        <div class="sell-import-note">
          Ved at hente bekræfter du, at annoncen er din egen, og at vi må hente indholdet på dine vegne.
        </div>
      </div>`}

      <div id="ai-suggest-wrap" style="display:${!_isAcc() && getSelectedFiles().length > 0 ? 'block' : 'none'}">
        ${renderAiStatusHTML(currentAiState())}
      </div>

      ${getSelectedFiles().length > 0 ? `
        <div class="sell-photo-grid-header">
          <div class="sell-photo-grid-title">Dine billeder <span class="sell-photo-count">· ${getSelectedFiles().length}/8</span></div>
          <div class="sell-photo-hint">Tryk ★ for primær</div>
        </div>` : ''}
      <div id="sell-preview-grid" class="img-preview-grid sell-preview-grid-new"></div>
      <p class="img-upload-hint" id="sell-img-hint" style="display:none"></p>
    `;
  }

  function renderSellStep2HTML() {
    const currentProfile = getCurrentProfile();
    let _actingAs = null;
    try { _actingAs = JSON.parse(sessionStorage.getItem('_adminActingAs') || 'null'); } catch {}
    const isDealer = currentProfile?.seller_type === 'dealer' || !!_actingAs;
    // Fremhæv forudfyldte felter uanset om værdierne kom fra AI-billedanalyse
    // eller fra en hentet annonce-tekst — for brugeren er signalet det samme:
    // "det her har vi udfyldt, tjek det".
    const ai = _aiApplied || _importApplied;
    const c = _sellFormCache;
    const aiClass = ai ? ' ai-field' : '';

    const opt = (val, list) => list.map(o => `<option${o === val ? ' selected' : ''}>${o}</option>`).join('');

    // ── TILBEHØR: let feltsæt (samme .sell-field-styling, ingen cykel-specs) ──
    if (_isAcc()) {
      return `
      <h1 class="sell-step-heading">Om tilbehøret</h1>
      <p class="sell-step-subtitle">Jo mere præcist, jo bedre bud.</p>

      <div class="sell-field">
        <label>Titel <span class="req">*</span></label>
        <input type="text" id="sell-model" placeholder="f.eks. Giro Aether MIPS cykelhjelm, str. M" value="${esc(c['sell-model'] || '')}" maxlength="80">
      </div>

      <div class="sell-form-grid-2">
        <div class="sell-field">
          <label>Kategori <span class="req">*</span></label>
          <select id="sell-type">
            <option value="">Vælg kategori</option>
            ${opt(c['sell-type'] || '', ACC_TYPES)}
          </select>
        </div>
        <div class="sell-field">
          <label>Mærke <span class="optional-hint">(valgfrit)</span></label>
          <input type="text" id="sell-brand" placeholder="f.eks. Giro" value="${esc(c['sell-brand'] || '')}" maxlength="60">
        </div>
      </div>

      <div class="sell-form-grid-2">
        <div class="sell-field">
          <label style="display:flex;align-items:center;gap:6px;">Stand <span class="req">*</span>
            <button class="wheel-info-btn" onclick="toggleSellConditionInfo()" aria-label="Hvad betyder stand?" type="button" style="margin-left:4px;">?</button>
          </label>
          <select id="sell-condition" onchange="updateConditionGuide('sell-condition','cg-sell')">
            <option value="">Vælg stand</option>
            ${opt(c['sell-condition'] || '', ['Ny','Som ny','God stand','Brugt'])}
          </select>
          <div class="condition-guide condition-guide--form" id="cg-sell" style="display:none">
            <div class="cg-row" data-cond="Ny"><span class="cg-badge cg-ny">Ny</span><div class="cg-text"><span class="cg-main">Ubrugt, stadig i original emballage</span></div></div>
            <div class="cg-row" data-cond="Som ny"><span class="cg-badge cg-somny">Som ny</span><div class="cg-text"><span class="cg-main">Brugt meget lidt, ingen synlige ridser</span></div></div>
            <div class="cg-row" data-cond="God stand"><span class="cg-badge cg-god">God stand</span><div class="cg-text"><span class="cg-main">Normale brugsspor, fungerer fejlfrit</span></div></div>
            <div class="cg-row" data-cond="Brugt"><span class="cg-badge cg-brugt">Brugt</span><div class="cg-text"><span class="cg-main">Tydelige brugsspor, muligvis slid</span></div></div>
          </div>
        </div>
        <div class="sell-field">
          <label>Pris <span class="req">*</span> <span class="hint">inkl. moms</span></label>
          <div class="suffix-wrap">
            <input type="number" id="sell-price" placeholder="0" min="1" max="9999999" step="1" value="${c['sell-giveaway'] === '1' ? '' : (c['sell-price'] || '')}" onwheel="this.blur()"${c['sell-giveaway'] === '1' ? ' disabled' : ''}>
            <span class="suffix">kr.</span>
          </div>
          ${giveawayToggleHtml(c, isDealer)}
        </div>
      </div>
      `;
    }

    return `
      <h1 class="sell-step-heading">Om cyklen</h1>
      <p class="sell-step-subtitle">${ai ? 'Vi har udfyldt det vi kunne. Gennemgå og ret hvis nødvendigt.' : 'Jo mere præcist, jo bedre bud.'}</p>

      <div class="sell-form-grid-2">
        <div class="sell-field">
          <label>Mærke <span class="req">*</span></label>
          <div class="brand-autocomplete-wrap">
            <input type="text" id="sell-brand" placeholder="Trek" value="${esc(c['sell-brand'] || '')}" class="${aiClass}" oninput="brandAutocomplete(this, 'sell-brand-list')" autocomplete="off" maxlength="60">
            <div id="sell-brand-list" class="brand-autocomplete-list" style="display:none"></div>
          </div>
        </div>
        <div class="sell-field">
          <label>Model <span class="optional-hint">(anbefales)</span></label>
          <input type="text" id="sell-model" placeholder="FX 3 Disc" value="${esc(c['sell-model'] || '')}" class="${aiClass}" maxlength="60">
        </div>
      </div>

      <div class="sell-field">
        <label>Cykeltype <span class="req">*</span></label>
        <select id="sell-type">
          <option value="">Vælg type</option>
          ${opt(c['sell-type'] || '', ['Racercykel','Mountainbike','Citybike','El-cykel','Ladcykel','Børnecykel','Gravel','Senior cykel'])}
        </select>
      </div>

      <div class="sell-form-grid-2">
        <div class="sell-field">
          <label>Stelstørrelse</label>
          <select id="sell-size">
            <option value="">Vælg</option>
            ${opt(c['sell-size'] || '', ['XS (44–47 cm)','S (48–51 cm)','M (52–55 cm)','L (56–58 cm)','XL (59+ cm)'])}
          </select>
          <div class="size-cm-row">
            <input type="number" id="sell-size-cm" placeholder="f.eks. 54" min="30" max="85" value="${c['sell-size-cm'] || ''}" onwheel="this.blur()">
            <span class="size-cm-unit">cm <span class="size-cm-hint">– valgfri præcis størrelse</span></span>
          </div>
        </div>
        <div class="sell-field">
          <label>Hjulstørrelse</label>
          <select id="sell-wheel-size">
            <option value="">Vælg</option>
            ${opt(c['sell-wheel-size'] || '', ['12"','14"','16"','18"','20"','24"','26"','27.5" / 650b','28"','29"'])}
          </select>
        </div>
        <div class="sell-field">
          <label>Årgang</label>
          <input type="number" id="sell-year" placeholder="2021" min="1950" max="2030" value="${c['sell-year'] || ''}" onwheel="this.blur()">
        </div>
        <div class="sell-field">
          <label style="display:flex;align-items:center;gap:6px;">Stand <span class="req">*</span>
            <button class="wheel-info-btn" onclick="toggleSellConditionInfo()" aria-label="Hvad betyder stand?" type="button" style="margin-left:4px;">?</button>
          </label>
          <select id="sell-condition" class="${aiClass}" onchange="updateConditionGuide('sell-condition','cg-sell')">
            <option value="">Vælg stand</option>
            ${opt(c['sell-condition'] || '', ['Ny','Som ny','God stand','Brugt'])}
          </select>
          <div class="condition-guide condition-guide--form" id="cg-sell" style="display:none">
            <div class="cg-row" data-cond="Ny"><span class="cg-badge cg-ny">Ny</span><div class="cg-text"><span class="cg-main">Ubrugt, stadig i original emballage</span></div></div>
            <div class="cg-row" data-cond="Som ny"><span class="cg-badge cg-somny">Som ny</span><div class="cg-text"><span class="cg-main">Brugt meget lidt, ingen synlige ridser</span><span class="cg-sub">Typisk under 1 sæson</span></div></div>
            <div class="cg-row" data-cond="God stand"><span class="cg-badge cg-god">God stand</span><div class="cg-text"><span class="cg-main">Normale brugsspor, fungerer fejlfrit</span><span class="cg-sub">Kan have mindre ridser</span></div></div>
            <div class="cg-row" data-cond="Brugt"><span class="cg-badge cg-brugt">Brugt</span><div class="cg-text"><span class="cg-main">Tydelige brugsspor, muligvis slid</span><span class="cg-sub">Tjek beskrivelsen nøje</span></div></div>
          </div>
        </div>
      </div>

      <div class="sell-field">
        <label>Farve(r) <span class="hint">(vælg én eller flere)</span></label>
        <div class="color-swatch-grid" id="sell-color-grid"></div>
      </div>

      <div class="sell-form-grid-2 sell-grid-align">
        <div class="sell-field">
          <label>Geartype <span class="hint">(indvendig = navgear, udvendig = kædeskifter)</span></label>
          <select id="sell-geartype">
            <option value="">Vælg</option>
            <option value="Indvendig"${c['sell-geartype'] === 'Indvendig' ? ' selected' : ''}>Indvendig gear</option>
            <option value="Udvendig"${c['sell-geartype'] === 'Udvendig' ? ' selected' : ''}>Udvendig gear</option>
          </select>
        </div>
        <div class="sell-field">
          <label>Indstigning <span class="hint">&nbsp;</span></label>
          <select id="sell-step-type">
            <option value="">Vælg</option>
            <option value="Lav indstigning"${c['sell-step-type'] === 'Lav indstigning' ? ' selected' : ''}>Lav indstigning</option>
            <option value="Høj indstigning"${c['sell-step-type'] === 'Høj indstigning' ? ' selected' : ''}>Høj indstigning</option>
          </select>
        </div>
      </div>

      <div class="sell-field">
        <label>Pris <span class="req">*</span> <span class="hint">inkl. moms</span></label>
        <div class="suffix-wrap">
          <input type="number" id="sell-price" placeholder="4.500" min="1" max="9999999" step="1" value="${c['sell-giveaway'] === '1' ? '' : (c['sell-price'] || '')}" onwheel="this.blur()"${c['sell-giveaway'] === '1' ? ' disabled' : ''}>
          <span class="suffix">kr.</span>
        </div>
        ${giveawayToggleHtml(c, isDealer)}
        <a href="/vurder-min-cykel/" onclick="event.preventDefault();openValuationModal()" class="sell-valuation-link">Ikke sikker på pris? Få gratis vurdering</a>
        <p id="sell-upgrades-nudge" class="sell-upgrades-nudge"${UPGRADE_PROMINENT_TYPES.includes(c['sell-type']) && !_isActingAs() ? '' : ' hidden'}>Har du skiftet dele siden købet? I næste trin kan du skrive dem op med priser, så køberen kan se hvad prisen dækker over.</p>
      </div>

      ${isDealer ? `
      <div class="sell-field">
        <label>Før-pris <span class="hint">(valgfri, vejl. udsalgspris; vises som rabat hvis højere end prisen)</span></label>
        <div class="suffix-wrap">
          <input type="number" id="sell-original-price" placeholder="f.eks. 5.999" min="1" max="9999999" step="1" value="${c['sell-original-price'] || ''}" onwheel="this.blur()">
          <span class="suffix">kr.</span>
        </div>
      </div>
      <div class="sell-field">
        <label>Garanti <span class="hint">(valgfrit)</span></label>
        <input type="text" id="sell-warranty" placeholder="f.eks. 2 års garanti" value="${esc(c['sell-warranty'] || '')}">
      </div>
      <div class="sell-field">
        <label>Link til din webshop <span class="hint">(valgfrit, skjuler bud-knap så købere går direkte til din side)</span></label>
        <input type="url" id="sell-external-url" placeholder="https://din-webshop.dk/cykler/..." value="${esc(c['sell-external-url'] || '')}">
      </div>` : ''}

      <div class="sell-field sell-field--frame">
        <label>Stelnummer <span class="hint">anbefalet</span></label>
        <p class="sell-frame-why">
          Når I mødes, kan køberen læse nummeret på stellet og slå det op i
          politiets register. Annoncen får et mærke og viser de sidste 4 cifre,
          så køberen kan se, at det er samme cykel.
        </p>
        <input type="text" id="sell-frame-number" placeholder="f.eks. WBK1234567" value="${esc(c['sell-frame-number'] || '')}" maxlength="50" autocomplete="off" oninput="checkFrameNumberFormat(this)">
        <div id="sell-frame-warn" class="sell-frame-warn" hidden></div>
        <!-- Teksten SKAL ligge i ét <span>: .sell-frame-privacy er display:flex,
             så løse tekstnoder og <strong> ville hver blive sin egen flex-item
             og brække sætningen op i smalle kolonner. -->
        <div class="sell-frame-privacy">
          ${iconShield()}<span>Vi gemmer kun de sidste 4 cifre, aldrig hele nummeret.</span>
        </div>
      </div>

      <button type="button" id="sell-advanced-toggle" class="sell-advanced-toggle" onclick="toggleAdvancedSpecs()" aria-expanded="false">
        <span class="sell-advanced-icon">▸</span>
        <span class="sell-advanced-label" id="sell-advanced-label">Tekniske detaljer <span class="hint">(stærkt anbefalet for racere, MTB, gravel og el-cykler; købere filtrerer på dem)</span></span>
      </button>

      <div id="sell-advanced-section" class="sell-advanced-section" style="display:none;">
        <div class="sell-form-grid-2">
          <div class="sell-field" data-perf-only>
            <label>Stelmaterial</label>
            <select id="sell-frame-material">
              <option value="">Vælg</option>
              ${opt(c['sell-frame-material'] || '', ['Carbon','Aluminium','Stål','Titanium'])}
            </select>
          </div>
          <div class="sell-field">
            <label>Bremsetype</label>
            <select id="sell-brake-type">
              <option value="">Vælg</option>
              ${opt(c['sell-brake-type'] || '', ['Skivebremser hydrauliske','Skivebremser mekaniske','Fælgbremser','Rullebremser'])}
            </select>
          </div>
        </div>

        <div class="sell-field" data-suspension-only>
          <label>Affjedring <span class="hint">(hardtail = kun forgaffel, fully = for + bag)</span></label>
          <select id="sell-suspension">
            <option value="">Vælg</option>
            ${opt(c['sell-suspension'] || '', _SUSPENSION_OPTS)}
          </select>
        </div>

        <div class="sell-form-grid-2">
          <div class="sell-field" data-perf-only>
            <label>Komponentgruppe <span class="hint">(fx Shimano 105)</span></label>
            <input type="text" id="sell-groupset" list="sell-groupset-list" placeholder="Shimano 105" value="${esc(c['sell-groupset'] || '')}" autocomplete="off">
            <datalist id="sell-groupset-list">
              ${_GROUPSETS_HINT.map(g => `<option value="${esc(g)}">`).join('')}
            </datalist>
          </div>
          <div class="sell-field" data-perf-only>
            <label>Gear-skifte</label>
            <select id="sell-electronic-shifting">
              <option value="">Vælg</option>
              <option value="false" ${c['sell-electronic-shifting'] === 'false' ? 'selected' : ''}>Mekanisk</option>
              <option value="true" ${c['sell-electronic-shifting'] === 'true' ? 'selected' : ''}>Elektronisk (Di2/eTap/AXS)</option>
            </select>
          </div>
        </div>

        <div class="sell-field">
          <label>Vægt <span class="hint">(kg, fx 8.2)</span></label>
          <div class="suffix-wrap">
            <input type="number" id="sell-weight-kg" placeholder="8.2" min="2" max="50" step="0.1" value="${c['sell-weight-kg'] || ''}" onwheel="this.blur()">
            <span class="suffix">kg</span>
          </div>
        </div>

        <div class="sell-form-grid-2" data-ebike-only>
          <div class="sell-field">
            <label>Motor <span class="hint">(fx Bosch Performance Line CX)</span></label>
            <input type="text" id="sell-motor" list="sell-motor-list" placeholder="Bosch / Shimano / Promovec…" value="${esc(c['sell-motor'] || '')}" autocomplete="off">
            <datalist id="sell-motor-list">
              ${_MOTORS_HINT.map(m => `<option value="${esc(m)}">`).join('')}
            </datalist>
          </div>
          <div class="sell-field">
            <label>Motor-placering</label>
            <select id="sell-motor-position">
              <option value="">Vælg</option>
              ${opt(c['sell-motor-position'] || '', ['Midtermotor','Forhjulsmotor','Baghjulsmotor'])}
            </select>
          </div>
        </div>
        <div class="sell-field" data-ebike-only>
          <label>Batteri <span class="hint">(Wh, fx 500)</span></label>
          <div class="suffix-wrap">
            <input type="number" id="sell-battery-wh" placeholder="500" min="100" max="2000" step="1" value="${c['sell-battery-wh'] || ''}" onwheel="this.blur()">
            <span class="suffix">Wh</span>
          </div>
        </div>
      </div>
    `;
  }

  function renderSellStep3HTML() {
    const c = _sellFormCache;
    // Ingen separat oversigt: forhåndsvisningen er den samme som i højre
    // kolonne på desktop (og vises her under felterne på mobil).

    // ── TILBEHØR: samme trin-3-layout, men beskrivelse er valgfri ──
    if (_isAcc()) {
      return `
      <h1 class="sell-step-heading">Tjek og opret</h1>
      <p class="sell-step-subtitle">Beskriv tilbehøret med dine egne ord.</p>

      <div class="sell-field">
        <label>Beskrivelse <span class="optional-hint">(anbefales)</span></label>
        <textarea id="sell-desc" placeholder="Stand, størrelse, alder, evt. fejl. Jo mere præcist, jo bedre." rows="5" maxlength="2000">${esc(c['sell-desc'] || '')}</textarea>
      </div>

      <div class="sell-field">
        <label>By <span class="req">*</span></label>
        <div class="suffix-wrap">
          <span class="suffix" style="left:12px;right:auto">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M12 22s7-7.5 7-13a7 7 0 10-14 0c0 5.5 7 13 7 13z" stroke="currentColor" stroke-width="1.6"/><circle cx="12" cy="9" r="2.5" stroke="currentColor" stroke-width="1.6"/></svg>
          </span>
          <input type="text" id="sell-city" placeholder="København" value="${esc(c['sell-city'] || '')}" style="padding-left:34px">
        </div>
      </div>

      <div id="sell-step3-preview" class="sell-step3-preview">${renderSellDesktopPreviewHTML()}</div>

      <p class="sell-disclaimer" style="margin-top:16px;text-align:center">
        Ved oprettelse accepterer du vores <span onclick="showSellTermsModal()" class="sell-terms-link">vilkår og betingelser</span>.
      </p>
      <button id="sell-submit-btn" style="display:none"></button>
      `;
    }

    return `
      <h1 class="sell-step-heading">Tjek og opret</h1>
      <p class="sell-step-subtitle">Beskriv cyklen med dine egne ord.</p>

      ${_isActingAs() ? '' : '<div id="sell-upgrades-editor" class="sell-field upg-editor"></div>'}

      <div class="sell-field">
        <label>Beskrivelse <span class="req">*</span> <span class="hint">min. 10 tegn</span></label>
        <textarea id="sell-desc" placeholder="Fortæl om cyklens stand, udstyr, historik, hvorfor du sælger…" rows="5" maxlength="2000">${esc(c['sell-desc'] || '')}</textarea>
      </div>

      <div class="sell-field">
        <label>By <span class="req">*</span></label>
        <div class="suffix-wrap">
          <span class="suffix" style="left:12px;right:auto">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M12 22s7-7.5 7-13a7 7 0 10-14 0c0 5.5 7 13 7 13z" stroke="currentColor" stroke-width="1.6"/><circle cx="12" cy="9" r="2.5" stroke="currentColor" stroke-width="1.6"/></svg>
          </span>
          <input type="text" id="sell-city" placeholder="København" value="${esc(c['sell-city'] || '')}" style="padding-left:34px">
        </div>
      </div>

      <div id="sell-step3-preview" class="sell-step3-preview">${renderSellDesktopPreviewHTML()}</div>

      <p class="sell-disclaimer" style="margin-top:16px;text-align:center">
        Ved oprettelse accepterer du vores <span onclick="showSellTermsModal()" class="sell-terms-link">vilkår og betingelser</span>.
      </p>
      <button id="sell-submit-btn" style="display:none"></button>
    `;
  }

  function sellStepLabels() {
    return { 1: _isAcc() ? 'Fortsæt til om tilbehøret' : 'Fortsæt til om cyklen', 2: 'Fortsæt til publicer', 3: 'Opret annonce' };
  }

  function renderSellFooterHTML(step, canContinue) {
    const labels = sellStepLabels();
    // Altid aktiv: mangler der noget, viser advanceSell() det ved feltet.
    const cls = 'enabled';
    const dis = '';
    return `<button class="sell-wizard-cta ${cls}" data-step="${step}" onclick="advanceSell()" ${dis}>
      ${labels[step]}
      ${step < 3 ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" style="transform:rotate(-90deg)"><path d="M6 9l6 6 6-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>` : ''}
    </button>`;
  }

  function renderSellDesktopPreviewHTML() {
    const currentProfile = getCurrentProfile();
    let _actingAs = null;
    try { _actingAs = JSON.parse(sessionStorage.getItem('_adminActingAs') || 'null'); } catch {}
    const c = _sellFormCache;
    const brand = c['sell-brand'] || '';
    const model = c['sell-model'] || '';
    const type  = c['sell-type'] || '';
    const size  = c['sell-size'] || '';
    const year  = c['sell-year'] || '';
    const cond  = c['sell-condition'] || '';
    const price = c['sell-price'] || '';
    const giveaway = c['sell-giveaway'] === '1';
    const city  = c['sell-city'] || '';

    const _sf2 = getSelectedFiles();
    const primaryImg = _sf2.find(f => f.isPrimary) || _sf2[0];
    const heroHTML = primaryImg
      ? `<img src="${primaryImg.url}" alt="" class="sell-desktop-preview-img">`
      : `<div class="sell-desktop-preview-placeholder">Billede vises her</div>`;

    const condBadge = cond
      ? `<div class="sell-desktop-preview-badge condition-tag ${conditionTagClass(cond)}">${esc(cond)}</div>`
      : '';

    const title = [brand, model].filter(Boolean).join(' ') || (_isAcc() ? 'Dit tilbehør' : 'Din cykel');
    const meta  = _isAcc()
      ? (type || 'Kategori')
      : ([type, size, year].filter(Boolean).join(' · ') || 'Type · Størrelse · Årgang');

    const thumbs = _sf2.length > 1
      ? `<div class="sell-desktop-preview-thumbs">
          ${_sf2.slice(0, 4).map(f => `
            <div class="sell-desktop-preview-thumb ${f.isPrimary ? 'primary' : ''}">
              <img src="${f.url}" alt="">
            </div>`).join('')}
         </div>`
      : '';

    // Samme regel som det rigtige annoncekort (cardSellerLine): butiksnavnet
    // kun for forhandlere. En privat profil med et gammelt shop_name viste
    // ellers butiksnavnet her, mens annoncen bagefter viser personens navn.
    const isDealerOwner = (currentProfile?.seller_type || 'private') === 'dealer';
    const ownerName = _actingAs?.name
      || (isDealerOwner ? (currentProfile?.shop_name || currentProfile?.name) : currentProfile?.name)
      || 'Sælger';

    return `
      <div class="sell-desktop-preview-label">Sådan ser annoncen ud</div>
      <div class="sell-desktop-preview-card">
        <div class="sell-desktop-preview-hero">
          ${heroHTML}
          ${condBadge}
        </div>
        <div class="sell-desktop-preview-body">
          <div class="sell-desktop-preview-topline">
            <div class="sell-desktop-preview-title">${esc(title)}</div>
            <div class="sell-desktop-preview-price">${giveaway ? 'Gives væk' : (price ? Number(price).toLocaleString('da-DK') + ' kr.' : '— kr.')}</div>
          </div>
          <div class="sell-desktop-preview-meta">${esc(meta)}</div>
          <div class="sell-desktop-preview-foot">
            <span class="sell-desktop-preview-owner">${esc(ownerName)}</span>
            <span class="sell-desktop-preview-city">${esc(city || 'By')}</span>
          </div>
        </div>
      </div>
      ${thumbs}
    `;
  }

  function renderSellDesktopFooterHTML(step, canContinue) {
    const labels = sellStepLabels();
    // Altid aktiv: mangler der noget, viser advanceSell() det ved feltet.
    const cls = 'enabled';
    const dis = '';
    // Ingen Tilbage på trin 1: der er intet at gå tilbage til, og en grå,
    // deaktiveret knap er bare støj ved siden af Fortsæt.
    return `
      ${step > 1 ? `<button class="sell-desktop-back" onclick="backSell()">Tilbage</button>` : ''}
      <button class="sell-desktop-cta ${cls}" data-step="${step}" onclick="advanceSell()" ${dis}>
        ${labels[step]}
        ${step < 3 ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" style="transform:rotate(-90deg)"><path d="M6 9l6 6 6-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>` : ''}
      </button>
    `;
  }

  /* Felter der mangler på det aktuelle trin, som [{ id, msg }]. Knappen er
     altid aktiv (en grå knap fortæller ikke HVAD der mangler); i stedet viser
     advanceSell() fejlen ved selve feltet. */
  function missingSellFields() {
    const val = (id) => (document.getElementById(id)?.value || '').trim();
    const giveaway = val('sell-giveaway') === '1';
    const miss = [];
    if (_sellStep === 1) {
      if (getSelectedFiles().length === 0) miss.push({ id: 'sell-drop-zone', msg: 'Tilføj mindst ét billede.' });
    } else if (_sellStep === 2) {
      if (_isAcc()) {
        if (!val('sell-model')) miss.push({ id: 'sell-model', msg: 'Skriv en titel.' });
        if (!val('sell-type'))  miss.push({ id: 'sell-type', msg: 'Vælg en kategori.' });
      } else {
        if (!val('sell-brand')) miss.push({ id: 'sell-brand', msg: 'Skriv mærket.' });
        if (!val('sell-type'))  miss.push({ id: 'sell-type', msg: 'Vælg en type.' });
      }
      if (!val('sell-condition')) miss.push({ id: 'sell-condition', msg: 'Vælg stand.' });
      if (!giveaway && !val('sell-price')) miss.push({ id: 'sell-price', msg: 'Skriv en pris.' });
    } else if (_sellStep === 3) {
      if (!_isAcc() && val('sell-desc').length < 10) miss.push({ id: 'sell-desc', msg: 'Skriv lidt om cyklen, mindst 10 tegn.' });
      if (!val('sell-city')) miss.push({ id: 'sell-city', msg: _isAcc() ? 'Skriv hvilken by tilbehøret står i.' : 'Skriv hvilken by cyklen står i.' });
    }
    return miss;
  }

  function canAdvanceSell() {
    return missingSellFields().length === 0;
  }

  function clearSellFieldError(el) {
    const field = el?.closest('.sell-field') || el;
    if (!field) return;
    field.classList.remove('has-error');
    const err = field === el ? el.nextElementSibling : field.querySelector('.sell-field-error');
    if (err?.classList.contains('sell-field-error')) err.remove();
  }

  function showSellFieldErrors(miss) {
    document.querySelectorAll('#sell-step-body .sell-field-error').forEach(e => e.remove());
    document.querySelectorAll('#sell-step-body .has-error').forEach(e => e.classList.remove('has-error'));
    miss.forEach(({ id, msg }) => {
      const el = document.getElementById(id);
      if (!el) return;
      const field = el.closest('.sell-field') || el;
      field.classList.add('has-error');
      const err = document.createElement('p');
      err.className = 'sell-field-error';
      err.setAttribute('role', 'alert');
      err.textContent = msg;
      // Lige under input'et (efter evt. "kr."-indpakning), ikke nederst i
      // feltet under hjælpelinks som "Få gratis vurdering".
      const anchor = field === el ? el : (el.closest('.suffix-wrap') || el);
      anchor.insertAdjacentElement('afterend', err);
      const clear = () => clearSellFieldError(el);
      el.addEventListener('input', clear, { once: true });
      el.addEventListener('change', clear, { once: true });
    });
    const first = document.getElementById(miss[0]?.id);
    if (first) {
      first.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (first.matches('input, select, textarea')) first.focus({ preventScroll: true });
    }
  }

  function updateSellFooter() {
    const can = canAdvanceSell();
    // Kaldes ved stort set hver ændring i flowet, så kladden gemmes herfra.
    scheduleDraftSave();

    const el = document.getElementById('sell-wizard-footer');
    if (el) {
      const btn = el.querySelector('.sell-wizard-cta');
      const stepMatches = btn && btn.dataset.step === String(_sellStep);
      if (btn && stepMatches) {
        btn.disabled = false;
        btn.classList.add('enabled');
        btn.classList.remove('disabled');
      } else {
        el.innerHTML = renderSellFooterHTML(_sellStep, can);
      }
    }

    const elDesk = document.getElementById('sell-desktop-footer');
    if (elDesk) {
      const btn = elDesk.querySelector('.sell-desktop-cta');
      const stepMatches = btn && btn.dataset.step === String(_sellStep);
      if (btn && stepMatches) {
        btn.disabled = false;
        btn.classList.add('enabled');
        btn.classList.remove('disabled');
      } else {
        elDesk.innerHTML = renderSellDesktopFooterHTML(_sellStep, can);
      }
    }
  }

  function updateSellDesktopPreview() {
    const html = renderSellDesktopPreviewHTML();
    const el = document.getElementById('sell-desktop-preview');
    if (el) el.innerHTML = html;
    // Trin 3 på mobil viser samme forhåndsvisning under felterne.
    const el3 = document.getElementById('sell-step3-preview');
    if (el3) el3.innerHTML = html;
  }

  function captureSellFormCache() {
    // Vi capturer ALLE form-felter der findes i DOM lige nu, ikke kun det
    // nuværende trin. Tidligere mistede vi de tekniske felter (groupset,
    // frame_material, brake_type, electronic_shifting, weight_kg) når
    // brugeren gik fra trin 2 → trin 3, fordi setSellStep tømmer
    // step-body'ens HTML og rendererer nyt trin. Fix: kør gennem alle
    // kendte felt-id'er og gem hvad der findes.
    SELL_DRAFT_FIELDS.forEach(id => {
      if (id === 'sell-colors') return; // håndteres separat via _sellFormCache['sell-colors']
      const el = document.getElementById(id);
      if (el && el.value != null) _sellFormCache[id] = el.value;
    });
  }

  function setSellStep(n) {
    captureSellFormCache();

    /* Tragt-trin. Kun fremad — sendes fra setSellStep, som også kaldes når
       brugeren går TILBAGE, men trackSellStep logger hvert trin én gang pr.
       forsøg, så en tur frem og tilbage ikke ligner to personer.
       prefilled fortæller om felterne kom fra AI-analysen eller en
       link-import, så frafald kan sammenlignes mellem dem der fik hjælp og
       dem der tastede alt selv. */
    if (n === 2 || n === 3) {
      _track(`step_${n}`, { prefilled: _prefilledNow() });
    }

    _sellStep = n;

    const stepLabel = document.getElementById('sell-desktop-step-label');
    if (stepLabel) stepLabel.textContent = `${_sellPageName()} · Trin ${n} af 3`;

    const progress = document.getElementById('sell-wizard-progress');
    if (progress) progress.innerHTML = renderSellProgressHTML(n);

    const body = document.getElementById('sell-step-body');
    if (body) {
      body.innerHTML = n === 1 ? renderSellStep1HTML()
                     : n === 2 ? renderSellStep2HTML()
                     : renderSellStep3HTML();
    }

    updateSellFooter();
    updateSellDesktopPreview();

    if (n === 1) {
      renderSellImagePreviews();
      updateAiSuggestVisibility();
    }

    const refreshOnChange = () => { updateSellFooter(); updateSellDesktopPreview(); };

    if (n === 2 && _isAcc()) {
      // Tilbehør: kun generiske live-refresh listeners (ingen cykel-specs,
      // farver, prisforslag, AI eller draft).
      ['sell-model','sell-brand','sell-type','sell-condition','sell-price'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('input',  () => { captureSellFormCache(); refreshOnChange(); });
        el.addEventListener('change', () => { captureSellFormCache(); refreshOnChange(); });
      });
    } else if (n === 2) {
      const typeEl = document.getElementById('sell-type');
      if (typeEl) {
        typeEl.addEventListener('change', () => {
          updateSellPriceSuggestion(typeEl.value);
          updatePerfFieldsVisibility(typeEl.value);
        });
        // Apply visibility for whatever is already cached
        updatePerfFieldsVisibility(typeEl.value);
      }
      if (_aiSuggestionPending) {
        // Værdierne ligger allerede i _sellFormCache (og er dermed renderet ind
        // ovenfor) — her mangler kun DOM-bivirkningerne.
        const pending = _aiSuggestionPending;
        _aiSuggestionPending = null;
        setTimeout(() => applyAiDomEffects(pending), 50);
      }
      // Color swatches
      const colorGrid = document.getElementById('sell-color-grid');
      const initialColors = Array.isArray(_sellFormCache['sell-colors']) ? _sellFormCache['sell-colors'] : [];
      renderColorSwatches(colorGrid, {
        selected: initialColors,
        max: 3,
        onChange: (sel) => { _sellFormCache['sell-colors'] = sel; refreshOnChange(); },
      });
      // Live footer + preview updates
      ['sell-brand','sell-model','sell-type','sell-size','sell-size-cm','sell-wheel-size',
       'sell-year','sell-condition','sell-price','sell-original-price','sell-warranty','sell-external-url','sell-frame-number',
       // Avancerede felter — også gem i cache så de overlever step-skift
       'sell-groupset','sell-frame-material','sell-brake-type',
       'sell-electronic-shifting','sell-weight-kg'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('input', () => { captureSellFormCache(); refreshOnChange(); });
        el.addEventListener('change', () => { captureSellFormCache(); refreshOnChange(); });
      });
    }

    if (n === 3) {
      ['sell-desc','sell-city'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', () => { captureSellFormCache(); refreshOnChange(); });
      });
      // By-autocomplete for private sælgere (grov bymidte, ikke præcis adresse)
      const sellCity = document.getElementById('sell-city');
      if (sellCity) { attachCityAutocomplete(sellCity); attachCityHint(sellCity); }
      if (!_isAcc()) {
        mountUpgradesEditor(document.getElementById('sell-upgrades-editor'), {
          initial: _cachedUpgrades(),
          prominent: UPGRADE_PROMINENT_TYPES.includes(_sellFormCache['sell-type']),
          onChange: list => {
            _sellFormCache['sell-upgrades'] = list.length ? JSON.stringify(list) : '';
            scheduleDraftSave();
          },
        });
      }
    }

    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function toggleAdvancedSpecs() {
    const sec = document.getElementById('sell-advanced-section');
    const btn = document.getElementById('sell-advanced-toggle');
    if (!sec || !btn) return;
    const isOpen = sec.style.display !== 'none';
    sec.style.display = isOpen ? 'none' : '';
    btn.setAttribute('aria-expanded', String(!isOpen));
    const icon = btn.querySelector('.sell-advanced-icon');
    if (icon) icon.textContent = isOpen ? '▸' : '▾';
  }

  // Skjul "performance only"-felter (groupset, frame_material, electronic_shifting)
  // for cykeltyper hvor de ikke giver mening (citybike, ladcykel, børnecykel).
  // Bremsetype og vægt er stadig synlige for alle typer.
  function updatePerfFieldsVisibility(currentType) {
    const isPerf  = !currentType || _PERF_TYPES.includes(currentType);
    const isEbike = currentType === 'El-cykel';

    const nudge = document.getElementById('sell-upgrades-nudge');
    if (nudge) nudge.hidden = !UPGRADE_PROMINENT_TYPES.includes(currentType) || _isActingAs();

    document.querySelectorAll('#sell-advanced-section [data-perf-only]').forEach(el => {
      el.style.display = isPerf ? '' : 'none';
    });
    // El-cykel-felter (motor/placering/batteri) vises kun for El-cykel
    document.querySelectorAll('#sell-advanced-section [data-ebike-only]').forEach(el => {
      el.style.display = isEbike ? '' : 'none';
    });
    // Affjedring vises for MTB/gravel/el-cykel
    const isSuspension = _SUSPENSION_TYPES.includes(currentType);
    document.querySelectorAll('#sell-advanced-section [data-suspension-only]').forEach(el => {
      el.style.display = isSuspension ? '' : 'none';
    });

    // Dynamisk overskrift efter type
    const label = document.getElementById('sell-advanced-label');
    if (label) {
      if (isEbike) {
        label.innerHTML = 'El-cykel-detaljer <span class="hint">(motor, batteri og placering; købere filtrerer på dem)</span>';
      } else if (currentType && _PERF_TYPES.includes(currentType)) {
        label.innerHTML = 'Tekniske detaljer <span class="hint">(gear, bremser og vægt; købere filtrerer på dem)</span>';
      } else {
        label.innerHTML = 'Tekniske detaljer <span class="hint">(stærkt anbefalet for racere, MTB, gravel og el-cykler; købere filtrerer på dem)</span>';
      }
    }

    // Auto-udfold sektionen når en relevant type vælges (el-cykel eller racer/MTB/gravel),
    // så de relevante felter "popper op" af sig selv. Folder aldrig sammen automatisk.
    if (currentType && (isEbike || _PERF_TYPES.includes(currentType))) {
      const sec = document.getElementById('sell-advanced-section');
      const btn = document.getElementById('sell-advanced-toggle');
      if (sec && sec.style.display === 'none') {
        sec.style.display = '';
        if (btn) btn.setAttribute('aria-expanded', 'true');
        const icon = btn?.querySelector('.sell-advanced-icon');
        if (icon) icon.textContent = '▾';
      }
    }
  }

  function advanceSell() {
    // Hård guard: hvis vi allerede er ved at oprette annoncen, ignorér klikket
    // helt. Beskytter mod dobbelt-oprettelse hvis brugeren klikker flere gange
    // mens første request stadig kører.
    if (_submittingSell) return;
    const miss = missingSellFields();
    if (miss.length) {
      showSellFieldErrors(miss);
      return;
    }
    if (_sellStep < 3) {
      setSellStep(_sellStep + 1);
    } else {
      captureSellFormCache(); // ensure step 3 fields are saved before submit
      submitSellPage();
    }
  }

  function backSell() {
    if (_sellStep > 1) setSellStep(_sellStep - 1);
    else if (_isAcc()) renderSellChooser();  // tilbage til "Hvad vil du sælge?"
    else navigateTo('/');
  }

  /* ------ Draft ------------------------------------------------ */

  /* Kladden gemmes løbende (felter, farver, billeder og hvilket trin man står
     på), så den der kommer til at lukke fanen eller trykke væk, kan gå ind
     igen og fortsætte. Kun cykel-flowet og ikke når admin opretter på vegne
     af en forhandler. Gemmes først når restoreSellDraft() har afgjort om der
     var en kladde, ellers ville trin 1's tomme start overskrive den. */
  let _draftReady = false;
  let _draftToken = 0;
  let _draftSavedFiles = [];

  const _draftEnabled = () => !_isAcc() && !_isActingAs() && !!getCurrentUser()?.id;

  function saveSellDraft() {
    if (!_draftReady || !_draftEnabled()) return;
    const userId = getCurrentUser().id;
    const draft = {};
    let hasAny = false;
    SELL_DRAFT_FIELDS.forEach(id => {
      if (id === 'sell-colors') {
        const colors = _sellFormCache['sell-colors'];
        if (Array.isArray(colors) && colors.length) { draft[id] = colors; hasAny = true; }
        return;
      }
      // Wizard'en renderer ét trin ad gangen, så felter fra de andre trin er
      // ikke i DOM'en. Fald tilbage til _sellFormCache.
      const el = document.getElementById(id);
      const value = (el && el.value != null && el.value !== '') ? el.value : _sellFormCache[id];
      if (value != null && value !== '' && typeof value !== 'object') {
        draft[id] = value;
        // Byen er forudfyldt fra profilen og gør alene ikke siden til en kladde.
        if (id !== 'sell-city') hasAny = true;
      }
    });
    const images = getSelectedFiles().length;
    if (!hasAny && !images) { clearDraft(userId); return; }
    draft._step = _sellStep;
    draft._images = images;
    draft._import = _importApplied ? (_importHost || true) : null;
    draft._ai = _aiApplied;
    draft._savedAt = Date.now();
    writeDraftFields(userId, draft);
  }

  const scheduleDraftSave = debounce(() => saveSellDraft(), 400);

  // Billederne skrives kun når listen faktisk har ændret sig (tilføjet,
  // fjernet, flyttet eller beskåret) og ikke ved hver gentegning.
  const scheduleDraftImageSave = debounce(() => {
    if (!_draftReady || !_draftEnabled()) return;
    const files = getSelectedFiles().map(f => f.file).filter(Boolean);
    const same = files.length === _draftSavedFiles.length && files.every((f, i) => f === _draftSavedFiles[i]);
    if (same) return;
    _draftSavedFiles = files;
    writeDraftImages(getCurrentUser().id, files);
    saveSellDraft();
  }, 300);

  function clearSellDraft() {
    clearDraft(getCurrentUser()?.id);
    _draftSavedFiles = [];
    document.getElementById('sell-draft-notice')?.remove();
  }

  function draftAgeText(ts) {
    const d = new Date(ts);
    const now = new Date();
    const time = d.toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit' });
    const dayDiff = Math.round((new Date(now.toDateString()) - new Date(d.toDateString())) / 86400000);
    if (dayDiff === 0) return `i dag kl. ${time}`;
    if (dayDiff === 1) return `i går kl. ${time}`;
    return d.toLocaleDateString('da-DK', { day: 'numeric', month: 'short' });
  }

  function draftStep2Complete() {
    const c = _sellFormCache;
    return !!(c['sell-brand'] && c['sell-type'] && c['sell-condition'] && (c['sell-giveaway'] === '1' || c['sell-price']));
  }

  async function restoreSellDraft() {
    const token = ++_draftToken;
    _draftReady = false;
    _draftSavedFiles = [];
    if (!_draftEnabled()) return;
    const userId = getCurrentUser().id;
    const draft = readDraftFields(userId);
    if (!draft) { _draftReady = true; return; }

    const stored = draft._images ? await readDraftImages(userId) : [];
    /* En kladde gemt før nov. 2026 kan indeholde originalfiler med EXIF.
       De renses igen her, så intet billede kommer i listen uden om
       sell-image-prep.js. Er de allerede rensede, koster det en lille
       afkodning af et billede på 1200 px. */
    const files = [];
    for (const f of stored) {
      try {
        const res = await prepareSellImage(f, { forAI: false });
        if (res.ok) files.push(res.file);
      } catch (_) { /* springes over hellere end at blive uploadet urenset */ }
    }
    // Brugeren kan have forladt siden eller lagt egne billeder ind imens.
    if (token !== _draftToken || !document.getElementById('sell-step-body')) return;
    if (getSelectedFiles().length) { _draftReady = true; return; }

    SELL_DRAFT_FIELDS.forEach(id => {
      if (draft[id] != null) _sellFormCache[id] = draft[id];
    });
    if (draft._import) {
      _importApplied = true;
      _importHost = typeof draft._import === 'string' ? draft._import : null;
      _aiState = 'imported';
    }
    _aiApplied = !!draft._ai;

    const sf = getSelectedFiles();
    files.forEach((file, i) => sf.push({ file, url: URL.createObjectURL(file), isPrimary: i === 0 }));
    // Tom, så de rensede filer skrives tilbage og erstatter kladdens gamle.
    _draftSavedFiles = [];
    // Billederne er allerede analyseret (eller udfyldt fra et link) første
    // gang. En ny analyse ville koste et kald og kunne overskrive rettelser.
    if (files.length) _aiAutoFired = true;

    let step = Math.min(Math.max(Number(draft._step) || 1, 1), 3);
    if (!files.length) step = 1;
    else if (step === 3 && !draftStep2Complete()) step = 2;
    setSellStep(step);
    _draftReady = true;

    const main = document.querySelector('.sell-wizard-main');
    if (main && !document.getElementById('sell-draft-notice')) {
      const lost = draft._images && !files.length;
      const notice = document.createElement('div');
      notice.id = 'sell-draft-notice';
      notice.className = 'sell-draft-notice';
      notice.setAttribute('role', 'status');
      notice.innerHTML = `
        <span>Du fortsætter din kladde fra ${esc(draftAgeText(draft._savedAt))}.${lost ? ' Billederne kunne ikke hentes, så læg dem ind igen.' : ''}</span>
        <button type="button" class="sell-draft-reset">Start forfra</button>`;
      notice.querySelector('.sell-draft-reset').onclick = () => {
        clearSellDraft();
        renderSellPage('cykel');
      };
      main.prepend(notice);
    }
  }

  // Lukkes fanen inden debounce'en har nået at gemme, gemmes der her.
  window.addEventListener('pagehide', () => saveSellDraft());

  /* ------ Price suggestion ------------------------------------- */

  async function updateSellPriceSuggestion(bikeType) {
    const wrap = document.getElementById('sell-price-suggestion');
    if (!wrap || !bikeType) { if (wrap) wrap.style.display = 'none'; return; }

    const { data } = await supabase
      .from('bikes')
      .select('price')
      .eq('type', bikeType)
      .eq('is_active', true)
      .limit(50);

    if (!data || data.length < 3) { wrap.style.display = 'none'; return; }

    const prices = data.map(b => b.price).sort((a, b) => a - b);
    const avg    = Math.round(prices.reduce((s, p) => s + p, 0) / prices.length);
    const low    = prices[Math.floor(prices.length * 0.25)];
    const high   = prices[Math.floor(prices.length * 0.75)];

    wrap.innerHTML = `Andre ${esc(bikeType).toLowerCase()}er sælges typisk for <strong>${low.toLocaleString('da-DK')}–${high.toLocaleString('da-DK')} kr.</strong> (gns. ${avg.toLocaleString('da-DK')} kr.)`;
    wrap.style.display = 'block';
  }

  /* ------ Image handling -------------------------------------- */

  /* Billederne renses og komprimeres i det øjeblik de lægges ind
     (sell-image-prep.js). Listen indeholder derfor kun rensede filer, og det
     er dem uploadImages() og uploadImagesNoInsert() sender, også hvis
     image-upload.js ligger i en gammel udgave i en cache.
     Én fil ad gangen: en 48 MP-afkodning bruger meget hukommelse på en
     telefon, og otte på én gang kan få fanen til at genstarte. */
  function previewSellImages(input) {
    clearSellFieldError(document.getElementById('sell-drop-zone'));
    clearSellImageErrors();
    const files = Array.from(input?.files || []);
    // Samme fil skal kunne vælges igen efter en afvisning.
    if (input && input.tagName === 'INPUT') { try { input.value = ''; } catch (_) {} }
    if (!files.length) return _prepQueue;
    const token = _sellRenderToken;
    _prepQueue = _prepQueue.then(() => addSellFiles(files, token)).catch((e) => {
      console.error('Billeder kunne ikke gøres klar:', e);
    });
    return _prepQueue;
  }

  async function addSellFiles(files, token) {
    const sf = getSelectedFiles();
    const errors = [];
    let overflow = 0;
    let added = 0;
    setSellImagesBusy(true);
    try {
      for (const file of files) {
        if (token !== _sellRenderToken) return;           // siden er forladt
        if (sf.length >= 8) { overflow++; continue; }
        const forAI = sf.filter(x => x.aiFile).length < 4;
        let res;
        try { res = await prepareSellImage(file, { forAI }); }
        catch (_) { res = { ok: false, reason: 'decode', message: `"${file?.name || 'Billedet'}" kunne ikke åbnes. Prøv et andet billede.` }; }
        if (token !== _sellRenderToken) return;
        if (!res.ok) {
          errors.push(res.message);
          _track(`img_rejected_${res.reason}`);
          continue;
        }
        if (sf.length >= 8) { overflow++; continue; }
        sf.push({ file: res.file, aiFile: res.aiFile, url: URL.createObjectURL(res.file), isPrimary: sf.length === 0 });
        added++;
        _track('img_added');
        renderSellImagePreviews();
        updateAiSuggestVisibility();
      }
    } finally {
      if (token === _sellRenderToken) setSellImagesBusy(false);
    }
    if (overflow) errors.push(`Der er plads til 8 billeder. ${overflow} ${overflow === 1 ? 'billede' : 'billeder'} blev ikke tilføjet.`);
    showSellImageErrors(errors);
    if (added) maybeAutoSuggest();
    const label = document.getElementById('sell-upload-label');
    if (label) label.textContent = `${sf.length} billede${sf.length !== 1 ? 'r' : ''} valgt`;
  }

  function setSellImagesBusy(on) {
    const el = document.getElementById('sell-img-busy');
    if (el) el.hidden = !on;
    document.getElementById('sell-drop-zone')?.classList.toggle('is-busy', on);
  }

  function clearSellImageErrors() {
    document.querySelectorAll('#sell-step-body .sell-img-error').forEach(e => e.remove());
  }

  /* Afvisninger står under feltet og bliver stående, til brugeren lægger
     nye billeder ind. En toast forsvinder efter 3,5 sekunder, og bagefter
     så feltet ud som om intet var sket. */
  function showSellImageErrors(messages) {
    clearSellImageErrors();
    if (!messages.length) return;
    const zone = document.getElementById('sell-drop-zone');
    if (!zone) { messages.forEach(m => showToast(m, 'advarsel')); return; }
    let anchor = document.getElementById('sell-img-busy') || zone;
    messages.forEach(m => {
      const p = document.createElement('p');
      p.className = 'sell-field-error sell-img-error';
      p.setAttribute('role', 'alert');
      p.textContent = m;
      anchor.insertAdjacentElement('afterend', p);
      anchor = p;
    });
  }

  function renderSellImagePreviews() {
    const grid = document.getElementById('sell-preview-grid');
    if (!grid) return;
    const sf = getSelectedFiles();
    // data-idx er nøglen til omarrangeringen: drag-reorder aflæser DOM'ens
    // rækkefølge til sidst og melder de gamle indekser tilbage i ny orden.
    grid.innerHTML = sf.map((item, i) => `
      <div class="img-preview-item ${i === 0 ? 'primary' : ''}" data-idx="${i}">
        <img src="${item.url}" alt="Billede ${i + 1}" draggable="false">
        ${i === 0
          ? '<span class="primary-badge">Forsidebillede</span>'
          : `<button class="set-primary" title="Gør til forsidebillede" onclick="setSellPrimary(${i})">★</button>`}
        <button class="crop-img" title="Beskær billede" onclick="openCropModal('sell', ${i})">Beskær</button>
        <button class="remove-img" onclick="removeSellImage(${i})">✕</button>
      </div>`).join('');

    const hint = document.getElementById('sell-img-hint');
    if (hint) {
      // Elementet var tomt før, så der dukkede en tom boks op så snart der lå
      // mere end ét billede. Nu står der hvad man kan gøre.
      hint.textContent = 'Træk billederne for at ændre rækkefølgen. Det første er forsidebilledet.';
      hint.style.display = sf.length > 1 ? 'block' : 'none';
    }

    ensureSellDragReorder(grid);
    scheduleDraftImageSave();
    updateSellDesktopPreview();
    updateSellFooter();
  }

  function updateAiSuggestVisibility() {
    const wrap = document.getElementById('ai-suggest-wrap');
    if (!wrap) return;
    // Import-kvitteringen skal også vises når linket ikke gav et billede
    // (nogle sider blokerer billed-hentning, men leverer teksten fint).
    const show = !_isAcc() && (getSelectedFiles().length > 0 || _aiState === 'imported');
    wrap.style.display = show ? 'block' : 'none';
  }

  /* ------ AI-status-kort på trin 1 ---------------------------- */

  // 'analyzing' | 'done' | 'failed' | 'imported' | 'idle'
  let _aiState = 'idle';

  function currentAiState() {
    // _aiRunning først: under en gen-kørsel er _aiApplied stadig true, og
    // brugeren skal se "Analyserer…", ikke "Vi har udfyldt det vigtigste".
    if (_aiRunning) return 'analyzing';
    if (_aiApplied) return 'done';
    return _aiState;
  }

  function renderAiStatusHTML(state) {
    if (_isAcc()) return '';
    if (state === 'analyzing') {
      return `
        <div class="sell-ai-auto is-analyzing" role="status" aria-live="polite">
          <span class="sell-ai-auto-spinner" aria-hidden="true"></span>
          <div class="sell-ai-auto-text">
            <b>Analyserer dine billeder…</b>
            <span>Vi udfylder mærke, model, stand, pris og beskrivelse.</span>
          </div>
        </div>`;
    }
    if (state === 'done') {
      return `
        <div class="sell-ai-auto is-done" role="status" aria-live="polite">
          <span class="sell-ai-auto-check" aria-hidden="true">✓</span>
          <div class="sell-ai-auto-text">
            <b>Vi har udfyldt det vigtigste.</b>
            <span>Gennemse og ret i de næste trin.</span>
          </div>
          <button type="button" class="sell-ai-retry" onclick="suggestListingFromImages()">Analysér igen</button>
        </div>`;
    }
    /* Link-import. Teksten fra den hentede annonce er allerede sælgerens
       egne ord, så vi hverken kører eller foreslår AI-analyse af sig selv.
       Knappen er der hvis sælgeren SELV vil have billedet læst igennem —
       et bevidst valg, ikke noget der sker automatisk. */
    if (state === 'imported') {
      return `
        <div class="sell-ai-auto is-done" role="status" aria-live="polite">
          <span class="sell-ai-auto-check" aria-hidden="true">✓</span>
          <div class="sell-ai-auto-text">
            <b>Hentet fra ${esc(_importHost || 'din annonce')}.</b>
            <span>Vi har brugt oplysningerne fra annoncens egen tekst. Gennemse og ret i de næste trin.</span>
          </div>
          <button type="button" class="sell-ai-retry" onclick="suggestListingFromImages()">Udfyld resten med AI</button>
        </div>`;
    }
    if (state === 'not-bike') {
      return `
        <div class="sell-ai-auto is-failed" role="status" aria-live="polite">
          <div class="sell-ai-auto-text">
            <b>${NOT_BIKE_MESSAGE}</b>
          </div>
          <button type="button" class="sell-ai-retry" onclick="suggestListingFromImages()">Prøv igen</button>
        </div>`;
    }
    if (state === 'failed') {
      // Bevidst neutral — ingen rød fejl. Det må aldrig føles som om noget gik i stykker.
      return `
        <div class="sell-ai-auto is-failed">
          <div class="sell-ai-auto-text">
            <b>Vi kunne ikke læse billederne denne gang.</b>
            <span>Du kan udfylde felterne selv i næste trin, eller prøve igen.</span>
          </div>
          <button type="button" class="sell-ai-retry" onclick="suggestListingFromImages()">Prøv igen</button>
        </div>`;
    }
    return '';
  }

  // Opdaterer KUN status-kortet. Vi må ikke re-rendere hele trin 1 her — så ryger
  // billed-griddet (#sell-preview-grid fyldes af renderSellImagePreviews bagefter).
  function setAiStatus(state) {
    _aiState = state;
    const wrap = document.getElementById('ai-suggest-wrap');
    if (!wrap) return;
    wrap.innerHTML = renderAiStatusHTML(state);
    updateAiSuggestVisibility();
  }

  /* Rækkefølgen ER valget af forsidebillede: nummer ét er forsiden. Det er
     den model DBA, Vinted og buycycle bruger, og den fjerner spørgsmålet om
     hvad der sker hvis man både trækker og trykker på stjernen. Galleriet på
     annoncesiden viser i forvejen forsidebilledet først og resten i den
     rækkefølge de blev uploadet, så trækket ændrer også visningen dér. */
  function applySellImageOrder(sf) {
    sf.forEach((item, i) => { item.isPrimary = i === 0; });
  }

  // Lytteren er delegeret til selve grid'et og overlever derfor at
  // renderSellImagePreviews sætter innerHTML igen. Derfor kun én gang.
  function ensureSellDragReorder(grid) {
    enableDragReorder(grid, {
      itemSelector: '.img-preview-item',
      onReorder: (order) => {
        const sf = getSelectedFiles();
        const next = order.map(i => sf[i]).filter(Boolean);
        sf.length = 0;                          // samme array-reference, ikke en kopi
        sf.push(...next);
        applySellImageOrder(sf);
        renderSellImagePreviews();
      },
    });
  }

  // Stjerneknappen flytter nu billedet forrest i stedet for kun at vippe et
  // flag. Den er både genvejen og den tilgængelige vej for dem der ikke kan
  // trække — tastatur, skærmlæser, rystende hænder.
  function setSellPrimary(index) {
    const sf = getSelectedFiles();
    if (index > 0 && index < sf.length) sf.unshift(sf.splice(index, 1)[0]);
    applySellImageOrder(sf);
    renderSellImagePreviews();
  }

  function removeSellImage(index) {
    const sf = getSelectedFiles();
    URL.revokeObjectURL(sf[index].url);
    sf.splice(index, 1);
    applySellImageOrder(sf);
    renderSellImagePreviews();
    updateAiSuggestVisibility();
    const label = document.getElementById('sell-upload-label');
    if (label) label.textContent = sf.length > 0
      ? `${sf.length} billede${sf.length !== 1 ? 'r' : ''} valgt`
      : 'Klik for at vælge billeder';
  }

  /* ------ AI suggestion --------------------------------------- */

  /* Auto-analyse: kører ÉN gang pr. kladde, kort efter at brugeren har lagt
     billeder ind. Debounce'en gør at 3 billeder valgt på én gang giver ét kald
     og ikke tre. Kun cykler — suggest-listing's prompt er cykel-specifik. */
  const _autoSuggestDebounced = debounce(() => {
    // Tilstanden kan have ændret sig i debounce-vinduet (fx alle billeder fjernet).
    if (_isAcc() || _aiAutoFired || _aiApplied || _aiRunning || !getSelectedFiles().length) {
      if (_aiState === 'analyzing' && !_aiRunning) setAiStatus('idle');
      return;
    }
    _aiAutoFired = true;
    runAiSuggest({ auto: true });
  }, 800);

  function maybeAutoSuggest() {
    if (_isAcc() || _aiAutoFired || _aiApplied || _aiRunning) return;
    if (!getSelectedFiles().length) return;
    setAiStatus('analyzing');
    _autoSuggestDebounced();
  }

  // Manuel kørsel (fallback-knap + "Analysér igen"). Bruger 4 billeder.
  function suggestListingFromImages() {
    if (!getSelectedFiles().length) {
      showToast('Upload mindst ét billede først', 'advarsel');
      return;
    }
    _aiAutoFired = true;   // undgå at auto-passet fyrer oveni
    clearUntouchedAiFields();
    return runAiSuggest({ auto: false, maxImages: 4 });
  }

  /* Uden det her ville "Analysér igen" være en no-op: applyAiSuggestion springer
     alle felter over der allerede har en værdi. Vi rydder derfor de felter AI'en
     selv udfyldte SIDST — men kun hvis brugeren ikke har rettet i dem bagefter
     (vi sammenligner med den værdi AI'en skrev). Brugerens egne rettelser overlever. */
  function clearUntouchedAiFields() {
    Object.keys(_aiFilledValues).forEach(id => {
      const written = _aiFilledValues[id];
      const el = document.getElementById(id);
      const current = el ? el.value : _sellFormCache[id];
      if (String(current ?? '') !== String(written)) return;  // brugeren har rettet — lad stå
      delete _sellFormCache[id];
      if (el) el.value = '';
    });
    _aiFilledValues = {};
  }

  async function runAiSuggest({ auto = false, maxImages } = {}) {
    const currentUser = getCurrentUser();
    const sf = getSelectedFiles();
    if (!sf.length || _aiRunning) return;
    if (!currentUser) {
      // Bør ikke ske — renderSellPage kræver login — men aldrig en uventet
      // login-modal i ansigtet på et automatisk kald.
      if (!auto) openLoginModal();
      return;
    }

    _aiRunning = true;
    setAiStatus('analyzing');

    try {
      // Prioritér forsidebilledet først. Auto-passet bruger 3 billeder i stedet
      // for 4: hver påbegyndt kladde koster nu et Claude-kald (også dem der
      // aldrig udgives), og det meste af genkendelsen sidder i forsidebilledet.
      const limit = maxImages || (auto ? 3 : 4);
      const ordered = sf.slice().sort((a, b) => (b.isPrimary ? 1 : 0) - (a.isPrimary ? 1 : 0));
      const picks = ordered.slice(0, limit);

      // aiFile er en renset version i 2000 px, lavet da billedet blev lagt
      // ind (sell-image-prep.js), så CUBE-logo og lignende detaljer ikke
      // smudses ud. Originalen findes ikke længere i listen. Mangler aiFile
      // (billede nr. 5+ eller en gendannet kladde), bruges display-versionen,
      // som også er renset.
      const images = await Promise.all(picks.map(async (item) => {
        let forAI = item.aiFile || item.file;
        if (!item.aiFile && compressForAI) {
          try { forAI = await compressForAI(item.file); }
          catch (e) { console.warn('AI-komprimering fejlede, bruger display-versionen:', e); }
        }
        const { mediaType, base64 } = await fileToBase64(forAI);
        return { media_type: mediaType, data: base64 };
      }));

      // Brug evt. eksisterende tekst som hint (hvis brugeren allerede har skrevet
      // noget, eller hvis link-importen har hentet en titel).
      const hint = [
        document.getElementById('sell-brand')?.value || _sellFormCache['sell-brand'],
        document.getElementById('sell-model')?.value || _sellFormCache['sell-model'],
      ].filter(Boolean).join(' ').trim();

      const { data, error } = await supabase.functions.invoke('suggest-listing', {
        body: { images, hint: hint || undefined },
      });

      if (error || !data) {
        console.error('suggest-listing fejl:', error || data);
        setAiStatus('failed');
        return;
      }

      /* Billedet viser ikke en cykel: udfyld ingenting og sig det. Både den
         nye edge-funktion (not_bike) og en ældre udgave (forklaring i
         beskrivelsen) fanges af cleanAiSuggestion. */
      const { notBike, suggestion } = cleanAiSuggestion(data.suggestion, { notBike: data.not_bike === true });
      if (notBike) { setAiStatus('not-bike'); return; }
      if (!suggestion) {
        console.error('suggest-listing: tomt forslag', data);
        setAiStatus('failed');
        return;
      }

      applyAiSuggestion(suggestion);
      setAiStatus('done');
    } catch (err) {
      console.error('runAiSuggest fejl:', err);
      setAiStatus('failed');
    } finally {
      _aiRunning = false;
    }
  }

  /* ------ Stelnummer: friktion mod åbenlyst opdigtede numre ----- */

  /* Vi kan ikke VERIFICERE et stelnummer — der findes ingen kontrolciffer-
     standard som på et bilstelnummer, og intet register vi kan slå op i der
     ville sige "ægte". Derfor er den primære værn ærlig tekst: annoncen siger
     "oplyst", ikke "verificeret".
     Det her er anden linje: fang det åbenlyse (1111, aaaa, 1234) så nogen
     ikke får et mærke ved at hamre på tastaturet. Vi ADVARER frem for at
     blokere — ægte serienumre er uforudsigelige, og en falsk afvisning af et
     rigtigt nummer er værre end at lade et dårligt slippe igennem. */
  function frameNumberLooksFake(raw) {
    const s = String(raw || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    if (!s) return null;
    if (s.length < 5) return 'Stelnumre er typisk mindst 5-6 tegn.';
    if (/^(.)\1+$/.test(s)) return 'Det ligner ikke et rigtigt stelnummer.';
    // Rent stigende eller faldende sekvens over hele længden (1234, ABCDE)
    const seq = [...s].every((ch, i, a) =>
      i === 0 || ch.charCodeAt(0) === a[i - 1].charCodeAt(0) + 1);
    const rseq = [...s].every((ch, i, a) =>
      i === 0 || ch.charCodeAt(0) === a[i - 1].charCodeAt(0) - 1);
    if (seq || rseq) return 'Det ligner ikke et rigtigt stelnummer.';
    if (!/\d/.test(s)) return 'Stelnumre indeholder næsten altid tal. Tjek at du har skrevet det rigtigt.';
    return null;
  }

  function checkFrameNumberFormat(el) {
    const box = document.getElementById('sell-frame-warn');
    if (!box) return;
    const msg = frameNumberLooksFake(el.value);
    box.hidden = !msg;
    if (msg) box.textContent = `${msg} Nummeret står typisk under kranken eller på stellet.`;
  }

  /* ------ Import fra DBA-link -----
     Kun DBA loves i UI'et, fordi det er det eneste der er testet. Funktionen
     læser Open Graph-tags og virker teknisk på ethvert site der udstiller dem,
     men et løfte om noget utestet bliver til en fejlmelding hos brugeren.

     Facebook Marketplace kan IKKE lade sig gøre: siderne er login-spærrede, så
     et serverside-kald rammer en loginvæg, og med login ville det være
     scraping i strid med Metas vilkår. */

  // Konverterer base64 (uden data:-prefix) til en File, så billedet kan køre
  // gennem den samme upload-pipeline som manuelt valgte billeder.
  function base64ToFile(base64, mediaType, name) {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const ext = (mediaType.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
    return new File([bytes], `${name || 'import'}.${ext}`, { type: mediaType });
  }

  async function importSellFromLink() {
    const input = document.getElementById('sell-import-url');
    const btn = document.getElementById('sell-import-btn');
    if (!input) return;

    const url = input.value.trim();
    // Slå elementet op ved hvert kald: en vellykket import re-renderer trin 1,
    // og en reference gemt på forhånd ville pege på et frakoblet element —
    // beskeden ville så blive skrevet ind i noget der ikke er på siden.
    const setStatus = (msg, cls) => {
      const status = document.getElementById('sell-import-status');
      if (status) { status.textContent = msg; status.className = `ai-suggest-status ${cls || ''}`.trim(); }
    };

    if (!/^https?:\/\/.+\..+/i.test(url)) {
      setStatus('Indsæt et gyldigt link (fx https://www.dba.dk/...).', 'error');
      return;
    }
    // Et link til Cykelbørsen selv giver kun vores eget logo-billede og ingen
    // annonce-data, og så står logoet som cyklens billede i forhåndsvisningen.
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (host.endsWith('xn--cykelbrsen-5cb.dk') || host.endsWith('cykelbørsen.dk') || host.endsWith('cykelboersen.dk') || host.endsWith('cykelboersen.pages.dev')) {
        setStatus('Det link er til Cykelbørsen. Indsæt linket til din annonce på DBA.', 'error');
        return;
      }
    } catch (_) {}

    const originalLabel = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Henter...'; }
    setStatus('Henter annoncen...', '');

    try {
      const { data, error } = await supabase.functions.invoke('import-listing', { body: { url } });

      if (error || !data) {
        setStatus('Kunne ikke hente linket. Udfyld manuelt, eller upload billeder.', 'error');
        return;
      }
      if (!data.ok) {
        const host = data.source_host ? ` (${data.source_host})` : '';
        if (data.blocked) {
          setStatus(`Siden${host} tillod ikke automatisk hentning. Upload billeder og udfyld manuelt.`, 'error');
        } else {
          setStatus('Fandt ingen annonce-data på linket. Udfyld manuelt.', 'error');
        }
        return;
      }

      /* AI-billedanalysen må IKKE fyre her. Annoncen vi lige har hentet er
         sælgerens egen tekst, og den er en bedre kilde end et gæt ud fra ét
         billede — samtidig koster hvert Claude-kald penge. _aiAutoFired
         sættes derfor FØR previewSellImages(), som ellers ville kalde
         maybeAutoSuggest() når billedet lægges i griddet. Sælgeren kan stadig
         starte analysen selv via knappen på import-kvitteringen. */
      _aiAutoFired = true;
      _importApplied = true;
      _importHost = data.source_host || null;
      _aiState = 'imported';

      // Billede → upload-pipeline (kun hvis der er plads).
      let addedImage = false;
      if (data.image_base64 && data.image_media_type) {
        try {
          const file = base64ToFile(data.image_base64, data.image_media_type, 'annonce');
          // Samme vej som valgte billeder: renses i sell-image-prep.js.
          if (getSelectedFiles().length < 8) {
            const before = getSelectedFiles().length;
            await previewSellImages({ files: [file] });
            addedImage = getSelectedFiles().length > before;
          }
        } catch (_) { /* billede-fejl må ikke stoppe tekst-import */ }
      }

      // Tekst + pris → skriv til draft-cachen (skriv IKKE over hvad brugeren har).
      const put = (id, val) => {
        // Samme regel som billedanalysen: "null"/"undefined" som tekst er
        // ingen værdi, og feltet skal forblive tomt.
        if (cleanText(val) === null) return;
        const existing = String(_sellFormCache[id] ?? '').trim();
        if (!existing) _sellFormCache[id] = String(val);
      };

      /* Strukturerede felter læses ud af den hentede TEKST — ren regel-baseret
         parsing, ingen AI. Kun det der står entydigt i annoncen bliver sat;
         resten forbliver tomt, så sælgeren selv udfylder frem for at skulle
         opdage et forkert gæt. */
      const parsed = parseImportedListing({ title: data.title, description: data.description });

      if (parsed.brand)          put('sell-brand', parsed.brand);
      // Model: parseren har renset mærke/årstal/pris ud af titlen. Kunne den
      // ikke finde noget, falder vi tilbage til den rå titel som før.
      const model = cleanText(parsed.model) || (cleanText(data.title) ? data.title.trim().slice(0, 80) : null);
      if (model)                 put('sell-model', model);
      if (parsed.type)           put('sell-type', parsed.type);
      if (parsed.condition)      put('sell-condition', parsed.condition);
      if (parsed.size)           put('sell-size', parsed.size);
      if (parsed.size_cm != null)    put('sell-size-cm', parsed.size_cm);
      if (parsed.wheel_size)     put('sell-wheel-size', parsed.wheel_size);
      if (parsed.year != null)   put('sell-year', parsed.year);
      if (parsed.groupset)       put('sell-groupset', parsed.groupset);
      if (parsed.brake_type)     put('sell-brake-type', parsed.brake_type);
      if (parsed.weight_kg != null)  put('sell-weight-kg', parsed.weight_kg);
      if (parsed.geartype)       put('sell-geartype', parsed.geartype);
      if (parsed.step_type)      put('sell-step-type', parsed.step_type);
      if (parsed.suspension)     put('sell-suspension', parsed.suspension);
      if (parsed.motor)          put('sell-motor', parsed.motor);
      if (parsed.motor_position) put('sell-motor-position', parsed.motor_position);
      if (parsed.battery_wh != null) put('sell-battery-wh', parsed.battery_wh);
      if (Array.isArray(parsed.colors) && parsed.colors.length
          && !(Array.isArray(_sellFormCache['sell-colors']) && _sellFormCache['sell-colors'].length)) {
        _sellFormCache['sell-colors'] = parsed.colors;
      }

      if (data.description) put('sell-desc', data.description);
      if (data.price != null) put('sell-price', data.price);

      // Re-render step 1 så header/AI-knap opdateres, og fyld billed-grid igen
      // (innerHTML-erstatningen rydder #sell-preview-grid).
      const body = document.getElementById('sell-step-body');
      if (body && _sellStep === 1) {
        body.innerHTML = renderSellStep1HTML();
        renderSellImagePreviews();
        updateAiSuggestVisibility();
      }

      /* DOM-bivirkninger (fold "Tekniske detaljer" ud, tegn farve-swatches)
         kræver at trin 2 er renderet. Det er det ikke her — importen sker på
         trin 1 — så forslaget parkeres og køres af setSellStep(2). Uden det
         ville fx et fundet groupset ligge i en sammenfoldet sektion. */
      if (document.getElementById('sell-type')) applyAiDomEffects(parsed);
      else _aiSuggestionPending = parsed;

      // Persistér importen, så et sideskift ikke smider felterne væk.
      saveSellDraft();
      updateSellFooter();
      updateSellDesktopPreview();

      const parts = [];
      if (addedImage) parts.push('billede');
      if (data.title || data.description) parts.push('tekst');
      if (data.price != null) parts.push('pris');
      const what = parts.length ? parts.join(', ') : 'data';
      showToast(`Hentede ${what}. Tjek felterne i næste trin.`, 'ok');

      // Prisen er det eneste påkrævede felt importen kan komme til at mangle
      // (nogle sider oplyser den slet ikke i deres metadata). Sig det direkte
      // frem for at lade sælgeren opdage et tomt pris-felt to trin senere.
      if (data.price == null) {
        setStatus('Prisen stod ikke i annoncens data. Den skal du taste selv.', '');
      } else {
        setStatus('', '');
      }
    } catch (err) {
      console.error('importSellFromLink fejl:', err);
      setStatus('Noget gik galt. Prøv igen, eller udfyld manuelt.', 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = originalLabel || 'Hent annonce'; }
    }
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        // result format: "data:image/jpeg;base64,XXXXX"
        const match = result.match(/^data:([^;]+);base64,(.+)$/);
        if (!match) { reject(new Error('Ugyldig fil')); return; }
        resolve({ mediaType: match[1], base64: match[2] });
      };
      reader.onerror = () => reject(new Error('Kunne ikke læse fil'));
      reader.readAsDataURL(file);
    });
  }

  function applyAiSuggestion(raw) {
    // Rens altid: funktionen er også eksporteret til window, og intet felt
    // må nogensinde få teksten "null" eller en forklaring fra modellen.
    const { notBike, suggestion: s } = cleanAiSuggestion(raw);
    if (notBike || !s) return;
    _aiApplied = true;

    // VIGTIGT: _sellFormCache er sandhedskilden — IKKE DOM'en.
    // Wizard'en renderer ét trin ad gangen, så de fleste felter findes slet ikke
    // i DOM'en når forslaget ankommer (fx #sell-desc bor i trin 3, mens forslaget
    // typisk lander mens brugeren står på trin 1). Skrev vi kun til DOM'en, blev
    // netop beskrivelsen droppet lydløst — og trin 3 kræver ≥10 tegn beskrivelse
    // for at kunne fortsætte. renderSellStep2HTML/3HTML læser begge fra
    // _sellFormCache, så cache-skrivning virker uanset hvilket trin der vises.
    const setField = (id, value) => {
      if (cleanText(value) === null) return;
      // Skriv ikke over hvis brugeren allerede har udfyldt feltet — hverken
      // i cachen eller i det aktuelt renderede trin.
      const cached = _sellFormCache[id];
      if (cached != null && String(cached).trim() !== '') return;
      const el = document.getElementById(id);
      if (el && el.value && el.value.trim() !== '') return;

      _sellFormCache[id] = String(value);
      _aiFilledValues[id] = String(value);   // så "Analysér igen" kan rydde igen
      if (el) {
        el.value = String(value);
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    };

    setField('sell-brand', s.brand);
    setField('sell-model', s.model);
    setField('sell-type', s.type);
    setField('sell-size', s.size);
    setField('sell-wheel-size', s.wheel_size);
    setField('sell-year', s.year);
    setField('sell-condition', s.condition);

    // Cykel-specifikke felter — auto-udfyld + auto-vis avanceret-sektion hvis AI fandt noget
    setField('sell-groupset',       s.groupset);
    setField('sell-frame-material', s.frame_material);
    setField('sell-brake-type',     s.brake_type);
    if (s.electronic_shifting === true || s.electronic_shifting === false) {
      setField('sell-electronic-shifting', String(s.electronic_shifting));
    }
    if (s.weight_kg != null) setField('sell-weight-kg', s.weight_kg);
    setField('sell-suspension', s.suspension);
    setField('sell-geartype', s.geartype);
    setField('sell-step-type', s.step_type);

    if (s.color) {
      const colorList = BIKE_COLORS.map(c => c.name);
      const matched = colorList.filter(name => s.color.toLowerCase().includes(name.toLowerCase()));
      if (!Array.isArray(_sellFormCache['sell-colors']) || !_sellFormCache['sell-colors'].length) {
        _sellFormCache['sell-colors'] = matched;
      }
    }
    setField('sell-desc', s.description);

    // Pris: brug midten af intervallet hvis både min og max er givet
    if (s.price_min != null && s.price_max != null) {
      const mid = Math.round((Number(s.price_min) + Number(s.price_max)) / 2);
      if (!isNaN(mid)) setField('sell-price', mid);
    } else if (s.price_min != null) {
      setField('sell-price', s.price_min);
    }

    // DOM-bivirkninger (åbn avanceret-sektion, tegn farve-swatches) kræver at
    // trin 2 er renderet. Er det ikke, gemmes forslaget og køres af setSellStep(2).
    if (document.getElementById('sell-type')) {
      applyAiDomEffects(s);
    } else {
      _aiSuggestionPending = s;
    }

    // Trigger draft-save så AI-forslag også persisteres
    saveSellDraft();
    updateSellFooter();
    updateSellDesktopPreview();
  }

  // Bivirkninger der KUN giver mening når trin 2 er i DOM'en. Selve felt-værdierne
  // er allerede lagt i _sellFormCache af applyAiSuggestion.
  function applyAiDomEffects(s) {
    if (!s) return;

    const aiFilledAdvanced = Boolean(
      s.groupset || s.frame_material || s.brake_type ||
      s.electronic_shifting != null || s.weight_kg != null || s.suspension ||
      // Motor/batteri bor også i den sammenfoldede sektion — udfyldes de af
      // en link-import, skal sælgeren kunne se dem uden at lede.
      s.motor || s.motor_position || s.battery_wh != null
    );
    if (aiFilledAdvanced) {
      const sec = document.getElementById('sell-advanced-section');
      const btn = document.getElementById('sell-advanced-toggle');
      if (sec) sec.style.display = '';
      if (btn) {
        btn.setAttribute('aria-expanded', 'true');
        const icon = btn.querySelector('.sell-advanced-icon');
        if (icon) icon.textContent = '▾';
      }
    }

    const colors = _sellFormCache['sell-colors'];
    if (Array.isArray(colors) && colors.length) {
      const grid = document.getElementById('sell-color-grid');
      if (grid) setSelectedColors(grid, colors);
    }
  }

  /* ------ Tilbage til et opkøbsønske ----------------------------
     Satte sælgeren annoncen op fra "Tilbyd din cykel" på /opkoeb
     (js/buy-requests-page.js), sendes de tilbage, og tilbuddet sendes
     automatisk i stedet for at vise success-modalen. En annonce der venter på
     godkendelse, er ikke aktiv og kan ikke tilbydes endnu. */
  function pendingBuyOffer() {
    try {
      const ret = JSON.parse(sessionStorage.getItem('buy_offer_return') || 'null');
      return ret?.reqId && Date.now() - (ret.at || 0) <= 45 * 60 * 1000 ? ret : null;
    } catch { return null; }
  }

  function returnToBuyOffer(bike) {
    // Nøglen fjernes af /opkoeb, når tilbuddet er sendt (beskeden ligger i den).
    // Kun en frisk nøgle tæles, så en opgivet tur ikke sender en senere annonce.
    let ret = null;
    try { ret = JSON.parse(sessionStorage.getItem('buy_offer_return') || 'null'); } catch {}
    if (!ret?.reqId || Date.now() - (ret.at || 0) > 45 * 60 * 1000) {
      try { sessionStorage.removeItem('buy_offer_return'); } catch {}
      return false;
    }
    if (bike.held_for_review) {
      try { sessionStorage.removeItem('buy_offer_return'); } catch {}
      return false;
    }
    navigateTo(`/opkoeb?tilbyd=${encodeURIComponent(ret.reqId)}&cykel=${encodeURIComponent(bike.id)}`);
    return true;
  }

  /* ------ Success modal --------------------------------------- */

  function showListingSuccessModal(bike) {
    const modal = document.getElementById('listing-success-modal');
    if (!modal) return;
    const titleEl = document.getElementById('success-bike-title');
    const priceEl = document.getElementById('success-bike-price');
    const viewBtn = document.getElementById('success-view-btn');
    const newBtn  = document.getElementById('success-new-btn');
    if (titleEl) titleEl.textContent = `${bike.brand} ${bike.model}`;
    if (priceEl) priceEl.textContent = bike.price ? `${bike.price.toLocaleString('da-DK')} kr.` : '';
    if (viewBtn) viewBtn.onclick = () => { closeListingSuccessModal(); navigateTo(bikePath(bike)); };
    // "Opret en ny annonce" → kategori-vælgeren, så man kan vælge cykel/tilbehør.
    if (newBtn)  newBtn.onclick  = () => { closeListingSuccessModal(); renderSellChooser(); };
    const held = !!bike.held_for_review;
    const titleH = modal.querySelector('.success-title');
    if (titleH) titleH.textContent = held ? 'Din annonce venter på godkendelse' : 'Din annonce er oprettet';
    const heldNote = document.getElementById('success-held-note');
    if (heldNote) heldNote.style.display = held ? '' : 'none';
    const boostBtn = document.getElementById('success-boost-btn');
    if (boostBtn) boostBtn.style.display = held ? 'none' : '';
    if (boostBtn) boostBtn.onclick = () => { closeListingSuccessModal(); if (window.openBoostModal) window.openBoostModal(bike.id); };

    // Cross-sell: efter en CYKEL-annonce, nudg til også at sælge tilbehør
    // (rammer folk der lige har solgt-mode og har gammelt grej liggende).
    // Vises IKKE efter en tilbehørs-annonce ("Opret ny" dækker det).
    const crossSell = document.getElementById('success-crosssell');
    if (crossSell) {
      const showCross = !_isAcc();
      crossSell.style.display = showCross ? 'flex' : 'none';
      const crossBtn = document.getElementById('success-crosssell-btn');
      if (showCross && crossBtn) crossBtn.onclick = () => { closeListingSuccessModal(); renderSellPage('tilbehoer'); };
    }

    modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';
  }

  function closeListingSuccessModal() {
    const modal = document.getElementById('listing-success-modal');
    if (modal) modal.style.display = 'none';
    document.body.style.overflow = '';
  }

  /* ----------------------------------------------------------
     Public API
  ---------------------------------------------------------- */
  function showSellTermsModal() {
    const existing = document.getElementById('sell-terms-overlay');
    if (existing) { existing.remove(); return; }

    const overlay = document.createElement('div');
    overlay.id = 'sell-terms-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(26,26,24,0.55);z-index:9000;display:flex;align-items:flex-end;justify-content:center';
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

    const TERMS_BODY = `
      <p style="margin-bottom:16px;color:var(--muted);font-size:0.82rem;">Senest opdateret: 16. april 2026</p>
      <h3 style="font-family:var(--font-sans);font-weight:var(--weight-heavy);letter-spacing:-0.02em;margin-bottom:8px;">1. Introduktion og tjenesteyder</h3>
      <p style="margin-bottom:8px;">Cykelbørsen er en online markedsplads der formidler kontakt mellem private sælgere, forhandlere og købere af brugte cykler i Danmark. Platformen er tilgængelig via <strong>cykelbørsen.dk</strong>. Ved at oprette en konto eller benytte platformen accepterer du disse vilkår i deres helhed.</p>
      <p style="margin-bottom:16px;font-size:0.85rem;"><strong>Virksomhedsoplysninger:</strong><br>Cykelbørsen v/ Benjamin Vojdeman · CVR: 46403568<br>Sydvestvej 61, st. 4, 2600 Glostrup · hej@cykelboersen.dk</p>
      <h3 style="font-family:var(--font-sans);font-weight:var(--weight-heavy);letter-spacing:-0.02em;margin-bottom:8px;">2. Brugeroprettelse og konto</h3>
      <p style="margin-bottom:8px;">For at oprette annoncer eller kontakte sælgere skal du oprette en konto med en gyldig e-mailadresse. Du er ansvarlig for at de oplysninger du angiver er korrekte, at holde dine loginoplysninger fortrolige og al aktivitet under din konto. Du skal være mindst 18 år.</p>
      <h3 style="font-family:var(--font-sans);font-weight:var(--weight-heavy);letter-spacing:-0.02em;margin-bottom:8px;margin-top:16px;">3. Platformens rolle</h3>
      <p style="margin-bottom:16px;">Cykelbørsen er udelukkende en formidlingsplatform. Vi er <strong>ikke part</strong> i handler mellem køber og sælger og påtager os intet ansvar for selve transaktionen.</p>
      <h3 style="font-family:var(--font-sans);font-weight:var(--weight-heavy);letter-spacing:-0.02em;margin-bottom:8px;">4. Oprettelse af annoncer</h3>
      <p style="margin-bottom:8px;">Som sælger indestår du for at annoncen er retvisende, at du har lovlig ret til at sælge varen, og at indholdet ikke krænker tredjemands rettigheder. Vi kan uden varsel fjerne annoncer der overtræder disse vilkår.</p>
      <h3 style="font-family:var(--font-sans);font-weight:var(--weight-heavy);letter-spacing:-0.02em;margin-bottom:8px;margin-top:16px;">5. Forhandlerkonto</h3>
      <p style="margin-bottom:16px;">Professionelle cykelforhandlere kan oprette en gratis forhandlerkonto med gyldigt CVR-nummer. Vi forbeholder os retten til at afvise eller fjerne forhandlerkonti der ikke opfylder kravene.</p>
      <h3 style="font-family:var(--font-sans);font-weight:var(--weight-heavy);letter-spacing:-0.02em;margin-bottom:8px;">6. Forbudt indhold og adfærd</h3>
      <p style="margin-bottom:16px;">Det er ikke tilladt at oprette annoncer for stjålne varer, anvende platformen til svindel eller spam, uploade ulovligt indhold, eller manipulere priser eller anmeldelser. Overtrædelse kan medføre øjeblikkelig kontosletning.</p>
      <h3 style="font-family:var(--font-sans);font-weight:var(--weight-heavy);letter-spacing:-0.02em;margin-bottom:8px;">7. Ansvarsfraskrivelse</h3>
      <p style="margin-bottom:16px;">Platformen stilles til rådighed "som den er". Vi garanterer ikke for rigtigheden af annoncer og er ikke ansvarlig for tab som følge af handler indgået via platformen.</p>
      <h3 style="font-family:var(--font-sans);font-weight:var(--weight-heavy);letter-spacing:-0.02em;margin-bottom:8px;">8. Ændringer og kontakt</h3>
      <p style="margin-bottom:8px;">Vi kan opdatere disse vilkår fra tid til anden. Væsentlige ændringer meddeles via e-mail. Fortsat brug udgør accept af opdaterede vilkår.</p>
      <p>Ved spørgsmål: <strong>hej@cykelboersen.dk</strong></p>
    `;

    overlay.innerHTML = `
      <div style="background:var(--cream);width:100%;max-width:680px;max-height:88vh;border-radius:20px 20px 0 0;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 -8px 32px rgba(0,0,0,0.18)">
        <div style="display:flex;align-items:center;justify-content:space-between;padding:20px 24px 16px;border-bottom:1px solid var(--border);flex-shrink:0">
          <div>
            <div style="font-size:0.7rem;font-weight:var(--weight-semibold);letter-spacing:0.08em;color:var(--muted);text-transform:uppercase;margin-bottom:4px">Juridisk</div>
            <h2 style="font-family:var(--font-sans);font-weight:var(--weight-heavy);letter-spacing:-0.02em;font-size:1.3rem;color:var(--charcoal);margin:0">Vilkår og betingelser</h2>
          </div>
          <button onclick="document.getElementById('sell-terms-overlay').remove()" style="width:36px;height:36px;border-radius:50%;background:var(--sand);border:none;color:var(--charcoal);cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:1.2rem;flex-shrink:0">×</button>
        </div>
        <div style="overflow-y:auto;padding:24px;flex:1;font-family:var(--font-sans);font-size:0.88rem;line-height:1.7;color:var(--charcoal)">
          ${TERMS_BODY}
        </div>
        <div style="padding:16px 24px;border-top:1px solid var(--border);flex-shrink:0;background:var(--cream)">
          <button onclick="document.getElementById('sell-terms-overlay').remove()" style="width:100%;padding:14px;background:var(--rust);color:#fff;border:none;border-radius:var(--radius-sm);font-family:var(--font-sans);font-size:0.92rem;font-weight:600;cursor:pointer">
            Forstået, fortsæt
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    document.addEventListener('keydown', function onEsc(e) {
      if (e.key === 'Escape') { overlay.remove(); document.removeEventListener('keydown', onEsc); }
    });
  }

  return {
    // OPRET ANNONCE MODAL
    openModal,
    // OPRET ANNONCE SIDE
    renderSellChooser,
    renderSellPage,
    submitSellPage,
    previewSellImages,
    setSellPrimary,
    removeSellImage,
    suggestListingFromImages,
    checkFrameNumberFormat,
    importSellFromLink,
    applyAiSuggestion,
    fileToBase64,
    setSellStep,
    advanceSell,
    backSell,
    toggleAdvancedSpecs,
    toggleSellGiveaway,
    saveSellDraft,
    clearSellDraft,
    updateSellPriceSuggestion,
    showListingSuccessModal,
    closeListingSuccessModal,
    renderSellImagePreviews,
    showSellTermsModal,
  };
}
