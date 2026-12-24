#!/usr/bin/env node
/*
 * PRERENDERING til statiske SEO-sider på GitHub Pages.
 *
 * CykelBørsen er en client-rendered SPA. Uden prerendering serverer GitHub
 * Pages det SAMME index.html (med forsidens generiske <title>/description/
 * canonical) i RÅ-HTML for hver rute — appen retter det først via JS. Bing,
 * sociale delings-scrapers (Facebook/Messenger) og den første crawl-snapshot
 * ser derfor forkerte meta-tags og intet indhold.
 *
 * Dette script genererer ægte statiske filer (<rute>/index.html, HTTP 200) med:
 *   - korrekt per-rute <title>, meta-description, canonical, OG/Twitter-tags
 *   - per-rute JSON-LD (CollectionPage / BlogPosting / Blog + BreadcrumbList)
 *   - prerendret synligt indhold (H1, beskrivelse, modeller, artikeltekst)
 *
 * Når appen booter, kalder handleRoute() den normale render, der overskriver
 * #detail-view — så brugere ser den fulde interaktive side, og crawlers ser
 * indholdet med det samme.
 *
 * Indholdet er DETERMINISTISK: det bygges fra js/brand-data-v2.js og
 * js/blog-data-v2.js — ingen browser, ingen live-Supabase nødvendig. De
 * live cykel-lister fyldes af JS efter load (crawler-værdien ligger i den
 * beskrivende tekst + intern linking, som ér prerendret).
 *
 * Kør lokalt: node scripts/prerender.mjs
 * Kører i CI via .github/workflows/sitemap.yml (samme daglige job).
 */

import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  BRANDS_META,
  brandToSlug,
  getBrandMeta,
} from '../js/brand-data-v2.js';
import {
  BLOG_ARTICLES,
  getAllArticlesSorted,
} from '../js/blog-data-v2.js';
import { CATEGORY_META } from '../js/category-data.js';
import { breadcrumbsHtml, breadcrumbsJsonLd, bikeCrumbs, brandCrumbs, categoryCrumbs, blogCrumbs } from '../js/breadcrumbs.js';
/* Delt med klienten. bikeTitle laa som en kopi her og drev derfor risiko
   for at sige noget andet end appen; bikePageTitle SKAL vaere den samme
   funktion begge steder, ellers modsiger raa HTML og DOM hinanden. */
import { bikeTitle, bikePageTitle } from '../js/utils.js';
import { bikePath } from '../js/bike-url.js';
import { marketFactsHtml } from '../js/market-facts.js';
import { footerContent } from '../js/static-pages-content.js';
import { STATIC_PAGE_ROUTES } from '../js/config.js';
import { BLOG_TITLE, BLOG_DESC, BRANDS_DESC, DEALERS_DESC, BECOME_DEALER_TITLE, BECOME_DEALER_DESC, brandTitle, brandDescription } from '../js/seo-text.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = 'https://cykelboersen.dk'; // matcher BASE_URL i js/utils.js (canonical)
let TEMPLATE = readFileSync(join(ROOT, 'index.html'), 'utf8');

// Supabase — samme publishable key som resten af appen (sikker at eksponere).
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://ktufgncydxhkhfttojkh.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_KEY || 'sb_publishable_bxJ_gRDrsJ-XCWWUD6NiQA_1nlPDA2B';

async function fetchSupabase(path) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` },
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`);
  return res.json();
}

// Erstat præcis det mønster der skal ændres, eller stop buildet. En
// skabelonændring i index.html må ikke kunne gøre prerenderen virkningsløs
// uden at nogen opdager det.
function mustReplace(html, pattern, replacement, label) {
  if (!pattern.test(html)) {
    throw new Error(`prerender: fandt ikke ${label} i index.html. Er markup ændret?`);
  }
  return html.replace(pattern, replacement);
}

/* ---------- Escape-hjælpere ---------- */

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
// Til <script type="application/ld+json"> — undgå at </script> lukker tagget
function jsonLd(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c');
}

/* ---------- Annonce-index til interne links ----------
   Mærke- og kategorisiderne fyldte deres gitter med JavaScript, så den rå HTML
   indeholdt kun teksten "Henter Trek-cykler…". En crawler så altså en side der
   lover Trek-cykler og viser nul.

   To konsekvenser: siderne var tynde (33-122 ord), og annoncerne kunne kun
   findes via sitemappet — der gik ikke ét internt link fra en mærkeside til en
   annonce. Intern linkning er både en opdagelsesvej og et rangeringssignal, og
   80 tynde sider uden udgående links ligner mest af alt doorway-sider.

   Indekserne fyldes i main() FØR siderne bygges. Fejler Supabase-kaldet, falder
   siderne tilbage på den gamle "Henter …"-tekst, og alt virker som før. */
const BIKES_BY_BRAND = new Map();   // brand-slug -> [bike]
const BIKES_BY_TYPE  = new Map();   // bikes.type -> [bike]
/* user_id -> annoncer. Bruges af forhandlersiderne, saa hver forhandler faar
   rigtige links til sit eget lager i den raa HTML. */
const BIKES_BY_DEALER = new Map();  // profiles.id -> [bike]
/* Verificerede forhandlere, efter id. Kun de har en /dealer/-side, saa kun
   deres annoncer linker dertil. Fyldes foer annoncesiderne skrives. */
const DEALERS_BY_ID = new Map();

const LINKED_BIKES_PER_PAGE = 40;

/* Liste over annonce-links i rå HTML. Ankerteksten er mærke + model + pris,
   altså præcis de ord siden skal findes på. Appen overskriver containeren når
   den booter (se noten øverst i filen), så det her er for crawlere og for det
   første paint før JS er kørt. */
function bikeLinkList(bikes) {
  if (!bikes || !bikes.length) return '';
  const items = bikes.slice(0, LINKED_BIKES_PER_PAGE).map((b) => {
    const label = [b.brand, b.model].filter(Boolean).join(' ').trim() || 'Cykel';
    const price = Number.isFinite(Number(b.price))
      ? ` – ${Number(b.price).toLocaleString('da-DK')} kr.`
      : '';
    const where = b.city ? ` i ${b.city}` : '';
    return `<li><a href="${escHtml(bikePath(b))}/">${escHtml(label)}${escHtml(price)}${escHtml(where)}</a></li>`;
  }).join('');
  return `<ul class="prerender-bike-links">${items}</ul>`;
}

/* ---------- Template-transformation ---------- */
/* Skal give SAMME adresse som canonicalUrl() i js/utils.js — se noten der.
   Prerenderede sider ligger som <rute>/index.html og serveres på /rute/, så
   canonical skal pege dér og ikke på /rute, som blot omdirigerer. */
function canonicalUrl(path) {
  const p = String(path || '/');
  if (p === '/' || p === '') return `${BASE_URL}/`;
  if (p.includes('?') || p.includes('#')) return BASE_URL + p;
  return BASE_URL + (p.endsWith('/') ? p : `${p}/`);
}

/* Google viser ca. 155-160 tegn. En længere description bliver klippet midt
   i en sætning, og en der er skåret af i koden (tidligere .slice(0, 155) på
   mærkesider) ender midt i et ord. Faste tekster SKAL derfor holde sig under
   grænsen og slutte med et tegn: ellers fejler bygget, så det ses i CI.
   Sider bygget af brugerdata (annonce, forhandler, udlejning) kan vi ikke
   styre; de afkortes ved sidste hele sætning eller ord. */
const MAX_DESC = 160;
const USER_DATA_PAGE = /^\/(bike|dealer|udlejning)\/[^/]+$/;

function shortenAtBoundary(d) {
  if (d.length <= MAX_DESC) return d;
  const cut = d.slice(0, MAX_DESC);
  const sentence = cut.lastIndexOf('. ');
  if (sentence >= 60) return cut.slice(0, sentence + 1);
  const space = cut.lastIndexOf(' ', MAX_DESC - 1);
  return cut.slice(0, space).replace(/[\s,;:–-]+$/, '') + '…';
}

function checkDescription(description, canonicalPath) {
  const d = String(description || '').replace(/\s+/g, ' ').trim();
  if (USER_DATA_PAGE.test(canonicalPath)) return shortenAtBoundary(d);
  if (d.length > MAX_DESC) {
    throw new Error(`Description på ${canonicalPath} er ${d.length} tegn (max ${MAX_DESC}): "${d}"`);
  }
  if (!/[.!?)]$/.test(d)) {
    throw new Error(`Description på ${canonicalPath} slutter ikke med et tegn (afkortet?): "${d}"`);
  }
  return d;
}

