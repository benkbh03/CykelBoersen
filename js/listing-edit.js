/* ============================================================
   REDIGER ANNONCE
   ============================================================ */

import { renderColorSwatches, getSelectedColors } from './color-swatches.js';
import { bikeTitle } from './utils.js';
import { normalizeCityInput, attachCityHint } from './city-normalize.js';
import { pathIsBike } from './bike-url.js';
import { mountUpgradesEditor, UPGRADE_PROMINENT_TYPES } from './bike-upgrades.js';

const normalizeImageId = (id) => String(id ?? '').trim();

export function createListingEdit({
  supabase,
  showToast,
  btnLoading,
  bikeCache,
  validateImageFile,
  compressImage,
  openCropModal,
  getCurrentUser,
  getCurrentProfile,
  loadBikes,
  updateFilterCounts,
  reloadMyListings,
  openBikeModal,
  renderBikePage,
  renderUserProfilePage,
  renderDealerProfilePage,
  attachCityAutocomplete,
  accessoryTypes,
}) {
  let editNewFiles     = [];  // { file, url, isPrimary }
  let editExistingImgs = [];  // { id, url, is_primary, toDelete }

  // Kategori for den annonce der redigeres nu. 'tilbehoer' → let feltsæt
  // (samme modal, cykel-specs skjult). Sættes i openEditModal.
  let editCategory = 'cykel';
  const ACC_TYPES  = Array.isArray(accessoryTypes) ? accessoryTypes : [];
  // Kanonisk cykel-type-liste (skal matche edit-modal-markuppen + salg-formen).
  const BIKE_TYPES = ['Racercykel','Mountainbike','Citybike','El-cykel','Ladcykel','Børnecykel','Gravel','Senior cykel'];
  // Cykel-specifikke felt-grupper der skjules for tilbehør (id → nærmeste .form-group).
  const ACC_HIDDEN_FIELDS = [
    'edit-size','edit-year','edit-wheel-size','edit-frame-material','edit-brake-type',
    'edit-electronic-shifting','edit-suspension','edit-geartype','edit-step-type',
    'edit-groupset','edit-weight-kg','edit-motor','edit-motor-position','edit-battery-wh',
    'edit-color-grid','edit-frame-number',
  ];

  // Admin-redigerer-anden-forhandlers-annonce kontekst. Når true gemmer vi
  // bikes-rækken via SECURITY DEFINER-RPC'en admin_update_bike (RLS tillader
  // ikke direkte update af andres annonce) og springer billed-mutationer over
  // (de er stadig RLS-beskyttede — admin retter felter, ikke feed-billeder).
  let editBikeOwnerId  = null;
  let editIsAdminOther = false;
  // Opgraderings-editoren. null = feltet sendes ikke med ved gem (tilbehør,
  // admin på anden forhandler, eller kolonnen findes ikke endnu).
  let editUpgradesCtl  = null;

  // ── State accessors ────────────────────────────────────────

  function getEditNewFiles()     { return editNewFiles; }
  function getEditExistingImgs() { return editExistingImgs; }

  // ── Primary enforcement ────────────────────────────────────

  function enforceSinglePrimaryImage() {
    const existingPrimaries = editExistingImgs.filter(img => !img.toDelete && img.is_primary);
    const newPrimaries      = editNewFiles.filter(f => f.isPrimary);
    const total = existingPrimaries.length + newPrimaries.length;
    if (total > 1) {
      let keptOne = false;
      editExistingImgs = editExistingImgs.map(img => {
        if (!img.toDelete && img.is_primary && !keptOne) { keptOne = true; return img; }
        return img.is_primary ? { ...img, is_primary: false } : img;
      });
      editNewFiles = editNewFiles.map(f => {
        if (f.isPrimary && !keptOne) { keptOne = true; return f; }
        return f.isPrimary ? { ...f, isPrimary: false } : f;
      });
    } else if (total === 0) {
      const firstExisting = editExistingImgs.find(img => !img.toDelete);
      if (firstExisting) {
        const firstId = normalizeImageId(firstExisting.id);
        editExistingImgs = editExistingImgs.map(img => ({ ...img, is_primary: !img.toDelete && normalizeImageId(img.id) === firstId }));
      } else if (editNewFiles.length > 0) {
        editNewFiles = editNewFiles.map((f, i) => ({ ...f, isPrimary: i === 0 }));
      }
    }
  }

  // ── Render ─────────────────────────────────────────────────

  function renderEditExistingImages() {
    const grid = document.getElementById('edit-img-existing-grid');
    if (!grid) return;
    const visible = editExistingImgs.filter(img => !img.toDelete);
    grid.innerHTML = visible.map(img => {
      const idArg = JSON.stringify(String(img.id));
      return `
      <div class="img-preview-item ${img.is_primary ? 'primary' : ''}">
        <img src="${img.url}" alt="Billede">
        ${img.is_primary
          ? '<span class="primary-badge">Primær</span>'
          : `<button type="button" class="set-primary" onclick='editSetExistingPrimary(${idArg})'>★</button>`}
        <button type="button" class="remove-img" onclick='editRemoveExisting(${idArg})'>✕</button>
      </div>`;
    }).join('') || '';
  }

  function renderEditNewImages() {
    const grid = document.getElementById('edit-img-new-grid');
    if (!grid) return;
    grid.innerHTML = editNewFiles.map((item, i) => `
      <div class="img-preview-item ${item.isPrimary ? 'primary' : ''}">
        <img src="${item.url}" alt="Nyt billede">
        ${item.isPrimary
          ? '<span class="primary-badge">Primær</span>'
          : `<button type="button" class="set-primary" onclick="editSetNewPrimary(${i})">★</button>`}
        <button type="button" class="crop-img" title="Beskær billede" onclick="openCropModal('edit', ${i})">Beskær</button>
        <button type="button" class="remove-img" onclick="editRemoveNew(${i})">✕</button>
      </div>`).join('');
    const label = document.getElementById('edit-upload-label');
    if (label) label.textContent = editNewFiles.length > 0
      ? `${editNewFiles.length} nye billede${editNewFiles.length !== 1 ? 'r' : ''} klar til upload`
      : 'Klik for at tilføje billeder';
  }

  // ── Image actions ──────────────────────────────────────────

  function editSetExistingPrimary(imgId) {
    const normalizedId = normalizeImageId(imgId);
    const target = editExistingImgs.find(img => normalizeImageId(img.id) === normalizedId);
    if (!target || target.toDelete) return;
    editExistingImgs = editExistingImgs.map(img => ({ ...img, is_primary: !img.toDelete && normalizeImageId(img.id) === normalizedId }));
    editNewFiles     = editNewFiles.map(f => ({ ...f, isPrimary: false }));
    renderEditExistingImages();
    renderEditNewImages();
  }

  function editRemoveExisting(imgId) {
    const normalizedId = normalizeImageId(imgId);
    const target = editExistingImgs.find(img => normalizeImageId(img.id) === normalizedId);
    if (!target || target.toDelete) return;
    const wasPrimary = target.is_primary;
    editExistingImgs = editExistingImgs.map(img => normalizeImageId(img.id) === normalizedId ? { ...img, toDelete: true, is_primary: false } : img);
    if (wasPrimary) {
      const firstRemaining = editExistingImgs.find(img => !img.toDelete);
      if (firstRemaining) {
        const firstRemainingId = normalizeImageId(firstRemaining.id);
        editExistingImgs = editExistingImgs.map(img => ({ ...img, is_primary: !img.toDelete && normalizeImageId(img.id) === firstRemainingId }));
      } else if (editNewFiles.length > 0) {
        editNewFiles = editNewFiles.map((f, i) => ({ ...f, isPrimary: i === 0 }));
      }
    }
    renderEditExistingImages();
    renderEditNewImages();
  }

  async function editPreviewImages(input) {
    const files = Array.from(input.files);
    const remaining = 8 - editExistingImgs.filter(img => !img.toDelete).length - editNewFiles.length;
    const toAdd = files.filter(validateImageFile).slice(0, remaining);

    const label = document.getElementById('edit-upload-label');
    if (label && toAdd.length > 0) label.textContent = 'Optimerer billeder...';

    // compressImage kaster hvis billedet ikke kan afkodes og dermed ikke kan
    // få EXIF fjernet. Så springes det over frem for at blive uploadet råt.
    const compressed = (await Promise.all(toAdd.map(async f => {
      try {
        return await compressImage(f);
      } catch (e) {
        console.warn('Kunne ikke behandle billede, springes over:', f.name, e);
        showToast(`"${f.name}" kunne ikke behandles og blev ikke tilføjet`, 'advarsel');
        return null;
      }
    }))).filter(Boolean);

    compressed.forEach((file, i) => {
      const hasPrimary = editExistingImgs.some(img => !img.toDelete && img.is_primary) || editNewFiles.some(f => f.isPrimary);
      editNewFiles.push({ file, url: URL.createObjectURL(file), isPrimary: !hasPrimary && i === 0 });
    });
    renderEditNewImages();
  }

  function editSetNewPrimary(index) {
    editExistingImgs = editExistingImgs.map(img => ({ ...img, is_primary: false }));
    editNewFiles     = editNewFiles.map((f, i) => ({ ...f, isPrimary: i === index }));
    renderEditExistingImages();
    renderEditNewImages();
  }

  function editRemoveNew(index) {
    URL.revokeObjectURL(editNewFiles[index].url);
    const wasPrimary = editNewFiles[index].isPrimary;
    editNewFiles.splice(index, 1);
    if (wasPrimary && editNewFiles.length > 0) editNewFiles[0].isPrimary = true;
    renderEditNewImages();
  }

  // ── Modal open/close ───────────────────────────────────────

  async function openEditModal(id) {
    const { data: b, error } = await supabase
      .from('bikes')
      .select('*, bike_images(id, url, is_primary)')
      .eq('id', id).single();
    if (error || !b) { showToast('Kunne ikke hente annonce', 'fejl'); return; }

    // Admin der redigerer en ANDEN forhandlers annonce? (feed-rettelse + lås)
    const _cu = getCurrentUser();
    editBikeOwnerId  = b.user_id;
    editIsAdminOther = !!(_cu && b.user_id && b.user_id !== _cu.id && getCurrentProfile()?.is_admin);

    // Kategori-layout FØR felterne udfyldes (swapper type-options + skjuler
    // cykel-specs), så edit-type.value = b.type rammer den rigtige option-liste.
    editCategory = b.category === 'tilbehoer' ? 'tilbehoer' : 'cykel';
    applyEditCategoryLayout();

    document.getElementById('edit-bike-id').value       = b.id;
    document.getElementById('edit-brand').value         = b.brand || '';
    document.getElementById('edit-model').value         = b.model || '';
    document.getElementById('edit-price').value         = b.is_giveaway ? '' : (b.price || '');
    /* "Gives væk" er kun for private. editIsAdminOther betyder at admin
       redigerer en forhandlers annonce, så den tæller også som forhandler.
       Undtagelse: er annoncen ALLEREDE en gave (fx oprettet via admin-import),
       vises feltet alligevel — ellers kunne man ikke fjerne flaget igen. */
    const _giveCb  = document.getElementById('edit-giveaway');
    const _giveRow = document.getElementById('edit-giveaway-row');
    const _isDealerListing = editIsAdminOther || getCurrentProfile()?.seller_type === 'dealer';
    if (_giveRow) _giveRow.style.display = (!_isDealerListing || b.is_giveaway) ? '' : 'none';
    if (_giveCb) { _giveCb.checked = !!b.is_giveaway; toggleEditGiveaway(_giveCb); }
    document.getElementById('edit-year').value          = b.year || '';
    document.getElementById('edit-bike-city').value          = b.city || '';
    const editColorGrid = document.getElementById('edit-color-grid');
    const initialEditColors = Array.isArray(b.colors) ? b.colors : (b.color ? b.color.split(/[,/]\s*/).map(s => s.trim()).filter(Boolean) : []);
    renderColorSwatches(editColorGrid, { selected: initialEditColors, max: 3 });
    document.getElementById('edit-description').value   = b.description || '';
    document.getElementById('edit-type').value          = b.type || '';
    document.getElementById('edit-size').value          = b.size || '';
    document.getElementById('edit-size-cm').value       = b.size_cm || '';
    document.getElementById('edit-condition').value     = b.condition || '';
    if (typeof window.updateConditionGuide === 'function') window.updateConditionGuide('edit-condition', 'cg-edit');
    document.getElementById('edit-is-active').checked   = b.is_active;

    // select('*') har kun nøglen, når add_bike_upgrades.sql er kørt. Uden den
    // ville et gem med feltet fejle, så editoren vises slet ikke.
    // admin_update_bike kender ikke feltet, så den skjules også dér.
    const showUpg = Object.prototype.hasOwnProperty.call(b, 'upgrades')
      && editCategory !== 'tilbehoer' && !editIsAdminOther;
    const upgGroup = document.getElementById('edit-upgrades-group');
    if (upgGroup) upgGroup.style.display = showUpg ? '' : 'none';
    editUpgradesCtl = showUpg
      ? mountUpgradesEditor(document.getElementById('edit-upgrades-editor'), {
          initial: Array.isArray(b.upgrades) ? b.upgrades : [],
          prominent: UPGRADE_PROMINENT_TYPES.includes(b.type),
        })
      : null;

    document.getElementById('edit-wheel-size').value         = b.wheel_size || '';
    document.getElementById('edit-frame-material').value     = b.frame_material || '';
    document.getElementById('edit-brake-type').value         = b.brake_type || '';
    document.getElementById('edit-electronic-shifting').value =
      b.electronic_shifting === true ? 'true' : (b.electronic_shifting === false ? 'false' : '');
    document.getElementById('edit-groupset').value           = b.groupset || '';
    document.getElementById('edit-weight-kg').value          = b.weight_kg ?? '';
    document.getElementById('edit-motor').value              = b.motor || '';
    document.getElementById('edit-motor-position').value     = b.motor_position || '';
    { const s = document.getElementById('edit-suspension'); if (s) s.value = b.suspension || ''; }
    { const g = document.getElementById('edit-geartype'); if (g) g.value = b.geartype || ''; }
    { const st = document.getElementById('edit-step-type'); if (st) st.value = b.step_type || ''; }
    document.getElementById('edit-battery-wh').value         = b.battery_wh ?? '';

    // Forhandler-felter (garanti, webshop-link): vis for forhandlere — og for
    // admins der redigerer en forhandlers annonce (editIsAdminOther).
    const isDealer = editIsAdminOther || getCurrentProfile()?.seller_type === 'dealer';
    const warrantyGroup = document.getElementById('edit-warranty-group');
    if (warrantyGroup) warrantyGroup.style.display = isDealer ? '' : 'none';
    document.getElementById('edit-warranty').value = b.warranty || '';

    const extUrlGroup = document.getElementById('edit-external-url-group');
    if (extUrlGroup) extUrlGroup.style.display = isDealer ? '' : 'none';
    document.getElementById('edit-external-url').value = b.external_url || '';

    // Stelnummer: vis kun status/sidste 4 (vi gemmer aldrig hele nummeret).
    /* Tomt felt = uændret; indtast igen for at erstatte.
       Placeholderen sagde "Tjekket", men vi tjekker ikke noget — vi gemmer de
       sidste 4 cifre. Ordet lovede en verifikation der aldrig har fundet sted. */
    { const fn = document.getElementById('edit-frame-number');
      if (fn) {
        fn.value = '';
        fn.placeholder = b.frame_last4
          ? `Oplyst · slutter på ••${b.frame_last4} · indtast igen for at rette`
          : 'Indtast stelnummer';
      } }

    editNewFiles     = [];
    editExistingImgs = (b.bike_images || []).map(img => ({
      ...img,
      id: normalizeImageId(img.id),
      toDelete: false,
    }));
    enforceSinglePrimaryImage();
    renderEditExistingImages();
    renderEditNewImages();

    const editCityInput = document.getElementById('edit-bike-city');
    if (editCityInput) { attachCityAutocomplete(editCityInput); attachCityHint(editCityInput); }

    // Type-tilpassede tekniske felter (som salg-formen): vis kun de relevante.
    updateEditFieldsVisibility(b.type);
    const editTypeEl = document.getElementById('edit-type');
    if (editTypeEl && !editTypeEl._visBound) {
      editTypeEl.addEventListener('change', () => updateEditFieldsVisibility(editTypeEl.value));
      editTypeEl._visBound = true;
    }

    document.getElementById('edit-modal').classList.add('open');
    document.body.style.overflow = 'hidden';
  }

  // Tilpas edit-modalen til kategori: 'tilbehoer' skjuler cykel-specs, swapper
  // type-dropdownen til tilbehørs-underkategorier og omdøber labels. Toggler
  // BEGGE veje (modalen genbruges på tværs af cykel/tilbehør-redigeringer).
  function applyEditCategoryLayout() {
    const isAcc = editCategory === 'tilbehoer';

    ACC_HIDDEN_FIELDS.forEach(id => {
      const grp = document.getElementById(id)?.closest('.form-group');
      if (grp) grp.style.display = isAcc ? 'none' : '';
    });

    // Type-dropdown: tilbehørs-underkategorier vs cykel-typer.
    const typeSel = document.getElementById('edit-type');
    if (typeSel) {
      typeSel.innerHTML = isAcc
        ? '<option value="">Vælg kategori</option>' + ACC_TYPES.map(t => `<option>${t}</option>`).join('')
        : '<option value="">Vælg type</option>' + BIKE_TYPES.map(t => `<option>${t}</option>`).join('');
    }

    // Labels
    const typeLabel = typeSel?.closest('.form-group')?.querySelector('label');
    if (typeLabel) typeLabel.textContent = isAcc ? 'Kategori *' : 'Cykeltype *';
    const modelLabel = document.getElementById('edit-model')?.closest('.form-group')?.querySelector('label');
    if (modelLabel) modelLabel.innerHTML = isAcc
      ? 'Titel *'
      : 'Model <span style="color:var(--muted);font-weight:400;font-size:0.78rem;">(anbefales)</span>';
    const brandLabel = document.getElementById('edit-brand')?.closest('.form-group')?.querySelector('label');
    if (brandLabel) brandLabel.innerHTML = isAcc
      ? 'Mærke <span style="color:var(--muted);font-weight:400;font-size:0.78rem;">(valgfrit)</span>'
      : 'Mærke *';
    const descEl = document.getElementById('edit-description');
    if (descEl) descEl.placeholder = isAcc ? 'Beskriv tilbehøret: stand, størrelse, alder, evt. fejl…' : 'Beskriv din cykel...';
  }

  // Vis kun de tekniske felter der giver mening for cykeltypen (spejler salg-formen).
  // Skjulte felter beholder deres værdi i DOM'en, så data ikke mistes ved gem.
  function updateEditFieldsVisibility(type) {
    if (editCategory === 'tilbehoer') return;  // tilbehør styres af applyEditCategoryLayout
    const PERF = ['Racercykel', 'Mountainbike', 'Gravel'];
    const SUSPENSION = ['Mountainbike', 'Gravel', 'El-cykel'];
    const isPerf  = PERF.includes(type);
    const isEbike = type === 'El-cykel';
    document.querySelectorAll('#edit-modal [data-perf-only]').forEach(el => {
      el.style.display = isPerf ? '' : 'none';
    });
    document.querySelectorAll('#edit-modal [data-ebike-only]').forEach(el => {
      el.style.display = isEbike ? '' : 'none';
    });
    document.querySelectorAll('#edit-modal [data-suspension-only]').forEach(el => {
      el.style.display = SUSPENSION.includes(type) ? '' : 'none';
    });
  }

  function closeEditModal() {
    editNewFiles.forEach(f => URL.revokeObjectURL(f.url));
    editNewFiles     = [];
    editExistingImgs = [];
    document.getElementById('edit-modal').classList.remove('open');
    document.body.style.overflow = '';
  }

  // ── Save ───────────────────────────────────────────────────

  async function saveEditedListing() {
    const id = document.getElementById('edit-bike-id').value;
    const editModel = document.getElementById('edit-model').value.trim();
    if (editCategory !== 'tilbehoer' && !editModel && !confirm('Du har ikke angivet cykel-modellen.\n\nMed model er annoncen lettere at finde for købere, der søger på den.\n\nVil du gemme uden model alligevel?')) {
      return;
    }
    enforceSinglePrimaryImage();

    // ── TILBEHØR: let feltsæt (ingen cykel-specs), egen validering ──
    if (editCategory === 'tilbehoer') {
      const title = document.getElementById('edit-model').value.trim();
      const brand = document.getElementById('edit-brand').value.trim();
      const type  = document.getElementById('edit-type').value;
      const cond  = document.getElementById('edit-condition').value;
      const giveaway = !!document.getElementById('edit-giveaway')?.checked;
      const price = giveaway ? 0 : parseInt(document.getElementById('edit-price').value);
      const desc  = document.getElementById('edit-description').value;
      const city  = normalizeCityInput(document.getElementById('edit-bike-city').value);
      if (!title || !type || !cond || !city) { showToast('Udfyld alle påkrævede felter', 'advarsel'); return; }
      if (!giveaway && (!Number.isFinite(price) || price < 1 || price > 9999999)) {
        showToast('Angiv en gyldig pris mellem 1 og 9.999.999 kr.', 'advarsel'); return;
      }
      const accUpdates = {
        last_edited_at: new Date().toISOString(),   // se note i cykel-grenen
        category:    'tilbehoer',
        brand:       brand || '',
        model:       title,
        title:       bikeTitle(brand, title),
        type,
        price,
        is_giveaway: giveaway,
        original_price: giveaway ? 0 : undefined,
        condition:   cond,
        city,
        description: desc || null,
        is_active:   document.getElementById('edit-is-active').checked,
        feed_locked: true,
      };
      await _persistEditedListing(id, accUpdates);
      return;
    }

    const electronicRaw = document.getElementById('edit-electronic-shifting').value;
    const weightRaw     = document.getElementById('edit-weight-kg').value;
    const weightKg      = weightRaw ? parseFloat(weightRaw) : null;

    const updates = {
      // Markér at SÆLGER har rettet indholdet. updated_at kan ikke bruges til
      // det: den bumpes også af visningstælleren, den natlige feed-sync og
      // friskheds-nudgens "Aktuel"-knap.
      last_edited_at: new Date().toISOString(),
      brand:       document.getElementById('edit-brand').value,
      model:       document.getElementById('edit-model').value,
      title:       bikeTitle(document.getElementById('edit-brand').value, document.getElementById('edit-model').value),
      price:       document.getElementById('edit-giveaway')?.checked ? 0 : parseInt(document.getElementById('edit-price').value),
      is_giveaway: !!document.getElementById('edit-giveaway')?.checked,
      year:        parseInt(document.getElementById('edit-year').value) || null,
      city:        normalizeCityInput(document.getElementById('edit-bike-city').value),
      color:       (() => { const cs = getSelectedColors(document.getElementById('edit-color-grid')); return cs.length ? cs.join(', ') : null; })(),
      colors:      (() => { const cs = getSelectedColors(document.getElementById('edit-color-grid')); return cs.length ? cs : null; })(),
      description: document.getElementById('edit-description').value,
      type:        document.getElementById('edit-type').value,
      size:        document.getElementById('edit-size').value,
      size_cm:     parseInt(document.getElementById('edit-size-cm').value) || null,
      condition:   document.getElementById('edit-condition').value,
      is_active:   document.getElementById('edit-is-active').checked,
      warranty:    ((editIsAdminOther || getCurrentProfile()?.seller_type === 'dealer') ? document.getElementById('edit-warranty').value.trim() : null) || null,
      external_url: ((editIsAdminOther || getCurrentProfile()?.seller_type === 'dealer') ? document.getElementById('edit-external-url').value.trim() : null) || null,
      wheel_size:         document.getElementById('edit-wheel-size').value || null,
      frame_material:     document.getElementById('edit-frame-material').value || null,
      brake_type:         document.getElementById('edit-brake-type').value || null,
      electronic_shifting: electronicRaw === 'true' ? true : (electronicRaw === 'false' ? false : null),
      groupset:           document.getElementById('edit-groupset').value.trim() || null,
      weight_kg:          (weightKg != null && !isNaN(weightKg)) ? weightKg : null,
      motor:              document.getElementById('edit-motor').value.trim() || null,
      motor_position:     document.getElementById('edit-motor-position').value || null,
      battery_wh:         parseInt(document.getElementById('edit-battery-wh').value) || null,
      suspension:         document.getElementById('edit-suspension')?.value || null,
      geartype:           document.getElementById('edit-geartype')?.value || null,
      step_type:          document.getElementById('edit-step-type')?.value || null,
      // Manuel redigering låser annoncen, så den natlige feed-sync ikke
      // overskriver dine rettelser (kun pris opdateres for låste cykler).
      feed_locked:        true,
    };
    if (editUpgradesCtl) {
      const upg = editUpgradesCtl.get();
      updates.upgrades = upg.length ? upg : null;
    }

    if (!updates.brand || !updates.price || !updates.city) {
      showToast('Udfyld alle påkrævede felter', 'advarsel'); return;
    }
    if (!Number.isFinite(updates.price) || updates.price < 1 || updates.price > 9999999) {
      showToast('Angiv en gyldig pris mellem 1 og 9.999.999 kr.', 'advarsel'); return;
    }

    await _persistEditedListing(id, updates);
  }

  // Fælles gem-logik (både cykel og tilbehør): btnLoading, opdater bikes-rækken
  // (RPC ved admin-på-anden), stelnr-tjek, prisfald-notifikation, billed-
  // mutationer, cache-clear og genrender af relevante views.
  /* Samme regel som i sælg-flowet: prisen ryddes og deaktiveres, og en gave
     kan ikke have en førpris. Kaldes også ved åbning af modalen, så en annonce
     der allerede ER en gave viser feltet deaktiveret fra start. */
  function toggleEditGiveaway(cb) {
    const on = !!cb?.checked;
    const price = document.getElementById('edit-price');
    if (price) { price.disabled = on; if (on) price.value = ''; }
    const orig = document.getElementById('edit-original-price');
    if (orig) { orig.disabled = on; if (on) orig.value = ''; }
  }

  async function _persistEditedListing(id, updates) {
    const restore = btnLoading('edit-save-btn', 'Gemmer annonce...');
    try {
    // Hent den gamle pris så vi kan opdage et prisfald og trigge alarmer
    const { data: oldBike } = await supabase
      .from('bikes')
      .select('price, brand, model')
      .eq('id', id)
      .single();
    const oldPrice = oldBike?.price ?? null;
    let held = false;

    if (editIsAdminOther) {
      // Admin retter en forhandlers annonce → SECURITY DEFINER-RPC (omgår RLS,
      // håndhæver admin + udvidet samtykke server-side, sætter feed_locked=true).
      const { error } = await supabase.rpc('admin_update_bike', { p_bike_id: id, p_updates: updates });
      if (error) {
        showToast(error.message?.includes('opdaterede onboarding')
          ? 'Forhandleren har ikke accepteret de opdaterede onboarding-vilkår'
          : 'Kunne ikke gemme ændringer');
        console.error(error); return;
      }
    } else {
      const { data: saved, error } = await supabase.from('bikes').update(updates).eq('id', id).select('*').maybeSingle();
      if (error) { showToast(error.hint === 'listing_blocked_content' ? error.message : 'Kunne ikke gemme ændringer', 'fejl'); console.error(error); return; }
      // Under 200 kr. holder databasen annoncen tilbage (add_low_price_review.sql).
      held = !!saved?.held_for_review;
    }

    // Stelnummer: kun hvis brugeren har indtastet et (tomt = uændret).
    // Kun de sidste 4 cifre gemmes — resten kasseres og sendes ikke videre.
    const frameInput = document.getElementById('edit-frame-number');
    const frameVal = frameInput ? frameInput.value.trim() : '';
    if (frameVal) {
      supabase.functions.invoke('check-frame-number', {
        body: { bike_id: id, frame_number: frameVal },
      }).catch(() => { /* fire-and-forget */ });
    }

    // Prisfald-trigger: hvis sælgeren har sat prisen ned, send notifikation til
    // alle der watcher annoncen ved en pris HØJERE end den nye pris.
    if (!held && oldPrice != null && updates.price < oldPrice) {
      supabase.functions.invoke('notify-message', {
        body: {
          type: 'price_drop',
          bike_id: id,
          bike_brand: updates.brand,
          bike_model: updates.model,
          old_price: oldPrice,
          new_price: updates.price,
        },
      }).catch(() => { /* fire-and-forget */ });
    }

    // Billed-mutationer: kun for ejeren. Admin der retter en anden forhandlers
    // annonce rører IKKE billederne (bike_images er RLS-beskyttet, og admin-
    // rettelsen handler om specs/tekst — feed-billederne bevares som de er).
    if (!editIsAdminOther) {
    const toDelete = editExistingImgs.filter(img => img.toDelete);
    const toKeep   = editExistingImgs.filter(img => !img.toDelete);
    for (const img of toDelete) {
      const { error: delErr } = await supabase.from('bike_images').delete().eq('id', img.id).eq('bike_id', id);
      if (delErr) { showToast('Kunne ikke slette et eksisterende billede', 'fejl'); console.error(delErr); return; }
      /* Dette kald har hele tiden været her, men fejlede tavst: DELETE-
         politikken krævede at første mappeled var brugerens id, mens det for
         annoncebilleder er annonce-id'et, så den kunne aldrig matche. Hvert
         fjernet billede blev liggende i bucket'en for altid.
         harden_bike_images_bucket.sql retter politikken; her holder vi op med
         at kaste returværdien væk, så det ikke kan ske i stilhed igen. */
      if (!delErr && img.url) {
        const match = img.url.match(/bike-images\/(.+)$/);
        if (match) {
          const { error: rmErr } = await supabase.storage.from('bike-images').remove([match[1]]);
          if (rmErr) console.error('Billedet blev fjernet fra annoncen, men ikke fra Storage:', match[1], rmErr);
        }
      }
    }

    for (const img of toKeep) {
      const { error: updErr } = await supabase.from('bike_images').update({ is_primary: false }).eq('id', img.id).eq('bike_id', id);
      if (updErr) { showToast('Kunne ikke opdatere primærbillede', 'fejl'); console.error(updErr); return; }
    }

    let insertedPrimaryId = null;
    for (const item of editNewFiles) {
      const ext      = item.file.name.split('.').pop();
      const filename = `${id}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
      const { error: uploadErr } = await supabase.storage.from('bike-images').upload(filename, item.file, { contentType: item.file.type, cacheControl: '2592000' });
      if (uploadErr) { showToast('Kunne ikke uploade et billede', 'fejl'); console.error(uploadErr); return; }
      const { data: { publicUrl } } = supabase.storage.from('bike-images').getPublicUrl(filename);
      const { data: insertedRow, error: insertErr } = await supabase
        .from('bike_images')
        .insert({ bike_id: id, url: publicUrl, is_primary: item.isPrimary })
        .select('id')
        .single();
      if (insertErr) { showToast('Kunne ikke gemme uploadet billede', 'fejl'); console.error(insertErr); return; }
      if (item.isPrimary) insertedPrimaryId = insertedRow?.id || null;
    }

    const intendedPrimaryExisting = toKeep.find(img => img.is_primary)?.id || null;
    const intendedPrimaryId = insertedPrimaryId || intendedPrimaryExisting;

    const { error: resetPrimaryErr } = await supabase.from('bike_images').update({ is_primary: false }).eq('bike_id', id);
    if (resetPrimaryErr) { showToast('Kunne ikke nulstille primærbillede', 'fejl'); console.error(resetPrimaryErr); return; }

    if (intendedPrimaryId) {
      const { error: setPrimaryErr } = await supabase.from('bike_images').update({ is_primary: true }).eq('id', intendedPrimaryId).eq('bike_id', id);
      if (setPrimaryErr) { showToast('Kunne ikke gemme valgt primærbillede', 'fejl'); console.error(setPrimaryErr); return; }
    } else {
      const { data: firstImg } = await supabase.from('bike_images').select('id').eq('bike_id', id).limit(1).single();
      if (firstImg) await supabase.from('bike_images').update({ is_primary: true }).eq('id', firstImg.id).eq('bike_id', id);
    }
    } // end !editIsAdminOther image mutations

    bikeCache.delete(id);
    bikeCache.delete(Number(id));

    closeEditModal();
    if (held) showToast('Gemt. Prisen er under 200 kr., så annoncen vises, når vi har set den', 'advarsel');
    else showToast('Annonce opdateret!', 'ok');
    reloadMyListings();
    loadBikes();
    updateFilterCounts();
    // Genindlæs admin-gennemgå-listen (hvis åben) så nye værdier + 🔒 vises
    // med det samme — uanset om det var admin-på-anden eller egen feed-cykel.
    if (typeof window.reviewFeedRefresh === 'function') window.reviewFeedRefresh();

    const currentPath   = window.location.pathname;
    const bikeModalOpen = document.getElementById('bike-modal')?.classList.contains('open');
    const profileMatch  = currentPath.match(/^\/profile\/([^/]+)$/);
    const dealerMatch   = currentPath.match(/^\/dealer\/([^/]+)$/);
    const onBikePage    = pathIsBike(currentPath, id);

    if (onBikePage) renderBikePage(id);
    if (bikeModalOpen) openBikeModal(id);
    if (profileMatch && profileMatch[1] === getCurrentUser()?.id) renderUserProfilePage(profileMatch[1]);
    if (dealerMatch  && dealerMatch[1]  === getCurrentUser()?.id) renderDealerProfilePage(dealerMatch[1]);
    } finally {
      restore();
    }
  }

  return {
    getEditNewFiles,
    getEditExistingImgs,
    openEditModal,
    closeEditModal,
    renderEditExistingImages,
    renderEditNewImages,
    editSetExistingPrimary,
    editRemoveExisting,
    editPreviewImages,
    editSetNewPrimary,
    editRemoveNew,
    saveEditedListing,
    toggleEditGiveaway,
  };
}
