# CykelBørsen

> **Læs [`STRATEGI.md`](STRATEGI.md) først.** Én side om retningen. Før du bygger
> noget nyt: kan ændringen svare ja til prøven dér? Kan den ikke, så sig det
> frem for at bygge den. Filen indeholder også et `Hvad vi ikke laver`-afsnit,
> og det er den halvdel der gør den brugbar.

## Stående opgave: vurdér om opgaven er pengene værd, uopfordret

**Brugeren skal ikke selv spørge "er det værd at bruge tid på".** Hver gang en
opgave er større end en enkelt rettelse, skal svaret indeholde en vurdering
FØR arbejdet går i gang. Kort, ikke en rapport.

Vurderingen skal svare på tre ting:

1. **Hvad koster det?** Antal filer, om det rører data eller kun udseende, og
   om det kræver manuel deploy i Supabase Dashboard. Store opgaver koster også
   flere credits i chatten — det er en reel udgift for en enkeltmandsvirksomhed.
2. **Hvad er gevinsten?** Målt eller skønnet. "Sparer et sekund på forsiden" er
   et svar; "det bliver pænere" er ikke.
3. **Består den prøven i `STRATEGI.md`?** Hurtigere at få en cykel op, lettere
   at bedømme på afstand, eller dyrere at snyde. Ellers: sig nej.

**Sig nej når svaret er nej.** Det gælder også opgaver brugeren selv har
foreslået. Et ærligt "det her flytter ingenting, brug tiden på X i stedet" er
mere værd end at bygge noget der ser flittigt ud. Byg det alligevel hvis
brugeren fastholder ønsket efter at have hørt indvendingen.

**Ranger altid.** Kommer der flere fund på én gang, så list dem efter værdi
per krone og sig hvad du selv ville starte med — ikke bare hvad der findes.

Danmarks dedikerede markedsplads for køb og salg af nye og brugte cykler. Single-page vanilla JS app hostet via GitHub Pages, med Supabase som backend, Resend til e-mail og Anthropic Claude Haiku som support-bot.

> **Bemærk om forhandler-betaling**: Forhandlerregistrering er **gratis lige nu** (lancering / ramp-up-fase) — målet er at få et kritisk antal forhandlere ind først. Stripe-edge-functions (`create-checkout-session`, `create-portal-session`, `stripe-webhook`) ligger klar i `supabase/functions/` til når betalt model genaktiveres, men kaldes ikke fra `/bliv-forhandler`-flowet pt. Formularen opretter direkte en `seller_type='dealer'`-profil der venter på admin-godkendelse (manuel `verified=true`).

## Projektstruktur

```
CykelBoersen/
├── index.html          # Al HTML og modal-markup (~1.700 linjer)
├── main.js             # App-bootstrap + orchestration (~2.800 linjer — feature-logik er splittet ud i js/*.js)
├── js/                 # 36 feature-moduler (~17.000 linjer total) — se ARCHITECTURE.md
├── css/                # 9 nummererede stylesheets (01-base → 09-compare, ~11.000 linjer total)
├── CNAME               # Rest fra GitHub Pages; siden hostes af Cloudflare Pages (projekt `cykelboersen`)
├── _redirects          # SPA routing: /* → /index.html 200
├── robots.txt          # Tillader alle crawlers + sitemap-link
├── sitemap.xml         # 6 URLs (homepage, om, vilkår, privacy, kontakt, bliv-forhandler)
├── hero-v3.webp        # Hero-billede (forsiden); -m = mobil-udskæring, .jpg = fallback
├── img/brand/          # Logo (SVG + e-mail-PNG) og favicons
├── .claude/
│   └── skills/
│       └── idle-modal-debug/   # Skill: debug modals der hænger efter idle/auth-events
└── supabase/
    └── functions/
        ├── notify-message/         # E-mail notifikationer (Resend)
        ├── notify-saved-searches/  # Match nye annoncer mod gemte søgninger
        ├── delete-account/         # Cascading sletning af konto + alle data
        ├── create-checkout-session/ # Stripe subscription checkout (DORMANT — forhandler er gratis pt.)
        ├── create-portal-session/  # Stripe billing portal (DORMANT)
        ├── stripe-webhook/         # Stripe events → dealer status sync (DORMANT)
        └── chat-support/           # Claude Haiku-baseret support-bot
```

## Git

- Repository: `benkbh03/CykelBoersen` på GitHub
- Hovedgren til deploy: læs aktuel branch fra `git branch --show-current`
- Push altid til den aktuelle arbejdsgren: `git push -u origin <branch>`

## Brugerens arbejdsmiljø — VIGTIGT

Brugeren bruger **IKKE terminal/kommandolinje**. Giv altid GUI-baserede instruktioner:

- **Git-operationer** (merge, PR, push): Vis trin via **github.com**-web-UI'et, ikke `git`-kommandoer.
  Eksempel: "Gå til github.com/benkbh03/CykelBoersen → klik 'Compare & pull request' → 'Merge'."
- **SQL-migrationer**: Sig "kopier indholdet af `<fil>.sql` ind i Supabase Dashboard → SQL Editor → Run", ikke `supabase db push`.
- **Edge function-deploy**: Sig "Supabase Dashboard → Edge Functions → opret/rediger → indsæt kode → Deploy", ikke `supabase functions deploy`.
- **DNS**: Cloudflare Dashboard, ikke `dig`/`nslookup`.
- **Supabase secrets**: Dashboard → Project Settings → Edge Functions → Secrets.

Hvis et problem virkelig kræver terminal, sig det eksplicit og foreslå en GUI-vej hvis muligt.

## Deploy-tjekliste (manuel) — VIGTIGT for hver ændring

**Git push / merge deployer KUN frontend** (HTML/CSS/JS via GitHub Pages). Det
deployer IKKE database-ændringer eller edge functions — de skal køres MANUELT i
Supabase Dashboard. Derfor:

> **REGEL: Hver gang en ændring rører `supabase/sql/*.sql` eller
> `supabase/functions/*/index.ts`, SKAL svaret afsluttes med en "Deploy-tjekliste"
> der lister de præcise filer + trin. Ellers tror brugeren ændringen er live, men
> den er kun i koden.**

Deploy-tjeklisten skal altid have fire dele (udelad dem der ikke er relevante):