function buildPage({ title, description, canonicalPath, jsonldBlocks, contentHtml, ogImage, ogImageAlt, noindex }) {
  description = checkDescription(description, canonicalPath);
  const url = canonicalUrl(canonicalPath);
  const t = escHtml(title);
  const d = escHtml(description);
  let html = TEMPLATE;

  // <title>
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${t}</title>`);

  // meta description (id="meta-description")
  html = html.replace(
    /<meta name="description"[^>]*id="meta-description"[^>]*>/,
    `<meta name="description" content="${d}" id="meta-description">`
  );

  // canonical (id="canonical-link")
  html = html.replace(
    /<link rel="canonical"[^>]*id="canonical-link"[^>]*>/,
    `<link rel="canonical" href="${escHtml(url)}" id="canonical-link">`
  );

  // Open Graph
  html = html.replace(/<meta property="og:url"[^>]*>/, `<meta property="og:url" content="${escHtml(url)}">`);
  html = html.replace(/<meta property="og:title"[^>]*>/, `<meta property="og:title" content="${t}">`);
  html = html.replace(/<meta property="og:description"[^>]*>/, `<meta property="og:description" content="${d}">`);

  // Twitter
  html = html.replace(/<meta name="twitter:title"[^>]*>/, `<meta name="twitter:title" content="${t}">`);
  html = html.replace(/<meta name="twitter:description"[^>]*>/, `<meta name="twitter:description" content="${d}">`);

  // Per-side OG-billede (fx annoncens primærbillede) — det store gevinst-punkt
  // for delinger på Facebook/Messenger, som ikke kører JS.
  if (ogImage) {
    const img = escHtml(ogImage);
    const alt = escHtml(ogImageAlt || title);
    html = html.replace(/<meta property="og:image"[^>]*>/, `<meta property="og:image" content="${img}">`);
    html = html.replace(/<meta name="twitter:image"[^>]*>/, `<meta name="twitter:image" content="${img}">`);
    html = html.replace(/<meta property="og:image:alt"[^>]*>/, `<meta property="og:image:alt" content="${alt}">`);
    // Fjern faste dimensioner fra hero-billedet — annonce-billeder har andre mål.
    html = html.replace(/\s*<meta property="og:image:width"[^>]*>/, '');
    html = html.replace(/\s*<meta property="og:image:height"[^>]*>/, '');
  }

  /* noindex på sider uden indhold at vise.
     En mærkeside uden aktive annoncer lover "Find brugte og nye Trek-cykler"
     og viser ingenting. Den slags får elendige adfærdssignaler, og med 61 af
     dem trækker de hele domænet ned.

     follow, ikke nofollow: siden har stadig interne links til kategorier og
     andre mærker, og dem skal linkværdien gerne flyde videre gennem.

     Selvhelende: prerender kører dagligt, så en side vipper automatisk tilbage
     til indekserbar den dag der dukker en annonce op — og omvendt. Ingen liste
     at vedligeholde. */
  if (noindex) {
    html = html.replace(
      /<meta name="robots"[^>]*>/,
      '<meta name="robots" content="noindex, follow">',
    );
  }

  /* FJERN forsidens FAQ-schema fra alle andre sider.
     TEMPLATE er index.html, og dens <head> indeholder et FAQPage-schema med
     spørgsmål der KUN vises på forsiden. Uden det her blev den blok kopieret
     ned på alle 100+ prerendrede sider — annoncer, mærker, kategorier — hvor
     de spørgsmål ikke findes nogen steder i indholdet.

     Googles krav til strukturerede data er at de skal beskrive indhold der er
     synligt på netop den side. FAQ-markup på sider uden FAQ er en af de
     hyppigste årsager til manuelle handlinger for spam med strukturerede data,
     og risikoen rammer hele domænet, ikke kun de enkelte sider.

     Forsidens eget FAQPage-schema er også fjernet (det stod ikke synligt),
     så regex'en matcher normalt ingenting. Den bliver stående som værn. */
  html = html.replace(
    /\s*<script type="application\/ld\+json">(?:(?!<\/script>)[\s\S])*?"FAQPage"[\s\S]*?<\/script>/,
    '',
  );

  // Rute-JSON-LD før </head>
  const ldScripts = jsonldBlocks
    .map(b => `<script type="application/ld+json" class="prerender-jsonld">${jsonLd(b)}</script>`)
    .join('\n  ');
  html = html.replace('</head>', `  ${ldScripts}\n</head>`);

  // Vis detalje-layout, skjul forside — matcher showDetailView()
  html = mustReplace(html, /<main id="landing-layout"([^>]*)>/, '<main id="landing-layout"$1 style="display:none;">', 'landing-layout');
  // Hero'en ligger i #landing-layout, som er skjult her. Uden denne linje
  // henter hver mærke-, blog- og annonceside et hero-foto den ikke viser.
  html = html.replace(/\s*<link rel="preload" href="\/hero[^"]*" as="image"[^>]*>/, '');
  // Forsidens H1 ligger i samme skjulte hero. Som H1 fik hver underside to,
  // og den generiske kom først i den rå HTML, før sidens egen overskrift.
  // Klassen bevares: CSS'en og main.js finder elementet via den, ikke via tagget.
  html = html.replace(/<h1 class="search-hero-title">([\s\S]*?)<\/h1>/, '<p class="search-hero-title">$1</p>');
  // Tidligere en ren strengerstatning. Da #page-layout fik role="main"
  // (PR #939, 30. okt.), holdt den tavst op med at matche, og alt prerendret
  // indhold stod skjult med display:none på alle sider i fem dage.
  // mustReplace kaster en fejl i stedet, så buildet stopper.
  html = mustReplace(
    html,
    /<div id="page-layout"([^>]*?) style="display:none;">/,
    '<div id="page-layout"$1 style="display:block;">',
    'page-layout',
  );
  html = mustReplace(
    html,
    /<section id="detail-view"><\/section>/,
    () => `<section id="detail-view">${contentHtml}</section>`,
    'detail-view',
  );

  return html;
}

/* Videresendelse fra en gammel adresse. GitHub Pages kan ikke sende en 301,
   så det her er det nærmeste: canonical til den nye adresse + meta refresh
   med 0 sekunder, som Google behandler som en permanent videresendelse.
   location.replace bevarer ?ask=1 o.l. for besøgende med JS. */
function redirectPage(path) {
  const url = canonicalUrl(path);
  return `<!DOCTYPE html>
<html lang="da">
<head>
<meta charset="UTF-8">
<title>Cykelbørsen</title>
<link rel="canonical" href="${escHtml(url)}">
<meta http-equiv="refresh" content="0; url=${escHtml(url)}">
<script>location.replace(${JSON.stringify(path + '/')} + location.search + location.hash);</script>
</head>
<body><p><a href="${escHtml(url)}">Gå til annoncen</a></p></body>
</html>
`;
}

function writePage(canonicalPath, html) {
  // "/cykler/trek" -> <root>/cykler/trek/index.html
  const dir = join(ROOT, canonicalPath.replace(/^\//, ''));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), html);
}

/* ---------- Relaterede mærker (replikerer js/brand-page.js getRelatedBrands) ---------- */
function getRelatedBrands(slug, meta) {
  const myTypes = meta.popular_models ? Object.keys(meta.popular_models) : [];
  const out = [];
  for (const [s, m] of Object.entries(BRANDS_META)) {
    if (s === slug) continue;
    if (!m.popular_models) continue;
    if (Object.keys(m.popular_models).some(t => myTypes.includes(t))) out.push(m.name);
  }
  return out.slice(0, 6);
}

/* ---------- Rute-generatorer ---------- */
function brandPage(slug, meta) {
  const name = meta.name;
  const title = brandTitle(name);
  const description = brandDescription(name);
  const canonicalPath = `/cykler/${slug}`;

  const chips = [
    meta.country ? `<span class="brand-meta-chip">${escHtml(meta.country)}</span>` : '',
    meta.founded ? `<span class="brand-meta-chip">Grundlagt ${meta.founded}</span>` : '',
    meta.typical_price_range ? `<span class="brand-meta-chip">${escHtml(meta.typical_price_range)}</span>` : '',
  ].join('');

  const models = meta.popular_models ? `
        <div class="brand-page-section">
          <h2 class="brand-page-section-title">Populære ${escHtml(name)}-modeller</h2>
          <div class="brand-models-grid">
            ${Object.entries(meta.popular_models).map(([type, list]) => `
              <div class="brand-models-group">
                <h3 class="brand-models-group-title">${escHtml(type)}</h3>
                <ul class="brand-models-list">${list.map(m => `<li>${escHtml(m)}</li>`).join('')}</ul>
              </div>`).join('')}
          </div>
        </div>` : '';

  const related = getRelatedBrands(slug, meta);
  const relatedHtml = related.length ? `
        <div class="brand-page-section">
          <h2 class="brand-page-section-title">Relaterede mærker</h2>
          <div class="brand-related-grid">
            ${related.map(b => `<a class="brand-related-chip" href="/cykler/${brandToSlug(b)}/">${escHtml(b)}</a>`).join('')}
          </div>
        </div>` : '';

  const contentHtml = `
      <div class="brand-page">
        ${breadcrumbsHtml(brandCrumbs(name))}
        <div class="brand-page-hero">
          <h1 class="brand-page-title">${escHtml(name)}</h1>
          ${meta.tagline ? `<p class="brand-page-tagline">${escHtml(meta.tagline)}</p>` : ''}
          ${chips ? `<div class="brand-page-meta">${chips}</div>` : ''}
        </div>
        <div class="brand-page-body">
          <p class="brand-page-description">${escHtml(meta.description)}</p>
        </div>
        <div id="brand-bikes-section" class="brand-page-section">
          <h2 class="brand-page-section-title">Cykler til salg</h2>
          <div id="brand-bikes-grid" class="brand-bikes-grid">
            ${bikeLinkList(BIKES_BY_BRAND.get(slug))
              || `<p style="color:var(--muted);padding:20px;">Henter ${escHtml(name)}-cykler…</p>`}
          </div>
          <div id="brand-bikes-more" class="brand-show-more-wrap"></div>
        </div>
        <div id="brand-market-facts" class="brand-page-section market-facts">${marketFactsHtml(BIKES_BY_BRAND.get(slug), { one: `en ${name}`, many: `${name}-cykler` })}</div>
        ${models}${relatedHtml}
      </div>`;

  const jsonldBlocks = [
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: `Brugte og nye ${name} cykler`,
      description: meta.description,
      url: canonicalUrl(canonicalPath),
      about: {
        '@type': 'Brand',
        name,
        ...(meta.country && { foundingLocation: meta.country }),
        ...(meta.founded && { foundingDate: String(meta.founded) }),
      },
    },
    breadcrumbsJsonLd(brandCrumbs(name), canonicalPath, canonicalUrl),
  ];

  /* Ingen aktive annoncer = ingenting at rangere for. Se noten i buildPage. */
  const hasBikes = (BIKES_BY_BRAND.get(slug) || []).length > 0;

  return { title, description, canonicalPath, jsonldBlocks, contentHtml, noindex: !hasBikes };
}

function blogArticlePage(article) {
  const slug = article.slug;
  const title = `${article.title} | Cykelbørsen`;
  const description = article.metaDesc;
  const canonicalPath = `/blog/${slug}`;

  const related = getAllArticlesSorted()
    .filter(a => a.slug !== slug && a.category === article.category)
    .slice(0, 3);
  const fallback = getAllArticlesSorted().filter(a => a.slug !== slug).slice(0, 3);
  const relatedFinal = related.length >= 2 ? related : fallback;

  const contentHtml = `
      <article class="blog-article">
        ${breadcrumbsHtml(blogCrumbs(article.title))}
        <header class="blog-article-header">
          <span class="blog-article-category">${escHtml(article.category)}</span>
          <h1 class="blog-article-title">${escHtml(article.title)}</h1>
          <div class="blog-article-meta">
            <span>${formatDate(article.publishedAt)}</span><span>·</span>
            <span>${article.readTime} min. læsning</span><span>·</span><span>Cykelbørsen</span>
          </div>
        </header>
        <div class="blog-article-body">${article.body}</div>
        <div class="blog-article-cta">
          <h3>Find eller sælg en cykel</h3>
          <div class="blog-article-cta-btns">
            <button onclick="navigateTo('/')">Se annoncer</button>
            <button onclick="navigateTo('/sell')" class="primary">Opret annonce</button>
          </div>
        </div>
        <section class="blog-related">
          <h2>Læs også</h2>
          <div class="blog-related-grid">
            ${relatedFinal.map(a => `
              <a class="blog-related-card" href="/blog/${a.slug}/">
                <div class="blog-related-info">
                  <span class="blog-related-cat">${escHtml(a.category)}</span>
                  <h3>${escHtml(a.title)}</h3>
                  <span class="blog-related-meta">${a.readTime} min. læsning</span>
                </div>
              </a>`).join('')}
          </div>
        </section>
      </article>`;

  const jsonldBlocks = [
    {
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: article.title,
      description: article.metaDesc,
      datePublished: article.publishedAt,
      author: { '@type': 'Organization', name: 'Cykelbørsen' },
      publisher: { '@type': 'Organization', name: 'Cykelbørsen', url: BASE_URL },
      mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl(canonicalPath) },
    },
    breadcrumbsJsonLd(blogCrumbs(article.title), canonicalPath, canonicalUrl),
  ];

  return { title, description, canonicalPath, jsonldBlocks, contentHtml };
}

function blogOverviewPage() {
  const articles = getAllArticlesSorted();
  const categories = [...new Set(articles.map(a => a.category))];
  const contentHtml = `
      <div class="blog-page">
        <button class="sell-back-btn" onclick="history.length > 1 ? history.back() : navigateTo('/')">← Tilbage</button>
        <header class="blog-hero">
          <h1 class="blog-title">Blog</h1>
          <p class="blog-subtitle">Guides til at købe, sælge og vedligeholde en brugt cykel.</p>
        </header>
        <div class="blog-categories">
          <button class="blog-cat-btn active" data-cat="all">Alle</button>
          ${categories.map(c => `<button class="blog-cat-btn" data-cat="${escHtml(c)}">${escHtml(c)}</button>`).join('')}
        </div>
        <div class="blog-articles-grid" id="blog-articles-grid">
          ${articles.map(a => `
            <a class="blog-card" href="/blog/${a.slug}/" data-cat="${escHtml(a.category)}">
              <div class="blog-card-body">
                <span class="blog-card-category">${escHtml(a.category)}</span>
                <h2 class="blog-card-title">${escHtml(a.title)}</h2>
                <p class="blog-card-excerpt">${escHtml(a.excerpt)}</p>
                <div class="blog-card-meta"><span>${formatDate(a.publishedAt)}</span><span>·</span><span>${a.readTime} min. læsning</span></div>
              </div>
            </a>`).join('')}
        </div>
      </div>`;

  const jsonldBlocks = [{
    '@context': 'https://schema.org',
    '@type': 'Blog',
    name: 'Cykelbørsens blog',
    description: BLOG_DESC,
    url: canonicalUrl('/blog'),
    publisher: { '@type': 'Organization', name: 'Cykelbørsen', url: BASE_URL },
    blogPost: articles.map(a => ({
      '@type': 'BlogPosting',
      headline: a.title,
      description: a.excerpt,
      datePublished: a.publishedAt,
      url: canonicalUrl(`/blog/${a.slug}`),
    })),
  }];

  return {
    title: BLOG_TITLE,
    description: BLOG_DESC,
    canonicalPath: '/blog',
    jsonldBlocks,
    contentHtml,
  };
}

function brandsOverviewPage() {
  const brands = Object.entries(BRANDS_META)
    .map(([slug, m]) => ({ slug, name: m.name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'da'));
  const contentHtml = `
      <div class="brands-overview-page">
        <button class="sell-back-btn" onclick="history.length > 1 ? history.back() : navigateTo('/')">← Tilbage</button>
        <header class="brands-overview-hero">
          <h1 class="brands-overview-title">Alle cykelmærker</h1>
          <p class="brands-overview-subtitle">Brugte og nye cykler sorteret efter mærke.</p>
        </header>
        <section class="brands-overview-section">
          <h2 class="brands-overview-section-title">Mærker med egen side</h2>
          <div class="brands-overview-grid">
            ${brands.map(({ slug, name }) => `
              <a class="brand-tile" href="/cykler/${slug}/"><div class="brand-tile-name">${escHtml(name)}</div></a>`).join('')}
          </div>
        </section>
      </div>`;
  return {
    title: 'Alle cykelmærker: brugte og nye cykler | Cykelbørsen',
    description: BRANDS_DESC,
    canonicalPath: '/maerker',
    jsonldBlocks: [breadcrumb([['Forside', '/'], ['Cykelmærker', '/maerker']])],
    contentHtml,
  };
}

function categoryPage(slug, meta) {
  const canonicalPath = `/${slug}`;
  const faqHtml = meta.faq && meta.faq.length ? `
        <div class="brand-page-section category-faq">
          <h2 class="brand-page-section-title">Ofte stillede spørgsmål om ${escHtml(meta.name.toLowerCase())}</h2>
          <div class="category-faq-list">
            ${meta.faq.map(f => `
              <details class="category-faq-item">
                <summary>${escHtml(f.q)}</summary>
                <p>${escHtml(f.a)}</p>
              </details>`).join('')}
          </div>
        </div>` : '';

  const relatedHtml = `
        <div class="brand-page-section">
          <h2 class="brand-page-section-title">Andre kategorier</h2>
          <div class="brand-related-grid">
            ${meta.related.map(rs => CATEGORY_META[rs]
              ? `<a class="brand-related-chip" href="/${rs}/">${escHtml(CATEGORY_META[rs].name)}</a>`
              : '').join('')}
          </div>
        </div>`;

  const contentHtml = `
      <div class="brand-page category-page">
        ${breadcrumbsHtml(categoryCrumbs(meta.name))}
        <div class="brand-page-hero">
          <h1 class="brand-page-title">${escHtml(meta.h1)}</h1>
        </div>
        <div class="brand-page-body">
          <p class="brand-page-description">${escHtml(meta.intro)}</p>
        </div>
        <div id="category-bikes-section" class="brand-page-section">
          <h2 class="brand-page-section-title">${escHtml(meta.name)} til salg</h2>
          <div id="category-bikes-grid" class="brand-bikes-grid">
            ${bikeLinkList(BIKES_BY_TYPE.get(meta.type))
              || `<p style="color:var(--muted);padding:20px;">Henter ${escHtml(meta.name.toLowerCase())}…</p>`}
          </div>
          <div id="category-bikes-more" class="brand-show-more-wrap"></div>
        </div>
        <div id="category-market-facts" class="brand-page-section market-facts">${marketFactsHtml(BIKES_BY_TYPE.get(meta.type), { one: `en ${(meta.singular || meta.name).toLowerCase()}`, many: meta.name.toLowerCase(), withBrands: true })}</div>
        ${faqHtml}${relatedHtml}
      </div>`;

  const jsonldBlocks = [
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: meta.h1,
      description: meta.metaDesc,
      url: canonicalUrl(canonicalPath),
    },
    breadcrumbsJsonLd(categoryCrumbs(meta.name), canonicalPath, canonicalUrl),
  ];
  if (meta.faq && meta.faq.length) {
    jsonldBlocks.push({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: meta.faq.map(f => ({
        '@type': 'Question',
        name: f.q,
        acceptedAnswer: { '@type': 'Answer', text: f.a },
      })),
    });
  }

  return { title: meta.title, description: meta.metaDesc, canonicalPath, jsonldBlocks, contentHtml };
}

function bikePage(b) {
  const name = bikeTitle(b.brand, b.model);
  const price = Number(b.price) || 0;
  const priceStr = price.toLocaleString('da-DK');
  const city = b.city || 'Danmark';
  const canonicalPath = bikePath(b);

  const title = bikePageTitle(name, `${priceStr} kr.`);
  /* Annoncer fra en verificeret forhandler naevner butikken og linker til dens
     side. Linket er det der faar Google til at finde og vaegte forhandlersiden;
     uden det var den kun naaelig fra /forhandlere. Teksten skal svare til
     updateSEOMeta() i js/bike-detail.js. */
  const dealer = DEALERS_BY_ID.get(b.user_id);
  const dealerNavn = dealer ? dealerName(dealer) : '';
  const description = [
    dealer
      ? `${name} – ${b.type || 'Cykel'} hos ${dealerNavn} i ${city}.`
      : `${name} – ${b.type || 'Cykel'} i ${city}.`,
    b.condition ? `${b.condition}.` : '',
    `${priceStr} kr. Køb på Cykelbørsen.`,
  ].filter(Boolean).join(' ');

  const images = (b.bike_images || []).map(i => i.url).filter(Boolean);
  const primary = (b.bike_images || []).find(i => i.is_primary)?.url || images[0] || '';
  const sizeStr = b.size_cm ? `${b.size_cm} cm` : (b.size || '');

  const metaBits = [b.type, b.year, sizeStr, b.condition, city].filter(Boolean)
    .map(x => `<span>${escHtml(x)}</span>`).join('');
  const descHtml = b.description ? `<div class="bike-prerender-desc">${escHtml(b.description).replace(/\n/g, '<br>')}</div>` : '';

  const contentHtml = `
      <div class="bike-page bike-prerender">
        ${breadcrumbsHtml(bikeCrumbs(b, name))}
        ${primary ? `<img class="bike-prerender-img" src="${escHtml(primary)}" alt="${escHtml(name)} – ${escHtml(b.type || 'cykel')} i ${escHtml(city)}" width="600" height="450">` : ''}
        <h1 class="bike-prerender-title">${escHtml(name)}</h1>
        <p class="bike-prerender-price">${priceStr} kr.</p>
        <div class="bike-prerender-meta">${metaBits}</div>
        ${dealer ? `<p class="bike-prerender-seller">Sælges af <a href="/dealer/${escHtml(dealer.id)}/">${escHtml(dealerNavn)}</a>${dealer.city ? `, ${escHtml(dealer.city)}` : ''}</p>` : ''}
        ${descHtml}
      </div>`;

  // Product JSON-LD — matcher buildBikeJsonLd() i js/bike-detail.js (uden
  // sælger-rating; JS re-injicerer med rating når trust-data ankommer).
  const priceValidUntil = new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const jsonldBlocks = [
    {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name,
      sku: b.id,
      productID: b.id,
      description: b.description || `${b.type || 'Cykel'} – ${b.condition || ''}`,
      image: images.length ? images : (primary ? [primary] : []),
      brand: { '@type': 'Brand', name: b.brand },
      category: b.type,
      url: canonicalUrl(canonicalPath),
      offers: {
        '@type': 'Offer',
        price,
        priceCurrency: 'DKK',
        priceValidUntil,
        availability: 'https://schema.org/InStock',
        itemCondition: b.condition === 'Ny' ? 'https://schema.org/NewCondition' : 'https://schema.org/UsedCondition',
        url: canonicalUrl(canonicalPath),
        seller: {
          '@type': b.profiles?.seller_type === 'dealer' ? 'Organization' : 'Person',
          name: (b.profiles?.seller_type === 'dealer' ? (b.profiles?.shop_name || b.profiles?.name) : b.profiles?.name) || 'Sælger',
          ...(dealer ? { url: canonicalUrl(`/dealer/${dealer.id}`) } : {}),
        },
      },
    },
    breadcrumbsJsonLd(bikeCrumbs(b, name), canonicalPath, canonicalUrl),
  ];

  /* INGEN noindex her. Annoncerne ER markedspladsen.

     Fra 24. august (0cf3ddc2, "Skjul udlejning ... indtil flowet er testet")
     og frem stod der `noindex: true` netop her, med en kommentar om UDLEJNING.
     Flaget var kopieret ind i den forkerte funktion: det hoerte til
     rentalItemPage() nedenfor, som til gengaeld slet ikke fik det.

     Konsekvensen var at hver eneste annonceside bad Google om ikke at
     indeksere sig. Search Console gik fra 8 indekserede sider i august til 2
     i september, og "Excluded by 'noindex' tag" var paa vej op ad listen.

     Skal annoncer nogensinde skjules igen, saa gør det betinget (som
     brandPage og dealerPage gør paa antal annoncer), aldrig ubetinget. */
  return {
    title, description, canonicalPath, jsonldBlocks, contentHtml,
    ogImage: primary || undefined,
    ogImageAlt: primary ? `${name} – ${b.type || 'cykel'} i ${city}` : undefined,
  };
}

function rentalBrowsePage() {
  const contentHtml = `
      <div class="rental-browse">
        <div class="rental-browse-hero">
          <h1 class="rental-browse-title">Lej en cykel</h1>
          <p class="rental-browse-sub">Book cykler direkte hos forhandlere. Betal sikkert online, hent og kør.</p>
        </div>
        <div class="rental-grid"><p style="color:var(--muted);padding:24px;text-align:center;">Henter udlejningscykler…</p></div>
      </div>`;
  return {
    title: 'Lej en cykel: udlejning hos forhandlere | Cykelbørsen',
    description: 'Lej cykler direkte hos danske cykelforhandlere. Racercykler, mountainbikes, el-cykler, ladcykler og mere. Book og betal sikkert online.',
    canonicalPath: '/udlejning',
    jsonldBlocks: [breadcrumb([['Forside', '/'], ['Udlejning', '/udlejning']])],
    contentHtml,
    // Skjult under test, se js/feature-flags.js. Fjern når udlejning åbnes.
    noindex: true,
  };
}

function rentalItemPage(it) {
  const name  = it.title;
  const daily = Number(it.daily_rate) || 0;
  const city  = it.city || 'Danmark';
  const canonicalPath = `/udlejning/${it.id}`;
  const images  = (it.rental_item_images || []).map(i => i.url).filter(Boolean);
  const primary = (it.rental_item_images || []).find(i => i.is_primary)?.url || images[0] || '';

  const title = `Lej ${name}, ${daily.toLocaleString('da-DK')} kr./dag | Cykelbørsen`;
  const description = `Lej ${name}${city ? ` i ${city}` : ''} for ${daily.toLocaleString('da-DK')} kr./dag. Book direkte hos forhandleren på Cykelbørsen.`;
  const descHtml = it.description ? `<div class="rental-item-desc">${escHtml(it.description).replace(/\n/g, '<br>')}</div>` : '';

  const contentHtml = `
      <div class="rental-item-page">
        <button class="sell-back-btn" onclick="navigateTo('/udlejning')">← Til udlejning</button>
        ${primary ? `<img class="rental-item-main-img" src="${escHtml(primary)}" alt="${escHtml(name)}" style="max-width:520px;width:100%;border-radius:14px;">` : ''}
        <h1 class="rental-item-title">${escHtml(name)}</h1>
        <p class="rental-item-price">${daily.toLocaleString('da-DK')} kr. <span>/ dag</span></p>
        <div class="rental-item-meta">${it.type ? `<span class="rental-item-chip">${escHtml(it.type)}</span>` : ''}${city ? `<span class="rental-item-chip">${escHtml(city)}</span>` : ''}</div>
        ${descHtml}
      </div>`;

  const jsonldBlocks = [
    {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name,
      description: it.description || `Udlejning: ${it.type || 'cykel'}`,
      image: images.length ? images : (primary ? [primary] : []),
      category: it.type,
      url: canonicalUrl(canonicalPath),
      offers: {
        '@type': 'Offer',
        price: daily,
        priceCurrency: 'DKK',
        availability: 'https://schema.org/InStock',
        url: canonicalUrl(canonicalPath),
      },
    },
    breadcrumb([['Forside', '/'], ['Udlejning', '/udlejning'], [name, canonicalPath]]),
  ];

  return {
    title, description, canonicalPath, jsonldBlocks, contentHtml,
    // Skjult under test, se js/feature-flags.js. Fjern når udlejning åbnes.
    // Det er HER flaget hoerte til; det stod ved en fejl i bikePage() i stedet.
    noindex: true,
    ogImage: primary || undefined,
    ogImageAlt: primary ? name : undefined,
  };
}

/* ---------- Forhandlere ----------
   generate-sitemap.mjs har hele tiden lagt /dealer/<id> i sitemap.xml, men
   ingen byggede siderne. GitHub Pages svarede derfor 404 paa adresser vi selv
   pegede Google hen paa — det vaerste sted at have doede links.

   Siden er ikke en skal: forhandlerens navn, by, adresse og hele dens lager
   staar i den raa HTML, saa den kan indekseres uden JavaScript. */
function dealerName(d) {
  return (d.shop_name || d.name || 'Forhandler').trim();
}

/* Hjemmeside og Facebook staar som brugeren skrev dem, ofte uden https://.
   Samme regel som profilsiden (js/profile-pages.js). Kun http(s) slipper
   igennem, saa et "javascript:" aldrig ender i et href. */
function dealerLink(url) {
  const t = String(url || '').trim();
  if (!t) return '';
  const u = /^https?:\/\//i.test(t) ? t : 'https://' + t;
  try {
    const parsed = new URL(u);
    return /^https?:$/.test(parsed.protocol) ? parsed.href : '';
  } catch { return ''; }
}

function dealerPhone(phone) {
  const digits = String(phone || '').replace(/[^\d+]/g, '').replace(/^(\+45|0045)/, '');
  return /^\d{8}$/.test(digits) ? digits : '';
}

function dealerPage(d) {
  const navn  = dealerName(d);
  /* Navn, adresse og telefon staar baade synligt og i BikeStore-JSON-LD, og
     sameAs peger paa butikkens egen hjemmeside og Facebook. Det er det der
     binder siden her sammen med butikkens Google-profil. */
  const tlf   = dealerPhone(d.phone);
  const sameAs = [dealerLink(d.website), dealerLink(d.facebook), dealerLink(d.instagram)].filter(Boolean);
  const bikes = BIKES_BY_DEALER.get(d.id) || [];
  const sted  = [d.address, d.city].filter(Boolean).join(', ');
  /* Titlen maa ikke love cykler naar der ingen er. Siden er ganske vist
     noindex uden lager, men titlen bruges ogsaa som og:title naar nogen
     deler linket. */
  const title = bikes.length
    ? `${navn}${d.city ? ' i ' + d.city : ''} : cykler til salg | Cykelbørsen`
    : `${navn}${d.city ? ' i ' + d.city : ''} : forhandler | Cykelbørsen`;
  const description = bikes.length
    ? `${navn}${d.city ? ' i ' + d.city : ''} har ${bikes.length} ${bikes.length === 1 ? 'cykel' : 'cykler'} til salg på Cykelbørsen. Verificeret forhandler.`
    : `${navn}${d.city ? ' i ' + d.city : ''} er verificeret forhandler på Cykelbørsen.`;

  const jsonldBlocks = [{
    '@context': 'https://schema.org',
    '@type': 'BikeStore',
    name: navn,
    url: canonicalUrl(`/dealer/${d.id}`),
    ...(d.bio ? { description: d.bio } : {}),
    ...(d.avatar_url ? { image: d.avatar_url } : {}),
    ...(d.city ? {
      address: {
        '@type': 'PostalAddress',
        ...(d.address ? { streetAddress: d.address } : {}),
        ...(d.postcode ? { postalCode: String(d.postcode) } : {}),
        addressLocality: d.city,
        addressCountry: 'DK',
      },
    } : {}),
    ...(tlf ? { telephone: `+45${tlf}` } : {}),
    ...(sameAs.length ? { sameAs } : {}),
  }, breadcrumb([
    ['Forhandlere', '/forhandlere'],
    [navn, `/dealer/${d.id}`],
  ])];

  const contentHtml = `
      <div class="dealer-prerender" style="max-width:900px;margin:0 auto;padding:32px 24px;">
        <p style="font-size:0.8rem;color:var(--muted);margin-bottom:6px;">
          <a href="/forhandlere/">Forhandlere</a></p>
        <h1 style="font-family:var(--font-sans);font-weight:var(--weight-heavy);letter-spacing:-0.02em;margin-bottom:6px;">${escHtml(navn)}</h1>
        ${sted ? `<p style="color:var(--muted);margin-bottom:4px;">${escHtml(sted)}</p>` : ''}
        ${tlf ? `<p style="margin-bottom:4px;"><a href="tel:+45${tlf}">${tlf.replace(/(\d{2})(?=\d)/g, '$1 ')}</a></p>` : ''}
        ${sameAs.length ? `<p style="margin-bottom:4px;">${sameAs.map(u => `<a href="${escHtml(u)}" rel="noopener nofollow">${escHtml(new URL(u).hostname.replace(/^www\./, ''))}</a>`).join(' · ')}</p>` : ''}
        <p style="color:var(--muted);margin-bottom:18px;">Verificeret forhandler på Cykelbørsen</p>
        ${d.bio ? `<p style="margin-bottom:18px;">${escHtml(d.bio)}</p>` : ''}
        <h2 style="font-family:var(--font-sans);font-weight:var(--weight-heavy);letter-spacing:-0.02em;font-size:1.1rem;margin-bottom:10px;">
          ${bikes.length ? `${bikes.length} ${bikes.length === 1 ? 'cykel' : 'cykler'} til salg` : 'Ingen annoncer lige nu'}</h2>
        ${bikeLinkList(bikes)}
      </div>`;

  /* noindex naar forhandleren ikke har en eneste annonce. Samme begrundelse
     som paa tomme maerkesider: en side der lover cykler og viser ingen faar
     elendige adfaerdssignaler. follow, saa linket til /forhandlere stadig
     taeller. */
  return { title, description, canonicalPath: `/dealer/${d.id}`, jsonldBlocks,
           contentHtml, ogImage: d.avatar_url || undefined, ogImageAlt: navn,
           noindex: !bikes.length };
}

/* Oversigten laa som en ren skal: een overskrift og een saetning, ingen
   forhandlernavne. En forhandleroversigt er praecis den side der skal rangere
   paa "cykelforhandler <by>", og den er samtidig indgangen til alle
   forhandlersiderne — uden links her er de foraeldreloese. */
function dealersOverviewPage(dealers) {
  const title = 'Cykelforhandlere i hele Danmark | Cykelbørsen';
  const description = DEALERS_DESC;

  const sorteret = dealers.slice().sort((a, b) =>
    (BIKES_BY_DEALER.get(b.id)?.length || 0) - (BIKES_BY_DEALER.get(a.id)?.length || 0));

  const items = sorteret.map(d => {
    const n = (BIKES_BY_DEALER.get(d.id) || []).length;
    return `<li style="padding:10px 0;border-bottom:1px solid var(--border);">
            <a href="/dealer/${escHtml(d.id)}/">${escHtml(dealerName(d))}</a>
            ${d.city ? `<span style="color:var(--muted);"> · ${escHtml(d.city)}</span>` : ''}
            <span style="color:var(--muted);"> · ${n ? `${n} ${n === 1 ? 'cykel' : 'cykler'}` : 'Ingen cykler lige nu'}</span>
          </li>`;
  }).join('');

  const jsonldBlocks = [{
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: title,
    description,
    url: canonicalUrl('/forhandlere'),
    isPartOf: { '@type': 'WebSite', name: 'Cykelbørsen', url: BASE_URL },
  }];

  const contentHtml = `
      <div class="dealers-prerender" style="max-width:900px;margin:0 auto;padding:32px 24px;">
        <h1 style="font-family:var(--font-sans);font-weight:var(--weight-heavy);letter-spacing:-0.02em;margin-bottom:8px;">Cykelforhandlere i hele Danmark</h1>
        <p style="color:var(--muted);margin-bottom:20px;">${escHtml(description)}</p>
        ${items ? `<ul style="list-style:none;padding:0;margin:0;">${items}</ul>` : ''}
      </div>`;

  return { title, description, canonicalPath: '/forhandlere', jsonldBlocks, contentHtml };
}

function breadcrumb(items) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map(([name, path], i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name,
      item: canonicalUrl(path),
    })),
  };
}

function formatDate(iso) {
  const d = new Date(iso);
  const months = ['januar', 'februar', 'marts', 'april', 'maj', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'december'];
  return `${d.getDate()}. ${months[d.getMonth()]} ${d.getFullYear()}`;
}

/* ---------- Statiske app-ruter ----------
   Ruter som sitemap.xml annoncerer, men som indtil nu IKKE blev prerendret.
   GitHub Pages svarer derfor HTTP 404 på dem (404.html-fallbacken redirecter
   ganske vist brugere korrekt via JS, men crawleren registrerer 404-statussen
   — det var præcis disse ruter Search Console rapporterede som "Not found").
   En mappe med index.html pr. rute = HTTP 200 + korrekt title/description/
   canonical i rå HTML. Appen overskriver indholdet ved boot som på alle andre
   prerendrede sider. Holdes i sync med STATIC_URLS i generate-sitemap.mjs. */
const STATIC_APP_PAGES = [
  { path: '/forhandlere',            h1: 'Cykelforhandlere i hele Danmark',
    title: 'Cykelforhandlere i hele Danmark | Cykelbørsen',
    description: DEALERS_DESC },
  { path: '/kort',                   h1: 'Cykler på kort',
    title: 'Cykler på kort: find cykler nær dig | Cykelbørsen',
    description: 'Se alle cykler til salg på et kort. Find cykler i nærheden af dig og filtrér på type, pris og stand.' },
  { path: '/cykelagenter',           h1: 'Cykelagenter',
    title: 'Cykelagenter: få besked når din næste cykel dukker op | Cykelbørsen',
    description: 'Opret en Cykelagent og få besked når den perfekte cykel dukker op. Du behøver ikke have en konto for at komme i gang.' },
  { path: '/bliv-forhandler',        h1: 'Bliv forhandler på Cykelbørsen',
    title: BECOME_DEALER_TITLE,
    description: BECOME_DEALER_DESC },
  /* Formular bag login, intet indhold at indeksere. Den laa som index,follow
     og konkurrerede med /vurder-min-cykel og forsiden om de samme ord. */
  { path: '/sell',                   h1: 'Sæt din cykel til salg', noindex: true,
    title: 'Sæt din cykel til salg: gratis annonce | Cykelbørsen',
    description: 'Sælg din cykel eller cykeltilbehør gratis på Cykelbørsen.' },
  { path: '/vurder-min-cykel',       h1: 'Hvad er min cykel værd?',
    title: 'Hvad er min cykel værd? Gratis vurdering | Cykelbørsen',
    description: 'Få en gratis og øjeblikkelig vurdering af din cykels værdi baseret på mærke, model, alder og stand.' },
  { path: '/opkoeb',                 h1: 'Forhandlere der køber cykler',
    title: 'Forhandlere der køber brugte cykler | Cykelbørsen',
    description: 'Cykelforhandlere der køber brugte cykler, fx el-cykler. Se hvad de leder efter, og tilbyd din cykel direkte.' },
  { path: '/stelstoerrelse-guide',   h1: 'Stelstørrelse-finder',
    title: 'Stelstørrelse-finder: hvilken cykelstørrelse passer mig? | Cykelbørsen',
    description: 'Find din rigtige stelstørrelse ud fra højde og skridtlængde, for racercykler, mountainbikes, citybikes og børnecykler.' },
  { path: '/sikkerhedsguide',        h1: 'Sikkerhedsguide',
    title: 'Sikkerhedsguide: handl trygt på Cykelbørsen',
    description: 'Sådan handler du trygt: undgå snyd, tjek stelnummer, mød sælger sikkert og betal fornuftigt.' },
  { path: '/guide/tjek-brugt-cykel', h1: 'Sådan tjekker du en brugt cykel inden køb',
    title: 'Sådan tjekker du en brugt cykel inden køb | Cykelbørsen',
    description: 'Tjekliste til køb af brugt cykel: stel, gear, bremser, stelnummer og prisforhandling. Alt du skal se efter inden du køber.' },
  /* Udlejning er skjult under test (RENTAL_ADMIN_ONLY i js/feature-flags.js).
     Siderne bygges stadig, så adressen svarer 200 i stedet for 404, men de er
     noindex og ude af sitemappet. Fjern noindex her når funktionen åbnes. */
  { path: '/bliv-udlejer',           h1: 'Bliv udlejer på Cykelbørsen', noindex: true,
    title: 'Bliv udlejer: lej din cykel ud | Cykelbørsen',
    description: 'Tjen penge på cykler du ikke bruger. Opret udlejningsannoncer gratis på Cykelbørsen.' },
  { path: '/udlejning/lejeaftaler',  h1: 'Lejeaftaler', noindex: true,
    title: 'Mine lejeaftaler | Cykelbørsen',
    description: 'Se dine aktive og tidligere lejeaftaler på Cykelbørsen.' },
  { path: '/udlejningsvilkaar',      h1: 'Udlejningsvilkår', noindex: true,
    title: 'Udlejningsvilkår | Cykelbørsen',
    description: 'Vilkår for leje og udlejning af cykler gennem Cykelbørsen.' },
  { path: '/om-os',                  h1: 'Om Cykelbørsen',
    title: 'Om Cykelbørsen: Danmarks cykelmarkedsplads',
    description: 'Cykelbørsen er Danmarks dedikerede markedsplads for køb og salg af nye og brugte cykler, fra private sælgere og forhandlere.' },
  { path: '/kontakt',                h1: 'Kontakt os',
    title: 'Kontakt Cykelbørsen',
    description: 'Kontakt Cykelbørsen. Vi svarer typisk inden for 24 timer på hverdage.' },
  { path: '/vilkaar',                h1: 'Vilkår og betingelser',
    title: 'Vilkår og betingelser | Cykelbørsen',
    description: 'Vilkår og betingelser for brug af Cykelbørsen.' },
  { path: '/privatlivspolitik',      h1: 'Privatlivspolitik',
    title: 'Privatlivspolitik | Cykelbørsen',
    description: 'Sådan behandler Cykelbørsen dine personoplysninger.' },
  { path: '/cookiepolitik',          h1: 'Cookiepolitik',
    title: 'Cookiepolitik | Cykelbørsen',
    description: 'Cookies og lokal lagring på Cykelbørsen: hvad vi gemmer og hvorfor.' },
  { path: '/tilladt-sortiment',      h1: 'Tilladt sortiment',
    title: 'Tilladt sortiment | Cykelbørsen',
    description: 'Hvad må sælges på Cykelbørsen? Cykler, el-cykler og cykeltilbehør, og hvad der ikke hører hjemme her.' },
  { path: '/databehandleraftale',    h1: 'Databehandleraftale',
    title: 'Databehandleraftale | Cykelbørsen',
    description: 'Databehandleraftale for Cykelbørsens onboarding-service til forhandlere.' },
];

// noindex tages med fra STATIC_APP_PAGES og gives videre til buildPage. Uden
// den i destrukturering-listen kastede retursætningen nedenfor
// "ReferenceError: noindex is not defined" og væltede hele prerender-jobbet.
/* Guides, Om os og de juridiske sider har deres fulde tekst i
   js/static-pages-content.js. Tidligere fik den raa HTML kun overskriften og
   een saetning (ca. 20 ord), og resten kom foerst med JavaScript. Google maatte
   rendere siden for at se indholdet, og guiderne laa i "Discovered - currently
   not indexed". Nu staar teksten i HTML'en, med samme markup som
   renderStaticPageView() i js/static-pages.js, saa appen ikke flytter noget
   naar den overtager. */
const STATIC_CONTENT_BY_PATH = new Map(
  Object.entries(STATIC_PAGE_ROUTES)
    .filter(([key]) => footerContent[key]?.body)
    .map(([key, path]) => [path, footerContent[key]]),
);

function staticAppPage({ path, h1, title, description, noindex }) {
  const full = STATIC_CONTENT_BY_PATH.get(path);
  const contentHtml = full ? `
    <div class="static-page">
      <h1 class="static-page-title">${full.title}</h1>
      <div class="static-page-body">${full.body.replace(/closeFooterModal\(\);openFooterModal\('contact'\)/g, "navigateTo('/kontakt')")}</div>
    </div>` : `
      <div class="static-prerender-page" style="max-width:820px;margin:0 auto;padding:32px 24px;">
        <h1 style="font-family:var(--font-sans);font-weight:var(--weight-heavy);letter-spacing:-0.02em;">${escHtml(h1)}</h1>
        <p>${escHtml(description)}</p>
      </div>`;
  const jsonldBlocks = [{
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: title,
    description,
    url: canonicalUrl(path),
    isPartOf: { '@type': 'WebSite', name: 'Cykelbørsen', url: BASE_URL },
  }];
  return { title, description, canonicalPath: path, jsonldBlocks, contentHtml, noindex };
}

/* ---------- Main ---------- */
async function main() {
  let count = 0;

  /* Annoncerne hentes FØRST, fordi mærke- og kategorisiderne nu linker til dem
     i deres rå HTML. Fejler kaldet, forbliver indekserne tomme, og siderne
     falder tilbage på den gamle "Henter …"-tekst — alt bygges stadig. */
  let bikes = null;
  try {
    bikes = await fetchSupabase(
      'bikes?is_active=eq.true&select=id,user_id,category,brand,model,price,is_giveaway,type,city,condition,year,size,size_cm,description,' +
      'bike_images(url,is_primary),profiles!user_id(seller_type,shop_name,name)'
    );
  } catch (err) {
    console.warn('Kunne ikke hente annoncer:', err.message);
  }

  /* Samme filter som generate-sitemap.mjs bruger, saa de to filer ikke kan
     komme til at pege paa hver sin liste. Fejler kaldet, springes
     forhandlersiderne over — resten bygges stadig. */
  let dealers = null;
  try {
    dealers = await fetchSupabase(
      'profiles?seller_type=eq.dealer&verified=eq.true&select=id,shop_name,name,city,address,postcode,phone,website,facebook,instagram,bio,avatar_url'
    );
    for (const d of dealers || []) DEALERS_BY_ID.set(d.id, d);
  } catch (err) {
    console.warn('Kunne ikke hente forhandlere:', err.message);
  }

  if (bikes) {
    for (const b of bikes) {
      const slug = brandToSlug((b.brand || '').trim());
      if (slug && /^[a-z0-9-]+$/.test(slug)) {
        if (!BIKES_BY_BRAND.has(slug)) BIKES_BY_BRAND.set(slug, []);
        BIKES_BY_BRAND.get(slug).push(b);
      }
      if (b.type) {
        if (!BIKES_BY_TYPE.has(b.type)) BIKES_BY_TYPE.set(b.type, []);
        BIKES_BY_TYPE.get(b.type).push(b);
      }
      if (b.user_id) {
        if (!BIKES_BY_DEALER.has(b.user_id)) BIKES_BY_DEALER.set(b.user_id, []);
        BIKES_BY_DEALER.get(b.user_id).push(b);
      }
    }
    console.log(`Indekserede ${bikes.length} annoncer til interne links (${BIKES_BY_BRAND.size} mærker, ${BIKES_BY_TYPE.size} typer).`);
  }

  /* "Populære mærker" i footeren: de otte mærker med flest aktive annoncer.
     Skrives både i TEMPLATE (alle prerendrede sider) og i index.html (forsiden),
     så listen aldrig peger på en mærkeside der er gået noindex. Mindst tre
     annoncer: ét spam-opslag skal ikke kunne købe sig et link på hver side.
     Fejler hentningen, står den sidst skrevne liste urørt. */
  if (bikes) {
    const top = [...BIKES_BY_BRAND.entries()]
      .filter(([, list]) => list.length >= 3)
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
      .slice(0, 8);
    if (top.length) {
      const links = top.map(([slug, list]) => {
        const name = BRANDS_META[slug]?.name || list[0].brand.trim();
        return `        <a href="/cykler/${slug}/" onclick="event.preventDefault();navigateTo('/cykler/${slug}')">${escHtml(name)}</a>\n`;
      }).join('');
      const re = /(<!-- footer-brands:[^\n]*-->\n)[\s\S]*?(\s*<!-- \/footer-brands -->)/;
      const swap = html => html.replace(re, (_, open, close) => open + links.replace(/\n$/, '') + close);
      TEMPLATE = swap(TEMPLATE);
      const indexPath = join(ROOT, 'index.html');
      const current = readFileSync(indexPath, 'utf8');
      const updated = swap(current);
      if (updated !== current) writeFileSync(indexPath, updated);
    }
  }

  // Mærke-sider — kun ASCII-slugs (accenttegn undgås pga. URL-encoding i filstier;
  // de virker stadig via 404.html-fallback + JS-render).
  for (const [slug, meta] of Object.entries(BRANDS_META)) {
    if (!/^[a-z0-9-]+$/.test(slug)) continue;
    const page = brandPage(slug, meta);
    writePage(page.canonicalPath, buildPage(page));
    count++;
  }

  // Blog-artikler
  for (const article of Object.values(BLOG_ARTICLES)) {
    const page = blogArticlePage(article);
    writePage(page.canonicalPath, buildPage(page));
    count++;
  }

  // Kategori-landingssider
  for (const [slug, meta] of Object.entries(CATEGORY_META)) {
    const page = categoryPage(slug, meta);
    writePage(page.canonicalPath, buildPage(page));
    count++;
  }

  // Oversigtssider
  for (const page of [blogOverviewPage(), brandsOverviewPage()]) {
    writePage(page.canonicalPath, buildPage(page));
    count++;
  }

  // Statiske app-ruter (kontakt, sell, bliv-forhandler, guides, juridiske sider…)
  // — de stod i sitemap.xml men blev aldrig prerendret → HTTP 404 for crawlere.
  /* Forhandlersider + oversigt med rigtigt indhold.
     dealer/ ryddes foerst, praecis som bike/: mister en forhandler sin
     verifikation, skal siden vaek frem for at blive staaende for evigt.
     Kun naar kaldet lykkedes — ellers ville et netvaerksglitch slette
     alle forhandlersider og lade sitemappet pege paa 404'ere. */
  if (dealers) {
    const dealerRoot = join(ROOT, 'dealer');
    if (existsSync(dealerRoot)) rmSync(dealerRoot, { recursive: true, force: true });
  }
  if (dealers && dealers.length) {
    for (const d of dealers) {
      const page = dealerPage(d);
      writePage(page.canonicalPath, buildPage(page));
      count++;
    }
    const oversigt = dealersOverviewPage(dealers);
    writePage(oversigt.canonicalPath, buildPage(oversigt));
    count++;
    console.log(`Prerendered ${dealers.length} forhandlersider + oversigt.`);
  }

  for (const def of STATIC_APP_PAGES) {
    /* Skalversionen af /forhandlere maa ikke overskrive den rigtige liste
       vi lige har skrevet. Fejlede forhandler-kaldet, bygges skallen som foer. */
    if (def.path === '/forhandlere' && dealers && dealers.length) continue;
    writePage(def.path, buildPage(staticAppPage(def)));
    count++;
  }

  console.log(`Prerendered ${count} statiske sider (mærker + blog + kategorier + oversigter + app-ruter).`);

  // Annonce-sider (/bike/:id) — bruger `bikes` hentet øverst i main().
  // Dynamiske OG-billeder (annoncens primærbillede) + Product-schema i rå-HTML
  // → delinger på Facebook/Messenger viser cyklen, og Bing/scrapers indekserer
  // uden JS.
  if (bikes) {
    // Ryd gamle annonce-sider, så solgte/inaktive annoncer forsvinder (deres
    // /bike/:id falder tilbage på 404.html + JS). Regenerér kun aktive.
    const bikeRoot = join(ROOT, 'bike');
    if (existsSync(bikeRoot)) rmSync(bikeRoot, { recursive: true, force: true });
    for (const b of bikes) {
      writePage(bikePath(b), buildPage(bikePage(b)));
      // Den gamle adresse (/bike/<uuid>) står i e-mails, delte links og
      // Googles indeks. Den får en videresendelse til den nye.
      writePage(`/bike/${b.id}`, redirectPage(bikePath(b)));
    }
    console.log(`Prerendered ${bikes.length} annonce-sider (med dynamiske OG-billeder).`);

    // Ukuraterede mærker med aktive annoncer: annonce-siderne linker
    // "Se alle <mærke>-cykler →" til /cykler/<slug> for ALLE mærker, og appen
    // renderer siden fint via getBrandMeta()-fallback — men uden prerender
    // svarer GitHub Pages 404 på ruten (Search Console: /cykler/omnium).
    // Generér derfor også en side pr. mærke der kun findes i annoncerne.
    const uncurated = new Map();
    for (const b of bikes) {
      const brand = (b.brand || '').trim();
      if (!brand) continue;
      const slug = brandToSlug(brand);
      if (!/^[a-z0-9-]+$/.test(slug)) continue;   // samme ASCII-regel som kuraterede
      if (BRANDS_META[slug] || uncurated.has(slug)) continue;
      uncurated.set(slug, brand);
    }
    for (const [slug, brand] of uncurated) {
      writePage(`/cykler/${slug}`, buildPage(brandPage(slug, getBrandMeta(brand))));
    }
    if (uncurated.size) console.log(`Prerendered ${uncurated.size} ukuraterede mærkesider (${[...uncurated.values()].join(', ')}).`);

    /* Ryd forældreløse mærkesider.

       En ukurateret mærkeside oprettes fordi et mærke har mindst én aktiv
       annonce. Sælges den sidste, holder scriptet op med at generere siden —
       men filen blev liggende for evigt. Den beholdt sit gamle indhold, kom
       aldrig i sitemappet, og fik hverken annonce-links eller noindex.
       cykler/helium/ var et eksempel: genereret dengang en Helium-cykel var
       til salg, og efterladt med forsidens overskrift som indhold.

       Uden det her samler der sig en ny hver gang et mærkes sidste cykel
       bliver solgt.

       Kun ukuraterede fjernes. Kuraterede mærker (BRANDS_META) genereres
       ubetinget hver kørsel og skal blive stående uanset lagerstatus — det er
       netop dem der venter på at et mærke dukker op igen. Og hele blokken
       ligger inde i `if (bikes)`, så en fejlet Supabase-hentning aldrig kan
       slette noget. */
    const keep = new Set([...Object.keys(BRANDS_META), ...uncurated.keys()]);
    const brandRoot = join(ROOT, 'cykler');
    if (existsSync(brandRoot)) {
      let removed = 0;
      for (const entry of readdirSync(brandRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || keep.has(entry.name)) continue;
        rmSync(join(brandRoot, entry.name), { recursive: true, force: true });
        removed++;
        console.log(`Fjernede forældreløs mærkeside: /cykler/${entry.name}`);
      }
      if (removed) console.log(`Ryddede ${removed} mærkeside(r) uden aktive annoncer og uden kurateret indhold.`);
    }
  } else {
    console.warn('Springer annonce-prerender over (ingen data) — beholder eksisterende /bike-sider.');
  }

  // Udlejnings-sider: /udlejning (browse, statisk) + /udlejning/:id (fra Supabase).
  let rentals = null;
  try {
    rentals = await fetchSupabase(
      'rental_items?is_active=eq.true&select=id,title,type,city,daily_rate,description,rental_item_images(url,is_primary)'
    );
  } catch (err) {
    console.warn('Kunne ikke hente udlejnings-items:', err.message);
  }

  // Ryd hele /udlejning-mappen (browse + gamle item-sider) FØR vi genskriver,
  // så deaktiverede udlejningscykler forsvinder. Kun hvis fetch lykkedes.
  if (rentals) {
    const rentalRoot = join(ROOT, 'udlejning');
    if (existsSync(rentalRoot)) rmSync(rentalRoot, { recursive: true, force: true });
  }
  // Browse-siden er statisk — skriv den altid.
  { const p = rentalBrowsePage(); writePage(p.canonicalPath, buildPage(p)); count++; }
  if (rentals) {
    for (const it of rentals) writePage(`/udlejning/${it.id}`, buildPage(rentalItemPage(it)));
    console.log(`Prerendered ${rentals.length} udlejnings-sider + /udlejning.`);
  }

  /* Genskriv de STATIC_APP_PAGES der ligger UNDER /udlejning/.
     De skrives i loopet laengere oppe, men rydningen ovenfor sletter hele
     mappen bagefter — saa /udlejning/lejeaftaler blev bygget og slettet i
     samme koersel og svarede 404, mens der stod et internt link til den.
     Skjult bag noindex i dag, saa det kostede ikke placeringer; men den
     ville stadig vaere vaek den dag udlejning aabnes. */
  const underUdlejning = STATIC_APP_PAGES.filter(def => def.path.startsWith('/udlejning/'));
  for (const def of underUdlejning) {
    writePage(def.path, buildPage(staticAppPage(def)));
  }
  if (underUdlejning.length) {
    console.log(`Genskrev ${underUdlejning.length} statisk(e) side(r) under /udlejning/ efter oprydningen.`);
  }
}

main().catch(err => {
  console.error('Prerender fejlede:', err);
  process.exit(1);
});