0. **Kør `supabase/sql/STATUS_TJEK.sql` FØRST.** Ét read-only opslag der viser
   hvad der faktisk findes i databasen lige nu. Det tager ti sekunder og fjerner
   al gætteri om hvad der er kørt.

   **Spørg ALTID om resultatet før du skriver en tjekliste.** Den 15. september
   viste tjekket at brugeren havde kørt en ÆLDRE version af en migration, som
   havde efterladt to offentligt læsbare kolonner på `profiles`. Det blev kun
   opdaget fordi tjekket blev kørt; ingen af os havde grund til at tro andet end
   at filen var ny.

   Er tjekket forældet (ny migration siden sidst), så udvid det i samme ombæring.

   **Kopiér ALTID fra rå-visningen:** `github.com/benkbh03/CykelBoersen/raw/main/<sti>`
   → Ctrl+A → Ctrl+C. GitHubs almindelige kodevisning tegner kun de linjer der
   er på skærmen, så Ctrl+A der kopierer ca. de første 100 linjer. Det kostede
   fire forsøg 30. sep. (`add_trades.sql` ×3 med "unterminated dollar-quoted
   string", `import-dealer-feed` med "Expected '}', got '<eof>'"). Fejlen ligner
   en fejl i filen, men er en afkortet kopi. Skriv rå-linket i hver tjekliste,
   og bed brugeren tjekke at sidste linje i editoren passer med filens længde.

1. **SQL** (hvis `supabase/sql/` rørt): "Kopiér indholdet af `supabase/sql/<fil>.sql`
   (rå-linket ovenfor) → Supabase Dashboard → SQL Editor → Run." Indsæt SQL'en inline i svaret så den er
   nem at kopiere. Alle migrationer er idempotente (`IF NOT EXISTS`) = sikre at køre igen.

   **En migration skal kunne opgradere fra sin egen tidligere version.** Ændrer
   du en fil der allerede kan være kørt, så skriv et afsnit der rydder op efter
   den gamle udgave, og som gør ingenting hvis den aldrig blev kørt. Pas på
   rækkefølgen: en trigger der henviser til en kolonne, skal skrives om FØR
   kolonnen droppes, ellers fejler hver eneste skrivning til tabellen.
2. **Edge functions** (hvis `supabase/functions/` rørt): list hvilke functions + 
   "Supabase Dashboard → Edge Functions → vælg function → indsæt HELE filens indhold → Deploy."
   Tilbyd at indsætte den komplette aktuelle fil (brugeren copy-paster hele indholdet —
   giv aldrig kun en diff medmindre brugeren bekræfter at den forrige version er deployet).
3. **Merge + hard-refresh**: github.com/benkbh03/CykelBoersen → Compare & pull request →
   Merge → Ctrl+Shift+R.
4. **Kør STATUS_TJEK igen bagefter.** Det er kvitteringen. "Det er deployet" er
   ikke et svar; en række med `OK` er.

**Edge functions der findes (alle kræver manuel deploy):** `notify-message`,
`notify-saved-searches`, `notify-followers`, `delete-account`, `chat-support`, `smart-filter`, `suggest-listing`,
`admin-create-bike`, `admin-invite-dealer`, samt DORMANT Stripe-functions.
`notify-message` og `smart-filter` skal have "Verify JWT" **slået fra** (anonyme besøgende).
**Mails** bygges KUN af `supabase/functions/_shared/email.ts` (layout, knap, annoncekort,
afsender, tekstudgave). `notify-message`, `notify-saved-searches`, `notify-followers` og
`import-dealer-feed` importerer den, så den skal med ved hver deploy af dem (i Dashboard:
tilføj filen som `_shared/email.ts`). Skriv aldrig mail-HTML i hånden i en function, og
escape al tekst fra brugere og annoncer med `esc()`. Ingen emoji eller pile i emne og knap.

**SQL-migrationer:** alle ligger i `supabase/sql/`. Filnavn = hvad de gør
(fx `add_suspension.sql`, `add_ebike_fields.sql`, `add_search_logs.sql`).

**Nye tabeller: GRANT i samme fil (fra 30. okt. 2026).** Supabase giver ikke
længere nye tabeller i `public` adgang til Data API'et af sig selv. Uden GRANT
svarer supabase-js "permission denied", også til edge functions med
service-nøglen. De 30 tabeller der fandtes 20. okt. beholder deres grants. En
migration der opretter en tabel, skal i samme fil:

```sql
ALTER TABLE public.x ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.x FROM anon, authenticated;        -- start fra nul
GRANT SELECT, INSERT ON public.x TO authenticated;      -- kun det frontenden bruger
GRANT ALL ON public.x TO service_role;                  -- edge functions
```

- **anon får kun noget hvis siden virkelig læses uden login** (fx annoncer). Aldrig `GRANT ALL ... TO anon`, og aldrig på en tabel med persondata. GRANT åbner døren, RLS vælger rækkerne; begge skal være på plads.
- Skal en kolonne ikke kunne læses eller skrives fra browseren, så giv kolonne-GRANTs (`GRANT SELECT (a, b)`, `GRANT UPDATE (a)`), som på `profiles` og `buy_requests`. En tabel der kun bruges af edge functions, får kun `service_role`.
- `node scripts/check-sql-grants.mjs` (kører i `check-content.yml` på hver PR) fejler hvis en ny tabel mangler RLS eller en GRANT til `service_role`, eller giver `GRANT ALL` til anon. Hvad anon og authenticated skal have, kan scriptet ikke afgøre: det er dit ansvar. Sæt aldrig en ny tabel på scriptets undtagelsesliste.

## Før-deploy-tjekliste (manuel — de spørgsmål kode ikke kan svare på)

Der er bevidst **ingen agent** til denne liste. Backup, genoprettelse og
rollback står ikke i repoet, så en agent ville svare "kunne ikke afgøres" på
halvdelen hver gang, og så holder man op med at læse den.

Gå den igennem selv før en større ændring:

- [ ] **Består ændringen prøven i `STRATEGI.md`?** Gør den det hurtigere at få en cykel op, lettere at bedømme en cykel eller sælger på afstand, eller dyrere at snyde? Hvis ingen af delene: hvorfor bygger vi den?
- [ ] **Kritiske flows afprøvet på mobil:** opret bruger → opret annonce → bliv kontaktet → markér som solgt. Hele vejen, uden at springe over.
- [ ] Er der en **migration** i denne ændring? Kan den rulles tilbage, og hvordan?
- [ ] **Hvornår blev der sidst taget backup**, og er en genoprettelse nogensinde gennemført? En backup der aldrig er testet, er ikke en backup.
- [ ] Kan denne **deployment rulles tilbage** på under fem minutter?
- [ ] Nye **tredjepartskald der koster penge pr. kald**? Er der rate limiting OG budgetalarm på dem?
- [ ] Nye **miljøvariabler** som produktionen ikke kender endnu? (Edge functions fejler tavst uden dem.)
- [ ] Nye **persondata eller ny underleverandør**? Hvis ja: kør `gdpr-update`-skillen.
- [ ] Er en funktion **fjernet eller ændret**? Søg efter dens løfter i UI-teksten ("tjekkes", "prioriteret", "verificeret"). Teksten må ikke love mere end koden gør.
- [ ] `console.log` med persondata, efterladte `TODO`'er eller **udkommenteret sikkerhedskode** i diffen?
- [ ] Er `supabase/sql/CURRENT_POLICIES.md` stadig aktuel? Har ændringen rørt en RLS-politik, er facitlisten forældet, og `rls-og-autorisation` arbejder i blinde næste gang.

## Agenter og skills (`.claude/`)

| Navn | Type | Hvornår |
|---|---|---|
| `rls-og-autorisation` | agent | Når et skrivende Supabase-kald, en RLS-politik eller en edge function ændres |
| `filter-konsistens` | agent | Når et filter tilføjes eller ændres, eller mistænkes for kun at virke nogle steder |
| `trust-safety` | skill | Bevidst og sjældent: gennemgang af misbrugsmønstre |
| `gdpr-update` | skill | Når en ændring rører persondata |
| `mobile-native` | skill | Platformlaget på telefonen: hover der hænger, safe areas, `100vh`, scroll i modaler. Supplerer `mobile-audit` (layout). Tredjeparts-skill (MIT), husreglerne øverst i filen vinder |
| `sql-migration`, `cache-bump`, `mobile-audit`, `responsive-first` m.fl. | skills | Se `.claude/skills/` |

Agenterne er **læse-only med vilje**. En reviewagent der kan redigere, risikerer
at "løse" et manglende `WITH CHECK` ved at fjerne politikken.

### Foreslå en ny agent når et mønster gentager sig

**Stående opgave: bemærker du at den samme fejltype er dukket op igen, så sig
det og foreslå hvad vi gør ved den.** Vent ikke på at blive spurgt.

Men hold baren, ellers bliver det støj. Alle tre skal være opfyldt:

1. **Fejlen er tavs.** Den melder sig ikke selv. Et crash eller en hvid skærm
   bliver rapporteret samme dag og har ikke brug for en vagthund.
2. **Den er set mindst to gange.** Én forekomst er et uheld.
3. **Den kan afgøres fra repoet.** Kræver svaret adgang til noget uden for
   koden — backup, en konto, en faktura — så er det en tjeklistelinje, ikke en
   agent.

**En agent er sidste udvej, ikke første.** Spørg i denne rækkefølge:

- Kan fejlen gøres **umulig**? Én delt funktion frem for fire kopier. Det var
  svaret på EXIF-stripningen: `js/image-strip.js` findes, fordi fire kopier af
  samme afkodning havde drevet fra hinanden. Nu kan de ikke.
- Kan den fanges af en **constraint eller en trigger**? Databasen glemmer ikke.
- Kan den fanges af **én linje i en tjekliste**? Billigst af alt.
- Først derefter: en agent.

Foreslå aldrig en agent uden at nævne hvad den koster at holde ved lige. Vi har
lige set hvad der sker når `CURRENT_POLICIES.md` forældes: agenten peger den
forkerte vej, og ingen opdager det.

### Mønstre set mere end én gang

Føj til listen når et nyt dukker op, så tælleren overlever mellem sessioner.

| Mønster | Set | Status |
|---|---|---|
| Kontrol kun i frontenden, ikke i databasen | Mange (`hasTraded`, filter-guards, `validateImageFile`, mærke/model "null") | Delvist lukket med triggere. `hasTraded` lukket 29. sep. med `trades` + `require_trade_before_review`. Tjek altid om en ny regel også findes server-side |
| Sletning der kun rammer rækker, ikke Storage | 3 (`delete-account`, `admin-actions`, `listing-edit`) | Lukket. Samme `emptyPrefix`-mønster begge steder |
| Samme felt under to navne eller typer i to filer | 2 (`maxWeight`/`maxWeightKg`, `electronicShifting` bool/streng) | Lukket med `normalizeFilters()` i begge matchere |
| Databasen er ikke i den tilstand koden tror | 3 (`harden_uploads_and_cleanup.sql` skrevet 16. okt. og aldrig kørt, opdaget 19. okt.: avatar-bucket stadig uden grænser · `harden_bike_images_bucket.sql` skrevet og aldrig kørt, åben i to døgn · `add_moderation_log_and_suspension.sql` kørt i en ÆLDRE udgave end den i repoet, opdaget 15. sept.) | **Lukket med et værktøj, ikke med god vilje.** `supabase/sql/STATUS_TJEK.sql` er ét read-only opslag der viser hvad der faktisk findes. Kør det FØR du skriver en deploy-tjekliste og IGEN bagefter. Anden forekomst var værre end den første: filen var kørt, så alle antog den var på plads, men den udgave der blev kørt efterlod to offentligt læsbare kolonner på `profiles`. En fil kan være kørt i en forældet version |
| `el.hidden = true` gør intet, fordi en forfatter-`display` slår browserens `[hidden]`-regel | 2 (`.browse-cat-wrap`, `.fb-arrow`) | Har en klasse en `display`-erklæring OG bliver skjult via `.hidden`, SKAL der være en `[hidden]{display:none !important}` ved siden af. Test på `getComputedStyle(el).display`, ikke på `el.hidden` — egenskaben er sand, mens elementet stadig står på skærmen |
| Samme side under flere adresser, med og uden afsluttende skråstreg | 5 (canonical og sitemap i august · routeren 9. sep. · interne links 9. sep. · JSON-LD-`url` i syv filer 25. sep. · annoncekortenes `href="${bikePath(b)}"` og adresselinjen på annoncesiden 27. okt.: 17 annoncer indekseret to gange) | Delvist lukket. `bikePath()` giver stien UDEN skråstreg (routeren bruger den); i et `href` og i adresselinjen skal der `/` efter. Reglen er `canonicalUrl()` i `js/utils.js`, med kopier i `scripts/prerender.mjs` og `scripts/generate-sitemap.mjs`. Byg aldrig `${BASE_URL}/sti` i hånden, heller ikke i JSON-LD: kald `canonicalUrl` eller slut stien med `/`. Fejlen er tavs i ugevis og dukker først op i Search Console som "Alternate page with proper canonical tag" eller "Page with redirect" |
| Cache-versionen bumpet ét sted, men ikke det andet — og siden: håndbumpen giver merge-konflikt mellem parallelle PR'er | 3 + mange konflikter (`sed` matchede ikke ×2; bootstrap-`V` stod på `20260830b` mens CSS var nået til `w` · okt.: næsten hver PR konfliktede på `data-asset-v`-linjen) | **Lukket, 14. okt.: versionen sættes automatisk.** `scripts/stamp-asset-version.mjs` kører i `sitemap.yml` efter hver merge til main og skriver en hash af `css/`, `js/`, `main.js` og `partials/` i `<html data-asset-v>` og CSS-linkenes `?v=`. Bootstrap'en, `ASSET_VERSION` og `main.js`' config-import læser attributten. PR'er må ikke røre versionen; `check-content.yml` afviser en PR der gør |
| Ny eksport i et EKSISTERENDE modul, som en ændret fil importerer statisk — eller en CSS-klasse fjernet, som et cachet JS-modul stadig skriver | 4 (3. nov.: smart søgnings log fik aldrig antal cykler, fordi en cachet `bikes-list.js`/`smart-filter.js` ikke sendte det; løst ved at omdøbe til `-v2` · 11. okt.: `dawa-autocomplete.js` skrevet om til en lokal byliste, men en cachet udgave spurgte stadig den lukkede DAWA, så /me/rediger viste "Ingen byer fundet" efter deploy; løst ved at omdøbe filen · 6. okt.: `.price-reduced-card-badge` fjernet fra CSS, men cachet `bikes-list.js` lavede stadig mærket, som blev ustylet og fyldte kortbilledet · 25. sep.: `iconSearch` m.fl. lagt i `utils.js`; ny `main.js?v=…` mødte en cachet gammel `utils.js` → "does not provide an export named" → hele siden død) | **Regel:** statiske imports (`from './utils.js'`) har ingen `?v=` i URL'en, så browser og Cloudflare kan levere en gammel udgave i timevis efter deploy. Tilføj aldrig en eksport til et eksisterende modul og importér den i samme deploy. Læg nye eksporter i en **ny fil** (ingen gammel udgave kan ligge i en cache), eller gør importen dynamisk med `?v=${ASSET_VERSION}`. Det gælder også en rettelse der KUN ændrer adfærd i et statisk importeret modul: brugeren får den gamle adfærd. Skal rettelsen nå ud med det samme, så giv modulet et nyt filnavn og lad det gamle re-eksportere et par uger. Fejlen ses ikke lokalt eller i en ren browser, kun hos besøgende med cache. **Samme regel modsat vej:** fjern aldrig CSS for en klasse som JS skriver i samme deploy som JS'en holder op med at skrive den; lad en `display:none`-regel stå et par uger |
| Persondata læsbar med den offentlige nøgle, fordi RLS styrer rækker og ikke kolonner | 2 (15. sep.: `suspended_*` lagt på `profiles` · 12. okt.: e-mail på alle 43 brugere, CVR, ID-dokumentsti og Stripe-id'er på `profiles`) | **Lukket med standard-afvisning.** `profiles` har nu kolonne-GRANTs, så en ny kolonne er skjult indtil den bevidst gives fri (`hide_private_profile_columns.sql`). STATUS_TJEK række 64 viser om de ti er skjult. Ny tabel med persondata: tænk på kolonnerne, ikke kun på rækkerne |
| UI-tekst lover noget koden ikke gør | 2 (26. sep.: "Prioriteret placering i søgning" på /bliv-forhandler/, men forhandlere sorteres som alle andre · "tyveri-tjekkes" ved stelnummer-feltet, men opslaget blev fjernet) | Begge rettet. Tavs fejl: ingen crash, men en løgn over for brugeren, og STRATEGI.md siger "vi skal ikke lade som om". Ikke en agent endnu: **én tjeklistelinje** i før-deploy-listen. Når en funktion fjernes eller ændres, så søg efter dens løfter i UI-teksten (`grep -rn` på funktionens navn i `js/`, `partials/`, `index.html`) |
| Billede uploadet uden om `toStrippedBlob` | 2 (før okt.: fire kopier af komprimeringen havde hver en genvej der returnerede originalen, og profilbilleder blev slet ikke renset; løst med `js/image-strip.js` · 2. nov.: sælg-flowet lagde originalfilen i listen, og `uploadImages()` sendte den uændret til den offentlige bucket. Scanningen fandt 7 filer med GPS fra 3 annoncer og 122 med kamera/dato) | Rettet i sælg-flowet: `js/sell-image-prep.js` renser ved modtagelsen, så listen kun indeholder rensede filer. Tavs fejl: billedet ser ens ud med og uden GPS. **Billigste vagt efter stigen: gør det umuligt.** Én upload-funktion til `bike-images` i en ny fil, der selv kører `toStrippedBlob` lige før `upload()`, og en linje i `check-content.yml` der afviser `.from('bike-images').upload(` alle andre steder. Koster fire kaldesteder at flytte (`image-upload.js` ×2, `listing-edit.js`, `rental-create.js`) og én ekstra afkodning af et billede på 1200 px pr. upload. Ingen agent: fejlen kan afgøres i koden, men den kan gøres umulig, og det er billigere |

## Kodestil og filstruktur

Når ny funktionalitet tilføjes: **opret en ny fil** i `js/` frem for at udvide eksisterende filer. Filer bør holdes under ~400 linjer. Eksportér funktioner og importér dem i `main.js` (eller den relevante modul). Husk at eksportere nye `onclick`-handlere til `window` i `main.js`.

### Cache-version: rør den ikke

**En PR må aldrig ændre `data-asset-v` eller CSS-linkenes `?v=` i `index.html`.**
Versionen sættes automatisk af `scripts/stamp-asset-version.mjs`, som
`sitemap.yml` kører efter hver merge til main: en hash af indholdet i `css/`,
`js/`, `main.js` og `partials/`. Bumpede hver PR i hånden, konfliktede alle
åbne PR'er med hinanden på samme linje. `check-content.yml` fejler en PR der
ændrer versionen; ret den tilbage til mains værdi. Et nyt CSS-link skrives
med den version de andre links har; scriptet retter den ved merge. Kører
`cache-bump`-skillen, så er det for at forklare dette, ikke for at bumpe.

### Design-tokens og ikoner

**Al styling bruger kun tokens fra `css/tokens.css`. Ingen emojis i UI. Ingen hårdkodede px-værdier til tekst, radius eller farver.**

- Tekst: `--text-xs` (12) · `--text-sm` (14) · `--text-base` (16) · `--text-lg` (20) · `--text-xl` (28) · `--text-2xl` (40). Intet under 12 px, bortset fra `--text-2xs` (11) på mærkater oven på billeder.
- Vægt: `--weight-regular` · `--weight-semibold` · `--weight-heavy`. Kun de tre: Archivo er variabel, så 500 og 700 tegnes som egne vægte. De ca. 190 steder blev ryddet 30. okt., og `check-content.yml` afviser en PR med `font-weight` 500/700/bold. Knapper, faner og små labels er halvfede; links, felter og filtervalg (chips) er almindelige; fed kun til sideoverskrifter, priser og initialer. Radius: `--radius-sm` · `--radius-md` · `--radius-full`. Afstand: `--space-1` … `--space-16` (4-px-skala).
- Farver: `--forest`, `--cream`, `--sand`, `--rust`, `--green`, `--charcoal`, `--muted` m.fl. i `tokens.css`; tilstandsfarver (`--success`, `--error`, `--gold` …) i `01-base.css`.
- Ikoner: inline SVG via `iconX()` i `js/utils.js` og `js/ui-icons.js` (Lucide-stil, `currentColor`); i statisk HTML en `<svg class="ui-icon">`. Annoncekort uden billede bruger `noImagePlaceholder()` fra `js/ui-icons.js`.
- Admin-panelets ⚙️ er den eneste tilladte emoji. Besked-konventionerne (💰/✅/✉️ i beskedindhold) er data, ikke UI, og er undtaget.
- **Status:** Ældre CSS har stadig værdier uden for skalaen. Reglen gælder al ny og ændret kode; ryd op i den blok du alligevel rører. Tekststørrelser er ryddet i `06-profile-page.css` og `08-dealer-extras.css` (9. okt., snappet til nærmeste token; alt over 42 px er ikoner og står urørt). Tilbage: ca. 650 i de øvrige filer. `--space-5` (20 px) blev tilføjet 9. okt.; før det gav `var(--space-5)` tavst ingen afstand.

**Udtryk (gælder ny og ændret kode; ældre kode er IKKE ryddet op, se status):**
- Ingen pile (→ ← ↓) i linktekster. Eneste undtagelse er "← Tilbage".
- Små overskrifter er almindelig tekst i `--weight-semibold`: ingen versaler, ingen `letter-spacing`.
- Hover på knapper og kort er et farveskift. Intet `translateY`-løft.
- **Én orange knap pr. synligt område.** To orange knapper oven over hinanden (fx "Tilbyd" og "Send" når et panel åbner) er AI-skabelon og tager kraften fra handlingen. Åbner en knap et panel med sin egen orange knap, så skjules den første, og panelet får et "Annullér"-link (brugeren, 18. okt.).
- Ingen farvede `box-shadow` (orange glød) og ingen guldgradienter. Skygger er neutrale.
- **Én skrift: Archivo** (`--font-sans` i `tokens.css`), selvhostet variabel font i `/fonts` via `css/00-fonts.css`. Sideoverskrifter (fra ca. 22 px), priser og logo: `--weight-heavy` (800) + `letter-spacing: -0.02em`. Alt mindre (korttitler, sektionsoverskrifter, mærkater): `--weight-semibold` uden `letter-spacing`. Et kort har ét tungt element, prisen (5. okt.: heavy overalt var det der fik siden til at se genereret ud). Brødtekst: 400. Skriv aldrig et fontnavn i CSS eller inline-styles; brug `var(--font-sans)`. Hent aldrig fonte fra fonts.googleapis.com: det sender besøgendes IP til Google før cookie-samtykke. Tjek: `grep -rniE "fraunc[e]s|dm[ ]sans" --exclude-dir=.git .` skal give 0 (de prerendrede sider bygges om af workflowet ved merge) (fase 4b, 26. sep.).
- **Logo:** ordmærket "cykelbørsen", hvor ø'et er en kursgraf. Markup: `logoHtml({ variant })` i `js/logo.js` (`light` = mørk tekst, `dark` = lys tekst på mørk grund); header og footer har samme markup statisk i `index.html`, så logoet står der fra første tegning. CSS: `.logo` i `01-base.css` (28 px header, 22 px mobil, 24 px footer). Som fil: `img/brand/logo-light.svg`/`logo-dark.svg` (bogstaverne er paths, ingen `<text>`), og `logo-dark-email.png` til e-mails (Gmail/Outlook viser ikke SVG). Favicons: `img/brand/` (SVG fra 32 px, forenklet 16 px i `.ico`/PNG); `/favicon.ico` og `/apple-touch-icon.png` i roden er kopier, fordi browsere henter dem derfra som standard.
- **Hero'en med foto bliver** på forsiden. En version uden hero blev bygget og sammenlignet 26. sep.; brugeren foretrak hero'en. Foreslå ikke at fjerne den uden en ny grund.
- Annoncekortets sælgerlinje bygges af `cardSellerLine()` i `js/card-seller.js`, aldrig i hånden. Én linje (navn + by) på desktop, to på kort under 480 px.
- **Status (26. sep.):** Emojis og pile i knap- og linktekster er fjernet fra alle sider undtagen admin. Tilbage står bevidst: beskedkoderne (💰 ✅ ✉️) i selve beskedindholdet i databasen (UI'et viser dem ikke som emoji: `previewHTML()` i `js/inbox.js` fjerner koden og tegner et SVG-flueben), prisfald-mærkets `↓` (betyder "faldet") og admin. Hover-løft, farvede skygger og guldgradienter er væk (fokus-ringe og puls-animationer er skovgrønne). **Tilbage:** ca. 30 versal-overskrifter (filterpanelet og /cykelagenter/ er ryddet). Ryd op i den blok du alligevel rører.
- "Sådan virker det"-sektioner er en nummereret liste (`<ol class="num-steps">`), ikke kort med ikoner.

## Teknologier

- **Frontend**: Vanilla JS (ES modules via CDN), HTML, CSS — ingen frameworks
- **Kort**: Leaflet 1.9.4 (via CDN) til kort-visning af annoncer
- **Backend**: Supabase (auth, Postgres, Realtime, Edge Functions, Storage)
- **Betaling**: Stripe (subscription checkout + billing portal + webhooks)
- **E-mail**: Resend SMTP via Supabase Edge Functions
- **Support-bot**: Anthropic Claude Haiku via `chat-support` edge function
- **Hosting**: GitHub Pages (custom domain)

## Arkitektur og mønstre

### Modaler (id'er fra `index.html`)
- `user-profile-modal`, `dealer-profile-modal`, `all-dealers-modal` — profil-visninger
- `edit-modal` — rediger annonce (opret annonce sker på `/sell`; den gamle `#modal` er fjernet 27. sep.)
- `login-modal`, `reset-modal` — auth
- Mine indstillinger er en side, `/me/rediger` (`js/profile-edit-page.js`), ikke en modal (11. okt.)
- `bike-modal`, `map-bike-modal` — annonce-detaljer
- `inbox-modal` — indbakke med tråde
- `share-modal`, `report-modal` — deling og rapportering
- `admin-modal` — admin-panel
- `listing-success-modal` — bekræftelse efter oprettelse
- `rate-now-modal` — vurdering efter handel
- `delete-account-modal` — kontosletning

Z-index hierarki (stigende prioritet):
- `.modal-overlay` base: 1500
- `#user-profile-modal`, `#dealer-profile-modal`: 2000
- `#bike-modal`, `#map-bike-modal`: 2500
- `#login-modal`, `#share-modal`, `#report-modal`: 3000
- `#buyer-picker-modal`: 5000
- `.toast`: 10000

De fleste modaler bruger `style.display = 'flex'` / `'none'`. `bike-modal`, `map-bike-modal`, `admin-modal`, `edit-modal`, `login-modal`, `inbox-modal`, `share-modal` bruger `classList.add/remove('open')`. `document.body.style.overflow = 'hidden'` ved åbning, `''` ved lukning. Global `Escape`-lytter lukker den øverste åbne modal.

### Routing (pathname-baseret)
- `navigateTo(path)` → `history.pushState`, derefter `handleRoute()`
- `handleRoute()` læser `location.pathname` og ruter til `renderBikePage`, `renderUserProfilePage`, `renderDealerProfilePage`, `renderMyProfilePage`, `renderSellPage`, `renderBecomeDealerPage`, `renderDealersPage` m.fl.
- Annonceadresser er `/bike/<mærke-model>-<første 8 tegn af id>` og bygges KUN af `bikePath(b)` i `js/bike-url.js` (bruges også af prerender og sitemap). Byg aldrig `/bike/${id}` i hånden. Den gamle `/bike/<uuid>` virker stadig: routeren slår begge former op, `renderBikePage` retter adresselinjen til den pæne, og prerender skriver en videresendelsesside på den gamle adresse (e-mails fra edge functions bruger den stadig)
- Backward-compat: gamle hash-URLs `#/bike/123` konverteres til `/bike/123`
- `?bike=ID` i query → auto-åbner bike-modal
- `?inbox=true` → auto-åbner indbakke
- Supabase hash params: `type=signup` (bekræft email) og `type=recovery` (reset password)
- Stripe returnerer `?dealer_success=true` eller `?dealer_cancel=true`

### Top-navigation (simplificeret)
- Nav-links: **Forhandlere** (→ `/forhandlere`) + **+ Sæt til salg** + inbox + avatar
- `Annoncer`- og `Om os`-links er fjernet: forsiden viser annoncer direkte, Om os ligger i footer
- `/forhandlere` er en dedikeret side (`renderDealersPage()`) med GPS-afstand, rating og sort

### Forhandler-side (`/forhandlere`)
- `renderDealersPage()` henter forhandlere + bikes + reviews parallelt
- State i `_dealersPageData` = `[{ dealer, bikeCount, avgRating, ratingCount, distKm }]`
- `toggleDealerGPS()` — henter brugerens position, geokoder alle forhandlere (præcis adresse via `geocodeAddress`, by-fallback via `geocodeCity`), auto-skifter sortering til "Tættest"
- `sortAndRenderDealers()` — sort options: Flest cykler | Tættest | Bedste rating
- `buildDealerCardFull(dealer, bikeCount, avgRating, ratingCount, distKm)` — kort med distance-badge, stjerner og Google Maps-chip
- Kortene har en forest→rust gradient-stribe i toppen

### XSS-sikkerhed
Brug ALTID `esc()` til al bruger-genereret tekst før den sættes i HTML:
```js
${esc(b.description)}          // Beskrivelser
${esc(msg.content)}            // Beskeder
${esc(r.comment)}              // Anmeldelser
esc(query)                     // Søge-input i autocomplete
```
For beskrivelser med linjeskift: `esc(b.description).replace(/\n/g, '<br>')`.
Avatar-URLs valideres via `safeAvatarUrl(url)` — tillader kun `https:`.

### Hjælpere
```js
esc(str)                          // Escaper HTML — forhindrer XSS
safeAvatarUrl(url)                // Validér avatar-URL (kun https)
retryHTML(msg, fnName)            // Fejl-HTML med "Prøv igen"-knap
debounce(fn, ms)                  // Debounce funktion
showToast(msg)                    // Toast-notifikation (z-index: 10000, 3.5s)
btnLoading(id, label)             // Deaktivér knap + spinner; returnér gendan-fn
trapFocus(modalEl)                // Focus trap for Tab-navigation
enableFocusTrap / disableFocusTrap(modalId)
formatLastSeen(dateStr)           // "Aktiv for 5 min. siden"
haversineKm([lat,lon],[lat,lon])  // Afstand mellem to koordinater
renderMessages(messages, isSeller, bikeActive, isInbox)  // Fælles besked-renderer
updateSEOMeta(description, canonicalPath)   // Opdatér meta-tags ved routing
```

### Beskeder og handel
- `sendReply(isInbox)` — ét unified svar-funktion for begge indbakker
- `acceptBid(content, isInbox)` — ét unified bud-accept for begge kontekster
- `renderMessages(data, isSeller, bikeActive, isInbox)` — fælles besked-renderer
- State: `activeThread` (bike-modal kontekst) og `activeInboxThread` (indbakke-modal kontekst)
- Realtime: `startRealtimeNotifications()` subscriber til `messages INSERT` via `supabase.channel('new-messages-<userId>')` og viser toast + badge-update

### Vurderingssystem
- Brugere kan kun vurdere hinanden efter en reel handel
- En handel er en række i `trades` med status `gennemført` | `annulleret` (`add_trades.sql`, 29. sep.). Databasen opretter den, når annoncens sælger sender ✅-beskeden til en bruger der har skrevet om annoncen; frontenden opretter aldrig handler. Sættes en solgt annonce aktiv igen, annulleres handlen og `sold_via` nulstilles
- Læs handler via `js/trades.js` (`fetchTradesFor`, `findCompletedTradeWith`), aldrig ved at søge i beskeder. `require_trade_before_review` kræver en gennemført handel og sætter `reviews.trade_id`; vurderinger på annullerede handler er skjult via RLS (`review_trade_visible`)
- To veje til handel: accepter bud (`js/inbox.js`) og "Sæt solgt" → buyer-picker modal (`js/sold-actions.js`). Begge sender ✅-beskeden, og den SKAL starte med ✅ og indeholde "accepteret"
- Efter handel åbnes købers profil automatisk med vurderingsformular i fokus (`openUserProfileWithReview`)

### Sælgertype-kontrol
- Privatpersoner kan IKKE skifte til forhandler via profil-dropdown
- Forhandleroprettelse sker KUN via "Bliv forhandler"-flowet (`/bliv-forhandler`)
- `saveProfile()` låser `seller_type` til nuværende værdi
- **Lige nu (gratis-fase)**: `submitDealerApplication()` opretter `seller_type='dealer'` med `verified=false`. Admin godkender manuelt via admin-panelet (sætter `verified=true`).
- **Når Stripe-modellen genaktiveres**: redirect til `create-checkout-session` efter formular-submit, og `stripe-webhook` sætter `verified=true` ved vellykket `checkout.session.completed`. Stripe-functions er stadig i `supabase/functions/` — klar til reaktivering.

### Sporing af forhandler-leads
- `/bliv-forhandler` capturer `utm_source`, `utm_medium`, `utm_campaign`, `utm_content` + `document.referrer` ved sidevisning og gemmer i `sessionStorage` under nøglen `dealer_signup_source`.
- UTMs sendes med i `notify-message`-payload som `source`-objekt → admin-emailen viser kilde + kampagne for hver ny forhandleransøgning.
- `window.dataLayer.push({ event: 'view_become_dealer' | 'submit_dealer_application', ...source })` så HubSpot/GA4-tracking automatisk plukker events op når en tracking-snippet senere tilføjes til `index.html`.
- Brug fx `?utm_source=hubspot&utm_campaign=dealer_invite_v1` på links i mail-kampagner for at kunne se konvertering pr. kanal.

### Fejl-HTML med "Prøv igen"-knap
```js
list.innerHTML = retryHTML('Kunne ikke hente X.', 'loadX');
```

### Notifikationer (fire-and-forget)
```js
supabase.functions.invoke('notify-message', {
  body: { type: 'TYPE', ...payload },
}).catch(() => {});
```
`notify-message`-typer: `'message_id'`, `'bid_accepted'`, `'listing_liked'`, `'report_listing'`, `'id_approved'`, `'id_rejected'`, `'contact_form'`.
`notify-saved-searches` kaldes ved ny/re-aktiveret annonce — matcher mod `saved_searches` og sender e-mail til hver matchende bruger (max 1 pr. 24h pr. søgning).

### Globale variabler (øverst i `main.js`)
- `currentUser` — Supabase auth user
- `currentProfile` — Profil fra `profiles`-tabellen
- `_userSavedSet` — Set af brugerens gemte bike-ID'er (opdateres ved `loadBikes`/`toggleSave`)
- `bikeCache` — `Map` til in-memory bike-data (forhindrer dobbelt-fetch ved tilbage-navigation)
- `_bikeModalToken`, `_userProfileToken`, `_dealerProfileToken` — stale-request guards: hver modal-open inkrementerer sit token, async responses tjekker at token stadig matcher før render
- `activeThread` / `activeInboxThread` — aktiv beskedtråd-kontekst
- `bikesOffset`, `filterOffset`, `currentFilters`, `currentFilterArgs` — paginering og aktuelt filter-state
- `userGeoCoords`, `activeRadius` — GPS-position og "nær mig"-radius
- `_dealersPageData`, `_dealerGPSActive`, `_dealerGPSCoords` — state for `/forhandlere`-siden
- `selectedFiles`, `editNewFiles`, `editExistingImgs` — upload-state for create/edit modaler
- `chatHistory`, `chatOpen` — support-chat widget state
- `askedAvailableSet` — bikes hvor bruger allerede har spurgt "er den stadig til salg?"
- Modale kontekst-vars: `_reportBikeId`, `_reportBikeTitle`, `currentShareBikeId`, `_ratingModalUserId`
- `_realtimeChannel` — aktuel Supabase realtime-kanal
- `_focusTrapCleanup` — Map<modalId, cleanupFn>

### Window-eksporter
Alle funktioner der kaldes fra HTML `onclick` skal eksporteres nederst i `main.js`:
```js
window.functionName = functionName;
```
Eksporter er samlet i blokke omkring linje 4184, 5433-5537, 5829-5838 og 6350-6351. Glem ikke at tilføje nye window-eksporter når du introducerer nye `onclick`-handlere.

## Performance-mønstre

### Session og data-refresh
- `visibilitychange` listener refresher session + `loadBikes()` når tab aktiveres (500ms debounce)
- Refresh-guards: `REFRESH_THROTTLE_MS = 5000`, `_refreshInProgress` concurrent-guard, `_isAnyModalOpen()` skip-guard
- `onAuthStateChange` bruger `_hasHadSession`-flag: token-refresh pseudo-`SIGNED_IN` opdaterer KUN `currentUser` — ingen sideeffekter
- `SIGNED_OUT` → `window.location.href = window.location.pathname` for at rydde stale state
- `checkSavedSearchNotifications()` køres efter rigtigt login og bruger `localStorage` `ss_checked_<userId>` som cursor
- `updateFilterCounts()` kaldes KUN ved initial load og efter mutationer — IKKE på tab-fokus

### Database-queries
- `loadBikes()` bruger `.eq('is_active', true)` — henter kun aktive annoncer
- Brug specifikke `.select()` felter i stedet for `select('*')` for at reducere data
- `loadBikesWithFilters()` og `loadBikes()` skal have identiske `profiles(...)` felter inkl. `verified, id_verified, email_verified, last_seen, address` (address bruges til præcis GPS-distance for forhandlere)
- `loadInitialData()` kører `loadDealers` + `updateFilterCounts` parallelt (2 queries i stedet for 4)

### Geocoding og "Nær mig"-filter
- `geocodeCity(city)` — DAWA `/steder` API, by-center. Cache i `_geocodeCache` localStorage
- `geocodeAddress(address, city)` — DAWA `/datavask/adresser` for præcis koordinat. Bruges til forhandler-adresser
- Bike-cards får data-attributter: `data-city`, `data-address` (kun dealers), `data-seller-type`
- `applyNearMeFilter()` bruger `geocodeAddress` for dealers med adresse, `geocodeCity` for private. Sorterer DOM efter afstand (nærmeste først). "~" prefix indikerer ca-afstand (by-center), uden prefix = præcis
- Re-anvendes automatisk efter `renderBikes()` når Nær mig er aktiv (dvs. respekterer pagination + filter-ændringer)
- Google Maps-links: `https://www.google.com/maps/search/?api=1&query=<adresse,by>` på dealer-profil + dealer-kort

### Galleri
- Maks 5 thumbnails synlige — viser "+N" overlay på den 5. hvis flere
- `object-fit: contain` + blurred background (`.gallery-main-bg`) for at undgå cropping
- `galleryGoto()` opdaterer baggrund: `bg.style.backgroundImage = url(...)`

## Filter-konsistens (VIGTIGT — differentiering)

Filtre er CykelBørsens kerne-differentiering. Et filter SKAL wires op ALLE steder — ellers
opstår "filtrér her, men ikke der"-fejl. Når du tilføjer/ændrer et filter (fx ny teknisk
spec), gennemgå HELE denne tjekliste. Brug ÉN kanonisk værdiliste på tværs af alle flader.

**Kanoniske lister (skal være identiske overalt):**
- Motor-mærker: `Bosch, Shimano, Promovec, Yamaha, Bafang, Mahle, Brose, Fazua` (matches som **prefix** — `bike.motor` starter med mærket)
- Motor-placering: `Midtermotor, Forhjulsmotor, Baghjulsmotor` (eksakt)
- Groupset: `Shimano 105, Shimano Ultegra, Shimano Dura-Ace, SRAM Rival, SRAM Force, SRAM Red, Shimano GRX, SRAM Apex, SRAM Rival XPLR, SRAM Force XPLR, SRAM Red XPLR, Campagnolo Ekar, Shimano Deore, Shimano XT` (matches som **prefix**; GRX/Apex/XPLR/Ekar = gravel)
- Affjedring: `Forgaffel (hardtail), Fuld affjedring (fully)` (eksakt; vises for Mountainbike/Gravel/El-cykel. Stiv cykel = felt tomt)

**Tjekliste — et nyt filter skal tilføjes i ALLE disse:**
1. **DB**: kolonne + index via `supabase/sql/*.sql` (kør i Dashboard)
2. **Sidebar-filter (forsiden)**: `index.html` (filter-UI med `data-filter`/`data-value` eller inputs), `main.js applyFilters()` (indsaml værdier), `js/bikes-list-v2.js loadBikesWithFilters()` (query: prefix=`ilike 'X*'` via `.or`, eksakt=`.in`, range=`.gte/.lte`) + `setCurrentFilterArgs()` + `.select()`-felter, `js/filters.js` (aktive-filter-pills + ryd-handlers), `updateFilterCounts()` hvis tæller vises
3. **Kort** (`js/map-page.js`): `MAP_FILTER_*`-liste, `_mapAdvFilters` (init + reset), `.select()`, oversættelsen i `toMatchFilters()` (selve reglen ligger i `js/bike-match.js`, se 7b), badge-tæller, filter-sheet-UI (advGroups eller input + handler)
4. **Sælg-flow** (`js/sell-page.js`): form-felt (+ datalist/select), `updatePerfFieldsVisibility` (type-tilpasning), submit-payload
5. **Rediger-annonce** (`js/listing-edit.js` + `partials/modals.html`): populér felt, `updateEditFieldsVisibility`, datalist (samme værdier som sælg), save-payload
6. **Cykelagent** (`js/cykelagent-page.js`): `_form` default, editor-UI (chips/inputs), migration ved load (`openCykelagentEditor`), `hasFilter`-validering, gemt `filters`-objekt, kort-chip-summary
7. **Cykelagent-match, e-mail** (`supabase/functions/notify-saved-searches/index.ts`): `bikeMatchesSearch()` (samme semantik: prefix/eksakt/range) + `hasEffectiveCriteria()` — **manuel deploy**
7b. **Fælles matcher, kort + Cykelagent-skærm** (`js/bike-match.js` `bikeMatches()`, kaldt fra `js/cykelagent-matches.js` og kortets `filterMapBikes()`): reglen (prefix/eksakt/interval) skrives ét sted, plus `.select()` i `fetchAgentMatches` og kortets `loadMapPageBikes`. Det er en anden matcher end punkt 7, og den driver "Nye match siden sidst" på `/cykelagenter`. **Et felt der mangler i dens `.select()` giver nul match uden fejlbesked**, fordi matcheren afviser hårdt på `null`. Begge matchere deler `normalizeFilters()`-logikken; ændres den ene, skal den anden med
8. **Match-payload** (`js/my-profile.js notifySavedSearches`): `.select()` + bike-payload-felter (ellers ser matchen feltet som null)
9. **Gem-søgning** (`js/my-profile.js saveCurrentSearch`): `hasFilters`-guard + navn-`parts` (persistering sker via `...fa`-spread)
10. **Visning**: `js/bike-detail.js` (techRows), `js/compare.js` (`.select()` + rows + `rawValue`)
11. **Admin-oprettelse**: `js/admin-bulk-import.js OPTIONAL_FIELDS`, `supabase/functions/admin-create-bike ALLOWED_BIKE_FIELDS`
12. Bump **ikke** cache-versionen. Den sættes automatisk efter merge (se "Cache-version" under Kodestil)

13. **Smart filter** (`supabase/functions/smart-filter/index.ts`): den kanoniske liste og en linje i `SYSTEM_PROMPT`. Mangler værdien, kan fritekst ikke ramme den, men den sorteres fra i stedet for at give et forkert filter — **manuel deploy**

Bemærk: edge functions (#7, #13) deployes MANUELT i Supabase Dashboard — git push deployer dem ikke.

## Database-tabeller (Supabase)

- `profiles` — brugere/forhandlere (id, name, shop_name, seller_type, city, address, verified, id_verified, email_verified, is_admin, avatar_url, bio, last_seen, created_at). **Ti kolonner kan ikke læses fra browseren** (email, cvr, id_doc_url, Stripe-felterne m.fl., se `hide_private_profile_columns.sql`): brug aldrig `select('*')` eller `upsert()` med dem på profiles. Brug `PROFILE_PUBLIC_FIELDS`, `loadOwnProfile()` og `saveOwnProfileFields()` fra `js/own-profile.js`, og `admin_list_profiles()` i admin. En ny kolonne på profiles skal have `GRANT SELECT (kolonne) ON profiles TO anon, authenticated` og stå i `PROFILE_PUBLIC_FIELDS`, ellers fejler den forespørgsel der nævner den
- `bikes` — annoncer (brand, model, type, price, city, condition, year, size, color, warranty, is_active, user_id); slettes ikke, deaktiveres via `is_active=false`. Brugerens egen "Slet"-knap satte tidligere en rigtig `DELETE`; den sætter nu `deleted_at` + `sold_via` (se `add_deleted_at.sql`), så udfaldet kan opgøres. Kun `delete-account` sletter fysisk
- `bike_images` — billeder med `is_primary` flag (præcis ét primary pr. bike)
- `messages` — beskeder (sender_id, receiver_id, bike_id, content, read, created_at)
- `reviews` — anmeldelser (reviewer_id, reviewed_user_id, rating, comment, bike_id)
- `saved_bikes` — favoritter (user_id, bike_id)
- `saved_searches` — gemte søgefiltre (user_id, name, filters JSON)
- `contact_messages` — kontaktform-indsendelser
- `dealer_applications` — afventende forhandler-ansøgninger (admin gennemgår)
- `id_applications` — afventende ID-verifikationer (admin godkender/afviser)

Storage buckets: `avatars` (profilbilleder), bike-images (annonce-billeder).

## Edge Functions (`supabase/functions/`)

| Function | Formål |
|---|---|
| `notify-message` | Resend e-mail: ny besked, bud accepteret, annonce liket, ID godkendt/afvist, kontaktform, rapport |
| `notify-saved-searches` | Match nye annoncer mod gemte søgninger → daglig e-mail pr. match |
| `delete-account` | Cascading sletning: saved_searches → bikes → reviews → messages → bike_images → profile → auth user |
| `create-checkout-session` | **DORMANT** — Stripe subscription checkout. Klar til reaktivering når betalt model genaktiveres. |
| `create-portal-session` | **DORMANT** — Stripe billing portal for aktive abonnementer |
| `stripe-webhook` | **DORMANT** — Aktiver/deaktiver forhandler-status baseret på Stripe events |
| `chat-support` | Claude Haiku-baseret support-bot (dansk, FAQ om annoncer, konto, beskeder, forhandler) |
| `smart-filter` | Fritekst ("carbon gravel under 15.000") → forsidens almindelige filtre. Haiku 5.5, max 20 kald/IP/time og 2.000/døgn via `rate_limits_anon`. Nye værdier i et filter skal også i funktionens lister |

Alle edge functions bruger Deno runtime, inkluderer CORS headers og bruger Supabase service-role key hvor nødvendigt.

## Supabase-klient

```js
const SUPABASE_URL = 'https://ktufgncydxhkhfttojkh.supabase.co';
const SUPABASE_KEY = 'sb_publishable_…';  // anon/publishable — sikker at eksponere
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
```
Klienten importeres fra `https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/+esm` i `js/supabase-client.js`, med fast versionsnummer (opdatér bevidst, aldrig uden nummer). Service-role keys eksisterer KUN i edge functions (env vars).

## Konstanter og grænser

```js
const BIKES_PAGE_SIZE         = 24;
const MAX_IMAGE_SIZE_MB       = 10;
const ALLOWED_IMAGE_TYPES     = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const REFRESH_THROTTLE_MS     = 5000;                      // visibilitychange throttle
const CHAT_FUNCTION_URL       = `${SUPABASE_URL}/functions/v1/chat-support`;
const staticPageRoutes        = { about: '/om-os', terms: '/vilkaar',
                                  privacy: '/privatlivspolitik', contact: '/kontakt',
                                  'guide-tjek': '/guide/tjek-brugt-cykel' };
```
Besked-emoji-konventioner: `💰` = bud, `✅` = accepteret, `✉️` = almindelig besked. `renderMessages` og realtime-toast tjekker på første emoji.

## Billede-upload pipeline

- `validateImageFile(file)` — tjekker MIME + størrelse mod `ALLOWED_IMAGE_TYPES`/`MAX_IMAGE_SIZE_MB`
- `compressImage(file)` — reducerer dimensioner før upload
- Create: `selectedFiles = [{ file, url, isPrimary }]`
- Edit: `editNewFiles = [{ file, url, isPrimary }]` + `editExistingImgs = [{ id, url, is_primary, toDelete }]`
- `uploadImages()` batch-inserts i `bike_images` efter bike er oprettet
- Præcis ét `is_primary=true` pr. bike — opdateres transaktionelt i edit-flow

## Domæne og SEO

- **Hoveddomæne (fra dec. 2026): `cykelboersen.dk`.** Hostes af Cloudflare Pages (projekt `cykelboersen`, custom domains i Workers & Pages).
- Det gamle domæne `cykelbørsen.dk` (punycode `xn--cykelbrsen-5cb.dk`) sender videre med en 301 Redirect Rule i Cloudflare. Behold det og reglen for altid; behold også MX/DKIM/Resend-posterne dér, så den gamle hej@-adresse virker.
- `BASE_URL = 'https://cykelboersen.dk'` i `js/utils.js` — brugt til canonical + OG tags via `canonicalUrl(path)`, der altid ender stien på `/` (prerenderede sider serveres som `/rute/`; `/rute` svarer 301). Kopier i `scripts/prerender.mjs`, `scripts/generate-sitemap.mjs`, `supabase/functions/sitemap` og `_shared/email.ts` (`SITE`)
- Del-links: `https://cykelboersen.dk/...`
- Supabase redirect URLs: både `https://cykelboersen.dk/**` og det gamle punycode-domæne står på listen
- `updateSEOMeta(desc, path)` opdaterer meta-description, canonical og OG-tags ved routing
- `index.html` har JSON-LD skemaer: Organization, WebSite + SearchAction, FAQPage
- Per-annonce JSON-LD tilføjes dynamisk med `id="bike-jsonld"`; fjernes via `removeBikeJsonLd()` ved navigation
