#!/usr/bin/env node
// Static checks for the Vape Loft site. No dependencies. Run from anywhere:
//   node scripts/check-site.mjs
// Exits non-zero if any check fails.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://vapeloft.co.ke';
const WA_NUMBER = '254742405841';
const NEW_PAGE = '/vape-delivery-kenya/';

let failures = 0, passes = 0;
const fail = (m) => { failures++; console.log('  FAIL  ' + m); };
const ok = (m) => { passes++; if (process.env.VERBOSE) console.log('  ok    ' + m); };
const check = (cond, m) => (cond ? ok(m) : fail(m));
const section = (t) => console.log('\n' + t);

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const exists = (f) => fs.existsSync(path.join(ROOT, f)) && fs.statSync(path.join(ROOT, f)).isFile();

// ---- pages
const pages = ['index.html'];
for (const d of fs.readdirSync(ROOT, { withFileTypes: true })) {
  if (d.isDirectory() && !d.name.startsWith('.') && d.name !== 'scripts' && exists(`${d.name}/index.html`)) pages.push(`${d.name}/index.html`);
}
for (const g of ['disposable-vs-pod-system', 'what-do-puff-counts-mean', 'order-vapes-in-kenya']) if (exists(`guides/${g}/index.html`)) pages.push(`guides/${g}/index.html`);
const urlPathOf = (file) => '/' + file.replace(/index\.html$/, '');
const html = Object.fromEntries(pages.map((p) => [p, read(p)]));

// ---- helpers
function inlineScripts(src) {
  const out = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(src))) out.push({ attrs: m[1], code: m[2] });
  return out;
}
function resolveInternal(fromFile, ref) {
  // returns {file, hash} or null when external / non-file scheme
  if (/^(mailto:|tel:|javascript:|data:|#$)/i.test(ref)) return null;
  let u = ref;
  if (/^https?:\/\//i.test(u)) {
    if (!u.startsWith(ORIGIN)) return null;
    u = u.slice(ORIGIN.length) || '/';
  }
  if (u.startsWith('//')) return null;
  const hashIdx = u.indexOf('#');
  const hash = hashIdx >= 0 ? u.slice(hashIdx + 1) : '';
  let p = (hashIdx >= 0 ? u.slice(0, hashIdx) : u).split('?')[0];
  if (p === '') return { file: fromFile, hash };
  const base = p.startsWith('/') ? p : path.posix.join(path.posix.dirname('/' + fromFile), p);
  let rel = path.posix.normalize(base).replace(/^\//, '');
  if (rel === '' || rel.endsWith('/')) rel += 'index.html';
  return { file: rel, hash };
}
const idsIn = (src) => new Set([...src.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]));

// ============ 1. internal links + asset paths in HTML ============
section('1. Internal links and asset paths (HTML)');
for (const [file, src] of Object.entries(html)) {
  const markup = src.replace(/<script\b[\s\S]*?<\/script>/gi, '');
  const refs = [...markup.matchAll(/\b(?:href|src|poster)=["']([^"']+)["']/g)].map((m) => m[1]);
  let n = 0;
  for (const ref of refs) {
    if (/^https?:\/\//i.test(ref) && !ref.startsWith(ORIGIN)) continue; // external
    const r = resolveInternal(file, ref);
    if (!r) continue;
    n++;
    if (!exists(r.file)) { fail(`${file}: "${ref}" -> missing file ${r.file}`); continue; }
    if (r.hash && r.file.endsWith('.html')) {
      const target = html[r.file] ?? read(r.file);
      if (!idsIn(target).has(r.hash)) fail(`${file}: "${ref}" -> #${r.hash} not found in ${r.file}`);
      else ok(`${file}: ${ref}`);
    } else ok(`${file}: ${ref}`);
  }
  console.log(`  ${file}: ${n} internal references checked`);
}

// ============ 2. asset paths used from JS (images/videos) ============
section('2. Image and video paths referenced from JS');
const indexScripts = inlineScripts(html['index.html']);
const dataBlock = indexScripts.find((s) => /id=["']vl-data["']/.test(s.attrs));
const appBlock = indexScripts.find((s) => /id=["']vl-app["']/.test(s.attrs));
check(!!dataBlock && !!appBlock, 'index.html has vl-data and vl-app script blocks');
const ctx = vm.createContext({});
let api = null;
try {
  api = vm.runInContext(dataBlock.code + '\n;({allProducts, moreDevices, waUrl, buildListMessage, buildNeedMessage, listTotal, parsePrice, fmtKsh})', ctx);
} catch (e) { fail('vl-data block failed to execute: ' + e.message); }
if (api) {
  const paths = new Set(api.allProducts.map((p) => p.img).filter(Boolean));
  for (const lit of html['index.html'].matchAll(/["'`((]((?:images|videos|logo)\/[A-Za-z0-9._\/-]+)["'`)]/g)) paths.add(lit[1]);
  let missing = 0;
  for (const p of paths) if (!exists(p)) { fail(`index.html JS: ${p} does not exist`); missing++; }
  console.log(`  ${paths.size} distinct asset paths, ${missing} missing`);
  if (!missing) ok('all JS asset paths exist');
  check(api.allProducts.length > 50, `catalog data loaded (${api.allProducts.length} products)`);
}

// ============ 3. sitemap / robots ============
section('3. sitemap.xml and robots.txt');
const sitemap = read('sitemap.xml');
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
check(locs.includes(ORIGIN + NEW_PAGE), `sitemap lists ${ORIGIN + NEW_PAGE}`);
for (const f of pages) check(locs.includes(ORIGIN + urlPathOf(f)), `sitemap lists ${urlPathOf(f)}`);
for (const l of locs) {
  const r = resolveInternal('index.html', l);
  check(r && exists(r.file), `sitemap URL resolves to a file: ${l}`);
}
check(new Set(locs).size === locs.length, 'sitemap has no duplicate URLs');
check(/Sitemap:\s*https:\/\/vapeloft\.co\.ke\/sitemap\.xml/.test(read('robots.txt')), 'robots.txt points to sitemap.xml');
// canonical matches sitemap
for (const [file, src] of Object.entries(html)) {
  const c = /<link rel="canonical" href="([^"]+)"/.exec(src)?.[1];
  check(c === ORIGIN + urlPathOf(file), `${file}: canonical is ${ORIGIN + urlPathOf(file)} (found ${c})`);
}
// unique titles / descriptions
const titles = Object.values(html).map((s) => /<title>([^<]*)<\/title>/.exec(s)?.[1]);
const descs = Object.values(html).map((s) => /<meta name="description" content="([^"]*)"/.exec(s)?.[1]);
check(new Set(titles).size === titles.length && titles.every(Boolean), 'page titles are unique');
check(new Set(descs).size === descs.length && descs.every(Boolean), 'meta descriptions are unique');
for (const [i, f] of pages.entries()) if (descs[i] && descs[i].length > 160) fail(`${f}: meta description is ${descs[i].length} chars (over 160)`);

// ============ 4. JS syntax + JSON-LD ============
section('4. Inline JavaScript syntax and JSON-LD');
for (const [file, src] of Object.entries(html)) {
  let i = 0;
  for (const s of inlineScripts(src)) {
    i++;
    if (/type=["']application\/ld\+json["']/.test(s.attrs)) {
      try {
        const j = JSON.parse(s.code);
        ok(`${file}: JSON-LD #${i} parses (${j['@type']})`);
        if (j['@type'] === 'FAQPage') {
          const q = j.mainEntity || [];
          check(q.length >= 5 && q.every((x) => x.name && x.acceptedAnswer?.text), `${file}: FAQPage has ${q.length} complete questions`);
        }
      } catch (e) { fail(`${file}: JSON-LD #${i} invalid: ${e.message}`); }
      continue;
    }
    if (!s.code.trim()) continue;
    try { new vm.Script(s.code, { filename: `${file}#script${i}` }); ok(`${file}: script #${i} syntax`); }
    catch (e) { fail(`${file}: script #${i} syntax error: ${e.message}`); }
  }
}
// FAQPage on the new page and areaServed on homepage
const kenyaHtml = html['vape-delivery-kenya/index.html'] || '';
check(/"@type":\s*"FAQPage"/.test(kenyaHtml), 'Kenya page has FAQPage JSON-LD');
check(/<h1>Vape delivery across Kenya, based in Nairobi<\/h1>/.test(kenyaHtml), 'Kenya page H1 is correct');
check(/property="og:title"/.test(kenyaHtml) && /property="og:description"/.test(kenyaHtml) && /property="og:url"/.test(kenyaHtml), 'Kenya page has Open Graph tags');
const homeLd = inlineScripts(html['index.html']).filter((s) => /ld\+json/.test(s.attrs)).map((s) => JSON.parse(s.code));
const store = homeLd.find((j) => j['@type'] === 'OnlineStore');
const areas = [].concat(store?.areaServed || []).map((a) => a.name);
check(areas.includes('Nairobi') && areas.includes('Kenya'), `homepage areaServed includes Nairobi and Kenya (${areas.join(', ')})`);
const hrs = store?.openingHoursSpecification;
check(store?.telephone === '+' + WA_NUMBER && store?.contactPoint?.telephone === '+' + WA_NUMBER, 'homepage JSON-LD phone matches the WhatsApp number');
check(hrs?.opens === '09:00' && hrs?.closes === '23:30' && [].concat(hrs?.dayOfWeek || []).length === 7, 'homepage JSON-LD hours are daily 09:00-23:30');
check(store?.address?.addressCountry === 'KE' && /Westlands/.test(store?.address?.addressLocality || '') && !('streetAddress' in (store?.address || {})), 'homepage JSON-LD address is Westlands, Nairobi with no street address');
check(/Nairobi-based, delivering across Kenya/.test(store?.description || ''), 'homepage JSON-LD description says "Nairobi-based, delivering across Kenya"');

// ============ 5. wa.me encoding ============
section('5. wa.me links');
const STRICT = /^(?:[A-Za-z0-9\-_.~]|%[0-9A-F]{2})*$/; // uppercase hex, nothing else
function checkWa(url, where) {
  const m = /^https:\/\/wa\.me\/(\d+)(?:\?text=(.*))?$/.exec(url);
  if (!m) return fail(`${where}: malformed wa.me URL: ${url}`);
  if (m[1] !== WA_NUMBER) return fail(`${where}: wrong number ${m[1]}`);
  if (m[2] === undefined) return ok(`${where}: bare link`);
  if (!STRICT.test(m[2])) return fail(`${where}: not strictly percent-encoded: ${m[2]}`);
  try { decodeURIComponent(m[2]); } catch (e) { return fail(`${where}: invalid UTF-8 escape: ${m[2]}`); }
  ok(`${where}: ${decodeURIComponent(m[2])}`);
}
for (const [file, src] of Object.entries(html)) {
  const urls = [...src.matchAll(/(?:href|src)=["'](https?:\/\/wa\.me\/[^"']*)["']/g)].map((m) => m[1]);
  urls.forEach((u) => checkWa(u, file));
  console.log(`  ${file}: ${urls.length} static wa.me links checked`);
}
// no hand-built wa.me strings in JS (all must go through waUrl)
for (const s of indexScripts) {
  const lits = [...s.code.matchAll(/wa\.me\/[^\s"'`;)]*/g)].map((m) => m[0]);
  const bad = lits.filter((l) => !/^wa\.me\/"$/.test(l) && l !== 'wa.me/');
  check(bad.length === 0, `JS builds wa.me links only through waUrl()${bad.length ? ' (found ' + bad.join(', ') + ')' : ''}`);
}
if (api) {
  const nasty = [
    'Hi Vape Loft! What do you have available today?',
    "What's up? 100% sure & ok #1 + more = (yes) * ~ _ - .",
    'Emoji \u{1F44B}\u{1F3FD} \u{1F525} ✓ — café é Swahili: Habari, nataka pakiti mbili',
    'Line one\nLine two\r\nTab\there  "quoted" \\ slash / path ? query = x',
    '\u{1F600}'.repeat(30),
    'Lone surrogate \uD83D end \uDE00 start',
    '',
  ];
  for (const t of nasty) {
    const u = api.waUrl(t);
    checkWa(u, 'waUrl()');
    const decoded = decodeURIComponent(u.split('?text=')[1]);
    check(decoded === t.toWellFormed(), `waUrl round-trips ${JSON.stringify(t).slice(0, 50)}`);
  }
  // message builders
  const priced = [{ label: 'VOOM 70K Lemonade', price: 3500, qty: 2 }, { label: 'VOOM Orbis 15K Mixed Berry', price: 1500, qty: 1 }];
  const mixed = [...priced, { label: 'Nine Star Bar Plus Grape Ice', price: null, qty: 3 }];
  let msg = api.buildListMessage(priced, 'nairobi', 'Westlands');
  check(msg.includes('Estimated total (delivery fee not included): KSh 8,500'), 'list message: total when every item priced (2x3500 + 1500 = KSh 8,500)');
  check(msg.includes('Nairobi (our rider)') && msg.includes('Westlands'), 'list message: includes delivery type and town');
  msg = api.buildListMessage(mixed, 'outside', '');
  check(!/Estimated total/.test(msg), 'list message: no total when an item has no price');
  check(/- 3 x Nine Star Bar Plus Grape Ice(\n|$)/.test(msg) && !/Grape Ice @/.test(msg), 'list message: unpriced item listed without a price');
  check(msg.includes('Outside Nairobi (courier or PSV)'), 'list message: outside delivery type');
  const needs = api.buildNeedMessage({ name: ' Wanjiru \u{1F44B} ', town: 'Nakuru', type: 'outside', want: 'Two "Mango" & one mint\nplease #1' });
  checkWa(api.waUrl(needs), 'buildNeedMessage');
  check(needs.includes('Name: Wanjiru') && needs.includes('Nakuru') && needs.includes('Outside Nairobi'), 'need message includes the fields');
  checkWa(api.waUrl(api.buildNeedMessage({})), 'buildNeedMessage (empty form)');
  // every catalog + more-device item produces a clean link
  let bad = 0;
  for (const p of api.allProducts) { const u = api.waUrl(`Hi Vape Loft! I'd like to order: ${p.name} - ${p.price}.`); if (!STRICT.test(u.split('?text=')[1])) bad++; }
  for (const d of api.moreDevices) if (!STRICT.test(api.waUrl(`I'm interested in the ${d.name} (${d.price}).`).split('?text=')[1])) bad++;
  check(bad === 0, 'catalog-derived wa.me links are strictly encoded');
}

// ============ 6. content rules ============
section('6. Content rules');
for (const [file, src] of Object.entries(html)) {
  check(!/200 to (?:KSh |KES )?1,000/i.test(src), `${file}: no leftover "200 to 1,000" fee wording`);
  check(/18\+|18 or older/.test(src) && /nicotine/i.test(src), `${file}: adults-only / nicotine notice present`);
  check(!/\b(?:safer|healthier|healthy|quit smoking|cure|harmless|health benefit)/i.test(src.replace(/<script[\s\S]*?<\/script>/g, '')), `${file}: no health-claim wording`);
  check(/from KSh 200, depending on distance/i.test(src) || file === 'vape-delivery-kenya/index.html' && /from KSh 200/.test(src), `${file}: rider fee says "from KSh 200, depending on distance"`);
}
for (const f of pages) {
  if (f !== 'vape-delivery-kenya/index.html') check(html[f].includes(`href="${NEW_PAGE}"`), `${f} links to ${NEW_PAGE}`);
}
check((html['index.html'].match(/<a [^>]*href="\/vape-delivery-kenya\/"/g) || []).length >= 4, 'homepage links to the Kenya page from nav, delivery section, FAQ and footer');
check(html['vape-delivery-kenya/index.html'].includes('href="/vape-delivery-nairobi/"'), 'Kenya page links to the Nairobi page');

// ============ 7. image sizing + tap-target basics ============
section('7. Image dimensions (layout shift)');
for (const [file, src] of Object.entries(html)) {
  const tags = [...src.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  const noDim = tags.filter((t) => !/\bwidth=/.test(t) || !/\bheight=/.test(t));
  check(noDim.length === 0, `${file}: all ${tags.length} static/template <img> tags have width and height${noDim.length ? ' - missing on ' + noDim[0].slice(0, 80) : ''}`);
  const lazyOk = tags.filter((t) => /loading=/.test(t)).length;
  console.log(`  ${file}: ${lazyOk}/${tags.length} <img> tags set loading=`);
}

// ============ 8. product pages ============
section('8. Product pages (links, images, JSON-LD, sitemap)');
const PRODUCT_PAGES_LIST = ['voom-70k-kenya', 'voom-orbis-15k-kenya', 'voom-aura-13k-pod-system-kenya', 'nine-star-bar-plus-kenya'];
const PRODUCT_PAGES = {
  'voom-70k-kenya': { price: '3500', name: 'VOOM 70K', flavours: 22 },
  'voom-orbis-15k-kenya': { price: '1500', name: 'VOOM Orbis 15K', flavours: 8 },
  'voom-aura-13k-pod-system-kenya': { price: '2500', name: 'VOOM Aura 13K', flavours: 16 },
  'nine-star-bar-plus-kenya': { price: '2800', name: 'Nine Star Bar Plus', flavours: 12 },
};
for (const [slug, spec] of Object.entries(PRODUCT_PAGES)) {
  const f = `${slug}/index.html`, u = `/${slug}/`;
  check(exists(f), `${f} exists`);
  if (!exists(f)) continue;
  const src = html[f] ?? read(f);
  const short = spec.name.split(' ').slice(0, 2).join(' ');
  check(locs.includes(ORIGIN + u), `${slug}: listed in sitemap.xml`);
  check((src.match(/<h1[\s>]/g) || []).length === 1, `${slug}: exactly one H1`);
  const t = /<title>([^<]*)<\/title>/.exec(src)?.[1] || '', d = /<meta name="description" content="([^"]*)"/.exec(src)?.[1] || '';
  check(/Kenya/.test(t) && t.includes(short), `${slug}: title names product and Kenya`);
  check(/Kenya|Nairobi/.test(d) && d.length <= 160, `${slug}: meta description mentions Kenya/Nairobi, <=160 chars`);
  check(src.includes(`property="og:url" content="${ORIGIN + u}"`) && /property="og:image"/.test(src), `${slug}: Open Graph url and image`);
  check(html['index.html'].split(`href="${u}"`).length - 1 >= 2, `${slug}: linked from homepage (tabs row and footer)`);
  for (const other of Object.keys(PRODUCT_PAGES)) if (other !== slug) check(src.includes(`href="/${other}/"`), `${slug}: links to /${other}/`);
  for (const l of ['/vape-delivery-nairobi/', '/vape-delivery-kenya/', '/']) check(src.includes(`href="${l}"`), `${slug}: links to ${l}`);
  const cards = (src.match(/<li class="card">/g) || []).length;
  check(cards === spec.flavours, `${slug}: ${cards} flavour cards (expected ${spec.flavours})`);
  const imgs = [...src.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  check(imgs.length > 0 && imgs.every((i) => /loading="lazy"/.test(i) && /alt="[^"]{8,}"/.test(i) && /width="\d+"/.test(i) && /height="\d+"/.test(i)), `${slug}: ${imgs.length} images lazy-loaded with alt, width, height`);
  const waLinks = [...src.matchAll(/href="(https:\/\/wa\.me\/[^"]*)"/g)].map((m) => m[1]);
  check(waLinks.some((l) => decodeURIComponent(l.split('?text=')[1] || '').includes(short)), `${slug}: WhatsApp message names the product`);
  const lds = inlineScripts(src).filter((x) => /ld\+json/.test(x.attrs)).map((x) => JSON.parse(x.code));
  const prod = lds.find((j) => j['@type'] === 'Product'), faq = lds.find((j) => j['@type'] === 'FAQPage');
  check(!!prod && prod.name && prod.brand?.name && prod.description && prod.image, `${slug}: Product JSON-LD has name, brand, description, image`);
  if (prod) {
    const o = prod.offers || {};
    check(o.priceCurrency === 'KES' && /InStock$/.test(o.availability || ''), `${slug}: Offer has KES and InStock`);
    check(spec.price ? o.price === spec.price : !('price' in o), `${slug}: Offer price ${spec.price ?? 'omitted (ask on WhatsApp)'}`);
    check(String(prod.image).startsWith(ORIGIN + '/') && exists(String(prod.image).slice(ORIGIN.length + 1)), `${slug}: Product image URL resolves to a file`);
    if (spec.price) check(src.includes('KSh ' + Number(spec.price).toLocaleString('en-US')), `${slug}: page shows the KSh price`);
    else check(/ask on WhatsApp/i.test(src), `${slug}: page says ask on WhatsApp`);
  }
  const nq = faq?.mainEntity?.length || 0;
  check(nq >= 4 && nq <= 8, `${slug}: FAQPage JSON-LD with ${nq} questions (4-8 expected)`);
  check((src.match(/<details class="faq">/g) || []).length === nq, `${slug}: visible FAQ count matches FAQPage JSON-LD`);
  check(/from KSh 200, depending on distance/.test(src) && /courier or PSV/.test(src), `${slug}: Delivery section has rider fee and courier facts`);
}
if (api) {
  const priceOf = (dev) => [...new Set(api.allProducts.filter((p) => p.device === dev).map((p) => p.price))];
  check(priceOf('70k')[0] === 'KSh 3,500' && priceOf('orbis')[0] === 'KSh 1,500' && priceOf('aura')[0] === 'KSh 2,500' && priceOf('ninestar')[0] === 'KSh 2,800', 'product page prices match homepage data');
}

// ============ 9. landing pages (vapes-nairobi, vapes-kenya) ============
section('9. Landing pages: vapes-nairobi, vapes-kenya');
for (const slug of ['vapes-nairobi', 'vapes-kenya']) {
  const f = `${slug}/index.html`, u = `/${slug}/`;
  check(exists(f), `${f} exists`);
  if (!exists(f)) continue;
  const src = html[f] ?? read(f);
  check(locs.includes(ORIGIN + u), `${slug}: listed in sitemap.xml`);
  check((src.match(/<h1[\s>]/g) || []).length === 1, `${slug}: exactly one H1`);
  check(html['index.html'].includes(`href="${u}"`), `${slug}: linked from homepage footer`);
  for (const l of ['voom-70k-kenya', 'voom-orbis-15k-kenya', 'voom-aura-13k-pod-system-kenya', 'nine-star-bar-plus-kenya', 'vape-delivery-nairobi', 'vape-delivery-kenya'])
    check(src.includes(`href="/${l}/"`), `${slug}: links to /${l}/`);
  for (const p of PRODUCT_PAGES_LIST) check((html[`${p}/index.html`] || '').includes(`href="${u}"`), `${p}: footer links to ${u}`);
  const lds = inlineScripts(src).filter((x) => /ld\+json/.test(x.attrs)).map((x) => JSON.parse(x.code));
  const nq = lds.find((j) => j['@type'] === 'FAQPage')?.mainEntity?.length || 0;
  check(nq >= 5 && (src.match(/<details class="faq">/g) || []).length === nq, `${slug}: FAQPage JSON-LD (${nq}) matches visible FAQ`);
  check(!!lds.find((j) => j['@type'] === 'BreadcrumbList'), `${slug}: BreadcrumbList JSON-LD`);
  check(/from KSh 200, depending on distance/.test(src) && /courier or PSV/.test(src), `${slug}: rider fee and courier facts`);
  // price table must match the homepage data
  if (api) for (const [dev, label] of [['70k', 'VOOM 70K'], ['ultra', 'VOOM 70K Ultra'], ['meteor', 'VOOM Meteor'], ['orbis', 'VOOM Orbis 15K'], ['aura', 'VOOM Aura 13K Pod + Battery'], ['ninestar', 'Nine Star Bar Plus']]) {
    const price = api.allProducts.find((p) => p.device === dev).price;
    check(new RegExp(`${label.replace(/[+]/g, '\\+')}</a><br>[\\s\\S]*?<td>\\d+</td><td>${price}</td>`).test(src), `${slug}: ${label} price ${price} matches homepage data`);
  }
}

// ============ 10. price consistency ============
section('10. Price consistency (no stale prices, expected prices everywhere)');
{
  const EXPECT = { '70k': 'KSh 3,500', ultra: 'KSh 3,700', meteor: 'KSh 3,500', orbis: 'KSh 1,500', aura: 'KSh 2,500', ninestar: 'KSh 2,800', aurapod: null };
  if (api) {
    for (const [dev, price] of Object.entries(EXPECT)) {
      const ps = api.allProducts.filter((p) => p.device === dev);
      check(ps.length > 0 && ps.every((p) => p.price === price), `homepage data: every ${dev} flavour is ${price ?? 'Ask on WhatsApp'}`);
    }
    const md = Object.fromEntries(api.moreDevices.map((d) => [d.name, d.price]));
    const WANT = { 'Vapengin 6,500 puffs': 'KSh 2,950', 'Vapengin 13K puffs': 'KSh 3,200', 'Lost Mary MT 35K': 'KSh 3,700', 'Elfbar Ice King 30K': 'KSh 3,700', 'Elfbar Raya 25K': 'KSh 3,700', 'Solo Bar 50K': 'KSh 4,000', 'Vapengin Eros 20K': 'KSh 3,500' };
    check(JSON.stringify(md) === JSON.stringify(WANT), 'More devices: exact names and prices (no VOOM 20K cards, Eros added)');
  }
  // [stale regex, description] searched in every page's source, including encoded WhatsApp links
  const STALE = [
    [/VOOM 70K[^<"]{0,80}KSh(?: |%20)4(?:,|%2C)500|KSh(?: |%20)4(?:,|%2C)500/, 'old VOOM 70K price KSh 4,500'],
    [/Orbis[^<]{0,120}KSh 2,000|(?<!Pods from )KSh(?: |%20)2(?:,|%2C)000/, 'old Orbis price KSh 2,000'],
    [/Aura[^<]{0,160}KSh 2,600|KSh(?: |%20)2(?:,|%2C)600/, 'old Aura price KSh 2,600'],
    [/"price": "(?:4500|2000|2600)"/, 'old JSON-LD price'],
    [/Nine Star[^<]{0,120}(?:ask us for the price|ask on WhatsApp|price on request)/i, 'Nine Star still "ask for price"'],
    [/VOOM 20K/, 'VOOM 20K more-devices entry'],
    [/Vapengin[^\n]{0,200}?(?:2,900|2%2C900)|(?:2,900|2%2C900)[^\n]{0,120}?Vapengin|Jupiter(?:%20| )6500[^\n]{0,200}?(?:2,900|2%2C900)|Vapengin 6,500 puffs[^\n]{0,40}2,900/, 'old Vapengin Jupiter 6500 price KSh 2,900'],
    [/"price": "2900"/, 'old Vapengin JSON-LD price 2900'],
    [/Vapegin/i, 'misspelt brand "Vapegin"'],
    [/Ice King 30K[^<]{0,20}KSh 3,600|Raya 25K[^<]{0,20}KSh 3,500/, 'old Elfbar prices'],
    [/(?<!Elfbar )Raya 25K/, 'Raya 25K not named "Elfbar Raya 25K"'],
  ];
  for (const f of [...Object.keys(html), 'scripts/check-site.mjs'.replace(/.*/, '')].filter(Boolean)) {
    const src = html[f];
    if (typeof src !== 'string') continue;
    for (const [re, why] of STALE) {
      if (/old Orbis price|old JSON-LD price/.test(why) && (f.startsWith('vapengin-') || f.startsWith('guides/'))) continue; // KSh 2,000 / 2000 is the Jupiter 2 pod price there (checked in section 11)
      if (/misspelt brand/.test(why) && f.startsWith('vapengin-')) continue; // the Vapengin FAQ answers the Vapegin search
      check(!re.test(src), `${f}: no ${why}`);
    }
    if (f.startsWith('nine-star')) check(!/Ask%20on%20WhatsApp/.test(src), `${f}: no "Ask on WhatsApp" price links`);
  }
}

// ============ 11. Vapengin pages ============
section('11. Vapengin pages: Jupiter 6500 and Jupiter Plus 13K');
{
  const VP = {
    'vapengin-jupiter-6500-kenya': { name: 'Vapengin Jupiter 6500', price: '2950', shown: 'KSh 2,950', pod: { label: 'Jupiter 2 (6,500)', price: '2000', shown: 'KSh 2,000' }, flavours: 13, other: 'vapengin-jupiter-plus-13k-kenya', card: 'Vapengin 6,500 puffs' },
    'vapengin-jupiter-plus-13k-kenya': { name: 'Vapengin Jupiter Plus 13K', price: '3200', shown: 'KSh 3,200', pod: { label: 'Jupiter Plus (13K)', price: '2200', shown: 'KSh 2,200' }, flavours: 14, other: 'vapengin-jupiter-6500-kenya', card: 'Vapengin 13K puffs' },
  };
  for (const [slug, v] of Object.entries(VP)) {
    const f = `${slug}/index.html`, u = `/${slug}/`;
    check(exists(f), `${f} exists`);
    if (!exists(f)) continue;
    const src = html[f];
    check(locs.includes(ORIGIN + u), `${slug}: listed in sitemap.xml`);
    check((src.match(/<h1[\s>]/g) || []).length === 1 && src.includes(`<h1>${v.name} vape in Kenya</h1>`), `${slug}: one H1 naming the product`);
    const t = /<title>([^<]*)<\/title>/.exec(src)?.[1] || '', d = /<meta name="description" content="([^"]*)"/.exec(src)?.[1] || '';
    check(t.includes(v.name) && /Kenya/.test(t) && t.length <= 62, `${slug}: title names product and Kenya, <=62 chars (${t.length})`);
    check(d.includes(v.shown) && d.length <= 160, `${slug}: meta description includes ${v.shown}, <=160 chars`);
    check(src.includes(`property="og:url" content="${ORIGIN + u}"`) && /property="og:title"/.test(src) && /property="og:description"/.test(src), `${slug}: Open Graph tags`);
    check(!/<img\b/i.test(src) && !/og:image/.test(src), `${slug}: no images`);
    check(!/https?:\/\/(?!wa\.me|vapeloft\.co\.ke|schema\.org|fonts\.googleapis\.com|www\.sitemaps)/.test(src), `${slug}: no hotlinks to other sites`);
    const cards = (src.match(/<li class="card fl"/g) || []).length;
    check(cards === v.flavours, `${slug}: ${cards} flavour cards (expected ${v.flavours})`);
    const orders = [...src.matchAll(/<li class="card fl"[^>]*>.*?<strong>([^<]+)<\/strong>.*?href="([^"]+)"[^>]*>Order on WhatsApp<\/a><\/li>/g)];
    check(orders.length === v.flavours, `${slug}: every flavour card has an "Order on WhatsApp" button`);
    let badMsg = 0;
    for (const [, fl, url] of orders) {
      checkWa(url, `${slug} ${fl}`);
      const msg = decodeURIComponent(url.split('?text=')[1] || '');
      if (!(msg.includes(v.name) && msg.includes(fl.replace(/&amp;/g, '&')) && msg.includes(v.shown))) badMsg++;
    }
    check(badMsg === 0, `${slug}: every WhatsApp message names product, flavour and price`);
    check(new Set(orders.map((o) => o[1])).size === v.flavours, `${slug}: flavour names are unique`);
    for (const l of [`/${v.other}/`, '/vape-delivery-nairobi/', '/vape-delivery-kenya/', '/vapes-kenya/', '/']) check(src.includes(`href="${l}"`), `${slug}: links to ${l}`);
    check(src.includes(`href="/${slug}/"`) && html[`${v.other}/index.html`]?.includes(`href="/${slug}/"`), `${slug}: footer links here, and from ${v.other}`);
    const lds = inlineScripts(src).filter((x) => /ld\+json/.test(x.attrs)).map((x) => JSON.parse(x.code));
    const prod = lds.find((j) => j['@type'] === 'Product'), faq = lds.find((j) => j['@type'] === 'FAQPage');
    check(prod?.name === v.name && prod?.brand?.name === 'Vapengin', `${slug}: Product JSON-LD name and brand Vapengin`);
    const offers = [].concat(prod?.offers || []);
    check(offers.length === 2 && offers.every((x) => x['@type'] === 'Offer'), `${slug}: Product JSON-LD has exactly two Offers (kit and pod)`);
    const o = offers.find((x) => x.price === v.price) || {};
    check(o.priceCurrency === 'KES' && o.price === v.price && /InStock$/.test(o.availability || ''), `${slug}: Offer KES ${v.price} InStock`);
    const po = offers.find((x) => x.price === v.pod.price) || {};
    check(po.priceCurrency === 'KES' && /InStock$/.test(po.availability || '') && (po.name || '').includes(v.pod.label), `${slug}: pod Offer KES ${v.pod.price} (${v.pod.label})`);
    check(!/2,?900/.test(JSON.stringify(prod || {})) && !/2,900|2%2C900/.test(src), `${slug}: no KSh 2,900 anywhere on the page`);
    check(/<h2>Replacement pods<\/h2>/.test(src) && src.includes(`${v.pod.label} replacement pod is ${v.pod.shown}`) && /ask us which pod flavours are in stock/i.test(src), `${slug}: Replacement pods section shows ${v.pod.shown}`);
    const podBtn = /href="([^"]+)"[^>]*>Order a pod on WhatsApp<\/a>/.exec(src)?.[1];
    check(!!podBtn, `${slug}: "Order a pod on WhatsApp" button`);
    if (podBtn) { checkWa(podBtn, `${slug} pod`); const pm = decodeURIComponent(podBtn.split('?text=')[1] || ''); check(pm.includes(v.name) && pm.includes(v.pod.shown), `${slug}: pod WhatsApp message names product and ${v.pod.shown}`); }
    const podQ = (faq?.mainEntity || []).find((q) => q.name === 'Can I buy just a pod?');
    check(!!podQ && podQ.acceptedAnswer.text.includes(v.pod.shown) && /WhatsApp/.test(podQ.acceptedAnswer.text) && src.includes('<summary>Can I buy just a pod?</summary>'), `${slug}: FAQ "Can I buy just a pod?" (JSON-LD and visible)`);
    check(src.includes(v.shown), `${slug}: page shows ${v.shown}`);
    const nq = faq?.mainEntity?.length || 0;
    check(nq >= 4 && nq <= 7 && (src.match(/<details class="faq">/g) || []).length === nq, `${slug}: FAQPage (${nq} questions, 4-7) matches visible FAQ`);
    check((faq?.mainEntity || []).some((q) => q.name === 'Is it Vapegin or Vapengin?'), `${slug}: FAQ answers "Is it Vapegin or Vapengin?"`);
    check(/from KSh 200, depending on distance/.test(src) && /courier or PSV/.test(src), `${slug}: Delivery section has rider fee and courier facts`);
    check(!/Vapegin/.test(src.replace(/Is it Vapegin or Vapengin\?|Some people search for it as Vapegin/g, '')), `${slug}: "Vapegin" appears only in the FAQ`);
    // homepage card links here
    check(html['index.html'].includes(`name:"${v.card}"`) && html['index.html'].includes(`page:"${u}"`), `homepage More devices card "${v.card}" links to ${u}`);
    check(html['index.html'].includes(`<a href="${u}">`), `homepage footer links to ${u}`);
  }
  if (api) {
    check(api.moreDevices.filter((d) => d.note === 'Pods from KSh 2,000').length === 2 && api.moreDevices.filter((d) => d.note).every((d) => d.page && d.page.startsWith('/vapengin-')), 'homepage: only the two Vapengin cards carry "Pods from KSh 2,000"');
    check(api.moreDevices.filter((d) => d.page).length === 7, 'homepage: all seven More devices cards carry a page link');
  }
}

// ============ 12. Hub page (Solo Bar / Lost Mary / Elfbar) ============
section('12. Hub page: Solo Bar, Lost Mary, Elfbar');
const NEWP = {
  'solo-bar-50k-kenya': { name: 'Solo Bar 50K', brand: 'Solo Bar', price: '4000', shown: 'KSh 4,000', flavours: 13, card: 'Solo Bar 50K' },
  'lost-mary-mt-35k-kenya': { name: 'Lost Mary MT 35K', brand: 'Lost Mary', price: '3700', shown: 'KSh 3,700', flavours: 9, card: 'Lost Mary MT 35K' },
  'elfbar-ice-king-30k-kenya': { name: 'Elfbar Ice King 30K', brand: 'Elfbar', price: '3700', shown: 'KSh 3,700', flavours: 15, card: 'Elfbar Ice King 30K' },
  'elfbar-raya-25k-kenya': { name: 'Elfbar Raya 25K', brand: 'Elfbar', price: '3700', shown: 'KSh 3,700', flavours: 10, card: 'Elfbar Raya 25K' },
  'vapengin-eros-20k-kenya': { name: 'Vapengin Eros 20K', brand: 'Vapengin', price: '3500', shown: 'KSh 3,500', pod: { price: '2500', shown: 'KSh 2,500' }, flavours: 14, card: 'Vapengin Eros 20K' },
};
{
  const slug = 'solo-bar-lost-mary-elfbar-kenya', f = `${slug}/index.html`, u = `/${slug}/`;
  check(exists(f), `${f} exists`);
  if (exists(f)) {
    const src = html[f];
    check(locs.includes(ORIGIN + u), 'hub: listed in sitemap.xml');
    check((src.match(/<h1[\s>]/g) || []).length === 1, 'hub: exactly one H1');
    const t = /<title>([^<]*)<\/title>/.exec(src)?.[1] || '', d = /<meta name="description" content="([^"]*)"/.exec(src)?.[1] || '';
    check(t.length <= 62 && t.length > 0 && d.length <= 160, `hub: title <=62 (${t.length}) and description <=160 (${d.length})`);
    check(!Object.entries(html).some(([k, s2]) => k !== f && (/<title>([^<]*)<\/title>/.exec(s2)?.[1] === t || /<meta name="description" content="([^"]*)"/.exec(s2)?.[1] === d)), 'hub: unique title and description');
    check(src.includes(`<link rel="canonical" href="${ORIGIN + u}">`) && src.includes(`property="og:url" content="${ORIGIN + u}"`) && /property="og:title"/.test(src) && /property="og:description"/.test(src), 'hub: canonical and Open Graph');
    check(!/<img\b/i.test(src) && !/og:image/.test(src), 'hub: no images');
    const lds = inlineScripts(src).filter((x) => /ld\+json/.test(x.attrs)).map((x) => JSON.parse(x.code));
    const list = lds.find((j) => j['@type'] === 'ItemList'), faq = lds.find((j) => j['@type'] === 'FAQPage');
    check((list?.itemListElement || []).length === 7 && !/"Offer"|"Product"/.test(JSON.stringify(list || {})), 'hub: ItemList of 7 links, no duplicate Product/Offer markup');
    const cardsHub = [...src.matchAll(/<li class="card fl"><strong><a href="(\/[^"]+\/)">([^<]+)<\/a><\/strong><span>([^<]*)<\/span>/g)];
    check(cardsHub.length === 7, 'hub: one line per product (7)');
    const want = { ...Object.fromEntries(Object.entries(NEWP).map(([k, v]) => [`/${k}/`, v.shown])), '/vapengin-jupiter-plus-13k-kenya/': 'KSh 3,200', '/vapengin-jupiter-6500-kenya/': 'KSh 2,950' };
    for (const [, href, nm, line] of cardsHub) check(want[href] && line.includes(want[href]), `hub: ${nm} links to ${href} and shows ${want[href]}`);
    check(!/<h2>(Solo Bar 50K|Lost Mary MT 35K|Elfbar Ice King 30K|Elfbar Raya 25K)<\/h2>/.test(src) && !/>Order on WhatsApp<\/a>/.test(src), 'hub: does not repeat the product pages (no per-product sections or flavour order buttons)');
    const nq = faq?.mainEntity?.length || 0;
    check(nq >= 4 && nq <= 6 && (src.match(/<details class="faq">/g) || []).length === nq, `hub: FAQPage (${nq}, 4-6) matches visible FAQ`);
    check(/<h2>Delivery<\/h2>/.test(src) && /from KSh 200, depending on distance/.test(src) && /courier or PSV/.test(src), 'hub: Delivery section');
    check(/Adults 18\+ only/.test(src) && /Nicotine is addictive/.test(src) && !/cure|treat|healthier|safer|quit smoking/i.test(src), 'hub: 18+/nicotine notice, no health claims');
    for (const [k, s2] of Object.entries(html)) if (k !== f) check(s2.includes(`href="${u}"`), `${k}: links to hub ${u}`);
  }
}

// ============ 13. Five brand/product pages ============
section('13. Solo Bar, Lost Mary, Elfbar Ice King, Elfbar Raya and Vapengin Eros pages');
{
  for (const [slug, v] of Object.entries(NEWP)) {
    const f = `${slug}/index.html`, u = `/${slug}/`, eros = !!v.pod;
    check(exists(f), `${f} exists`);
    if (!exists(f)) continue;
    const src = html[f];
    check(locs.includes(ORIGIN + u), `${slug}: listed in sitemap.xml`);
    check((src.match(/<h1[\s>]/g) || []).length === 1 && src.includes(`<h1>${v.name} vape in Kenya</h1>`), `${slug}: one H1 naming the product`);
    const t = /<title>([^<]*)<\/title>/.exec(src)?.[1] || '', d = /<meta name="description" content="([^"]*)"/.exec(src)?.[1] || '';
    check(t.startsWith(`${v.name} Price in Kenya`) && t.endsWith('| Vape Loft') && t.length <= 60, `${slug}: title "${t}" (${t.length}, <=60)`);
    check(d.includes(v.shown) && d.length <= 160, `${slug}: meta description includes ${v.shown}, <=160 chars`);
    check(!Object.entries(html).some(([k, s2]) => k !== f && (/<title>([^<]*)<\/title>/.exec(s2)?.[1] === t || /<meta name="description" content="([^"]*)"/.exec(s2)?.[1] === d)), `${slug}: unique title and description`);
    check(src.includes(`<link rel="canonical" href="${ORIGIN + u}">`) && src.includes(`property="og:url" content="${ORIGIN + u}"`) && /property="og:title"/.test(src) && /property="og:description"/.test(src), `${slug}: canonical and Open Graph`);
    check(!/<img\b/i.test(src) && !/og:image/.test(src), `${slug}: no images`);
    check(!/https?:\/\/(?!wa\.me|vapeloft\.co\.ke|schema\.org|fonts\.googleapis\.com|www\.sitemaps)/.test(src), `${slug}: no hotlinks to other sites`);
    // flavour cards
    const cards = [...src.matchAll(/<li class="card fl"[^>]*>(.*?)<\/li>/g)].map((m) => m[1]);
    check(cards.length === v.flavours, `${slug}: ${cards.length} flavour cards (expected ${v.flavours})`);
    const names = cards.map((c) => /<strong>([^<]+)<\/strong>/.exec(c)?.[1].replace(/&amp;/g, '&'));
    check(new Set(names).size === v.flavours && names.every(Boolean), `${slug}: flavour names are unique`);
    check((src.match(/class="card fl" style="--acc:#[0-9a-fA-F]{6}"/g) || []).length === v.flavours, `${slug}: every card has a colour accent`);
    let badMsg = 0, btns = 0;
    cards.forEach((c, i) => {
      for (const [, url, label] of c.matchAll(/href="([^"]+)"[^>]*>(Order[^<]*on WhatsApp)<\/a>/g)) {
        btns++; checkWa(url, `${slug} ${names[i]}`);
        const msg = decodeURIComponent(url.split('?text=')[1] || '');
        const price = eros ? (/pod/i.test(label) ? v.pod.shown : v.shown) : v.shown;
        if (!(msg.includes(v.name) && msg.includes(names[i]) && msg.includes(price))) badMsg++;
      }
    });
    check(btns === v.flavours * (eros ? 2 : 1), `${slug}: ${btns} Order on WhatsApp buttons (${eros ? 'device and pod' : 'one'} per flavour)`);
    check(badMsg === 0, `${slug}: every WhatsApp message names product, flavour and price`);
    // prices shown
    check(src.includes(v.shown) && (!eros || src.includes(v.pod.shown)), `${slug}: page shows ${v.shown}${eros ? ' and ' + v.pod.shown : ''}`);
    // JSON-LD
    const lds = inlineScripts(src).filter((x) => /ld\+json/.test(x.attrs)).map((x) => JSON.parse(x.code));
    const prod = lds.find((j) => j['@type'] === 'Product'), faq = lds.find((j) => j['@type'] === 'FAQPage');
    check(prod?.name === v.name && prod?.brand?.name === v.brand, `${slug}: Product JSON-LD name and brand ${v.brand}`);
    const offers = [].concat(prod?.offers || []);
    check(offers.length === (eros ? 2 : 1) && offers.every((x) => x['@type'] === 'Offer' && x.priceCurrency === 'KES' && /InStock$/.test(x.availability || '') && x.url === ORIGIN + u), `${slug}: ${offers.length} Offer(s), KES, InStock`);
    check(offers.some((x) => x.price === v.price) && (!eros || offers.some((x) => x.price === v.pod.price)), `${slug}: Offer price ${v.price}${eros ? ' and pod ' + v.pod.price : ''}`);
    check(JSON.stringify(prod || {}).includes(`${v.flavours} `), `${slug}: JSON-LD description states ${v.flavours} flavours`);
    const nq = faq?.mainEntity?.length || 0;
    check(nq >= 4 && nq <= 6 && (src.match(/<details class="faq">/g) || []).length === nq, `${slug}: FAQPage (${nq}, 4-6) matches visible FAQ`);
    const fq = (faq?.mainEntity || []).find((q) => /flavours does/.test(q.name))?.acceptedAnswer.text || '';
    check(names.every((n) => fq.includes(n)), `${slug}: flavour FAQ lists all ${v.flavours} flavours`);
    check(/<h2>Delivery<\/h2>/.test(src) && /from KSh 200, depending on distance/.test(src) && /courier or PSV/.test(src), `${slug}: Delivery section has rider fee and courier facts`);
    // links
    const oth = Object.keys(NEWP).filter((k) => k !== slug);
    for (const l of [...oth, 'solo-bar-lost-mary-elfbar-kenya', 'vapengin-jupiter-6500-kenya', 'vapengin-jupiter-plus-13k-kenya', 'vape-delivery-nairobi', 'vape-delivery-kenya', 'vapes-kenya', 'vapes-nairobi']) check(src.includes(`href="/${l}/"`), `${slug}: links to /${l}/`);
    check(src.includes('href="/"'), `${slug}: links to homepage`);
    for (const [k, s2] of Object.entries(html)) if (k !== f) { const foot = s2.slice(s2.search(/<footer|footer-links/)); check(foot.includes(`href="${u}"`), `${k}: footer links to ${u}`); }
    check(/Adults 18\+ only/.test(src) && /Nicotine is addictive/.test(src) && !/cure|treat|healthier|safer|quit smoking/i.test(src), `${slug}: 18+/nicotine notice, no health claims`);
    // homepage card
    check(html['index.html'].includes(`name:"${v.card}"`) && html['index.html'].includes(`page:"${u}"`), `homepage More devices card "${v.card}" links to ${u}`);
    if (eros) {
      check(/up to 20,000 puffs/.test(src) && !/\b(?:mAh|watt|ml\b|nicotine strength|50mg|20mg|battery capacity)/i.test(src.replace(/Nicotine is addictive|Contains nicotine|nicotine vaping/gi, '')), `${slug}: "up to 20,000 puffs" and no invented specs`);
      check(/<h2>Replacement pods<\/h2>/.test(src) && src.includes(`replacement pod is ${v.pod.shown}`), `${slug}: Replacement pods section shows ${v.pod.shown}`);
      const pb = /href="([^"]+)"[^>]*>Order a pod on WhatsApp<\/a>/.exec(src)?.[1];
      check(!!pb && decodeURIComponent(pb.split('?text=')[1] || '').includes(v.pod.shown), `${slug}: "Order a pod on WhatsApp" names ${v.pod.shown}`);
      check((faq?.mainEntity || []).some((q) => q.name === 'Can I buy just a pod?' && q.acceptedAnswer.text.includes(v.pod.shown)) && src.includes('<summary>Can I buy just a pod?</summary>'), `${slug}: pod FAQ (JSON-LD and visible)`);
      check((faq?.mainEntity || []).some((q) => q.name === 'Is it Vapegin or Vapengin?'), `${slug}: FAQ answers Vapegin vs Vapengin`);
    }
    if (v.brand === 'Elfbar') check((faq?.mainEntity || []).some((q) => q.name === 'Is it Elfbar or Elf Bar?') && src.includes('<summary>Is it Elfbar or Elf Bar?</summary>'), `${slug}: FAQ on Elfbar / Elf Bar naming`);
  }
  check(html['index.html'].split('page:"/solo-bar-lost-mary-elfbar-kenya/"').length === 1, 'homepage: no More devices card points to the hub any more');
  const ice = html['elfbar-ice-king-30k-kenya/index.html'] || '';
  check(ice.includes('<strong>Cherry Pomegranate</strong>') && ice.indexOf('<strong>Cherry Pomegranate</strong>') > ice.indexOf('<strong>Blue Razz Ice</strong>') && ice.indexOf('<strong>Cherry Pomegranate</strong>') < ice.indexOf('<strong>Elfbull</strong>'), 'ice king: flavour #4 is in position 4');
}


// ============ 14. Buyer guides ============
section('14. Buyer guides (/guides/)');
{
  const G = ['disposable-vs-pod-system', 'what-do-puff-counts-mean', 'order-vapes-in-kenya'];
  const BANNED = /\b(safer|safe|quit|quitting|cessation|healthy|healthier|health|cure|cures|treat|treatment|medical|doctor|harmless|harm reduction)\b/i;
  const FORBIDDEN_SPECS = /(?:\bmAh|\bwatts?\b|\d+\s*ml\b|\d+\s*mg\b|nicotine strength|\d+%\s*nicotine)/i;
  const expectLinks = {
    'disposable-vs-pod-system': ['voom-orbis-15k-kenya', 'voom-70k-kenya', 'voom-aura-13k-pod-system-kenya', 'vapengin-jupiter-6500-kenya', 'vapengin-jupiter-plus-13k-kenya', 'vapengin-eros-20k-kenya', 'nine-star-bar-plus-kenya'],
    'what-do-puff-counts-mean': ['voom-70k-kenya', 'solo-bar-50k-kenya', 'lost-mary-mt-35k-kenya', 'elfbar-ice-king-30k-kenya', 'elfbar-raya-25k-kenya', 'vapengin-eros-20k-kenya', 'nine-star-bar-plus-kenya', 'voom-orbis-15k-kenya', 'vapengin-jupiter-plus-13k-kenya', 'voom-aura-13k-pod-system-kenya', 'vapengin-jupiter-6500-kenya'],
    'order-vapes-in-kenya': ['vape-delivery-nairobi', 'vape-delivery-kenya', 'voom-70k-kenya'],
  };
  const strip = (x) => x.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
  for (const g of G) {
    const f = `guides/${g}/index.html`, u = `/guides/${g}/`;
    check(exists(f), `${f} exists`);
    if (!exists(f)) continue;
    const src = html[f];
    check(locs.includes(ORIGIN + u), `${g}: listed in sitemap.xml`);
    check((src.match(/<h1[\s>]/g) || []).length === 1, `${g}: exactly one H1`);
    check((src.match(/<h2[\s>]/g) || []).length >= 3, `${g}: has clear H2 sections`);
    const t = /<title>([^<]*)<\/title>/.exec(src)?.[1] || '', d = /<meta name="description" content="([^"]*)"/.exec(src)?.[1] || '';
    check(t.length > 0 && t.length <= 60 && d.length >= 50 && d.length <= 160, `${g}: title <=60 (${t.length}) and description <=160 (${d.length})`);
    check(!Object.entries(html).some(([k, s2]) => k !== f && (/<title>([^<]*)<\/title>/.exec(s2)?.[1] === t || /<meta name="description" content="([^"]*)"/.exec(s2)?.[1] === d)), `${g}: unique title and description`);
    check(src.includes(`<link rel="canonical" href="${ORIGIN + u}">`) && src.includes(`property="og:url" content="${ORIGIN + u}"`) && /property="og:title"/.test(src) && /property="og:description"/.test(src) && /property="og:type"/.test(src), `${g}: canonical and Open Graph tags`);
    check(!/<img\b/i.test(src) && !/og:image/.test(src), `${g}: no images`);
    check(!/https?:\/\/(?!wa\.me|vapeloft\.co\.ke|schema\.org|fonts\.googleapis\.com|www\.sitemaps)/.test(src), `${g}: no hotlinks to other sites`);
    const lds = inlineScripts(src).filter((x) => /ld\+json/.test(x.attrs)).map((x) => JSON.parse(x.code));
    const art = lds.find((j) => j['@type'] === 'Article'), faq = lds.find((j) => j['@type'] === 'FAQPage');
    check(art?.headline === /<h1>([^<]*)<\/h1>/.exec(src)?.[1].replace(/&amp;/g, '&') && art?.datePublished === '2026-12-09' && art?.author?.name === 'Vape Loft' && art?.publisher?.name === 'Vape Loft', `${g}: Article JSON-LD (headline, datePublished 2026-12-09, author and publisher Vape Loft)`);
    const nq = faq?.mainEntity?.length || 0;
    check(nq >= 3 && nq <= 5 && (src.match(/<details class="faq">/g) || []).length === nq, `${g}: FAQPage (${nq}, 3-5) matches visible FAQ`);
    check((faq?.mainEntity || []).every((q) => src.includes(`<summary>${q.name.replace(/&/g, '&amp;')}</summary>`) && src.includes(q.acceptedAnswer.text.replace(/&/g, '&amp;'))), `${g}: FAQ JSON-LD text appears on the page`);
    const waBtn = [...src.matchAll(/href="(https:\/\/wa\.me\/[^"]+)"[^>]*>Ask on WhatsApp<\/a>/g)];
    check(waBtn.length >= 1, `${g}: has an "Ask on WhatsApp" button`);
    for (const [, url] of waBtn) check(url.startsWith(`https://wa.me/${WA_NUMBER}`), `${g}: Ask on WhatsApp uses ${WA_NUMBER}`);
    for (const l of expectLinks[g]) check(src.includes(`href="/${l}/"`), `${g}: links to /${l}/`);
    for (const o of G.filter((x) => x !== g)) check(src.includes(`href="/guides/${o}/"`), `${g}: links to guide /guides/${o}/`);
    check(src.includes('href="/"'), `${g}: links to homepage`);
    const foot = src.slice(src.search(/<footer/));
    for (const o of G) check(foot.includes(`href="/guides/${o}/"`), `${g}: footer links to /guides/${o}/`);
    check(/Adults 18\+ only/.test(src) && /Nicotine is addictive/.test(src) && /id="gate"/.test(src), `${g}: 18+/nicotine notice and age gate`);
    const text = strip(src).replace(/<[^>]+>/g, ' ') + ' ' + lds.map((j) => JSON.stringify(j)).join(' ');
    const bad = BANNED.exec(text);
    check(!bad, `${g}: no banned health phrases${bad ? ' (found "' + bad[0] + '")' : ''}`);
    const badSpec = FORBIDDEN_SPECS.exec(text);
    check(!badSpec, `${g}: no nicotine strengths or battery specs${badSpec ? ' (found "' + badSpec[0] + '")' : ''}`);
    check(!/\b\d+\s*(?:minutes?|hours?|days?)\b/i.test(text.replace(/9AM to 11:30PM/g, '')), `${g}: no delivery times quoted`);
  }
  const pg = html['guides/what-do-puff-counts-mean/index.html'] || '';
  const priceFacts = { 'voom-70k-kenya': 'KSh 3,500', 'solo-bar-50k-kenya': 'KSh 4,000', 'lost-mary-mt-35k-kenya': 'KSh 3,700', 'elfbar-ice-king-30k-kenya': 'KSh 3,700', 'elfbar-raya-25k-kenya': 'KSh 3,700', 'vapengin-eros-20k-kenya': 'KSh 3,500', 'nine-star-bar-plus-kenya': 'KSh 2,800', 'voom-orbis-15k-kenya': 'KSh 1,500', 'vapengin-jupiter-plus-13k-kenya': 'KSh 3,200', 'voom-aura-13k-pod-system-kenya': 'KSh 2,500', 'vapengin-jupiter-6500-kenya': 'KSh 2,950' };
  for (const [slug, price] of Object.entries(priceFacts)) {
    const row = new RegExp(`<tr><td><a href="/${slug}/">[^<]*</a></td>.*?</tr>`).exec(pg)?.[0] || '';
    check(row.includes(price) && (html[`${slug}/index.html`] || '').includes(price), `puff table: ${slug} row shows ${price}, matching its product page`);
  }
  const ord = html['guides/order-vapes-in-kenya/index.html'] || '';
  check(/from KSh 200, depending on distance/.test(ord) && /You pay on delivery/.test(ord) && /courier or PSV/.test(ord) && /Payment is made first/.test(ord) && /receipt/.test(ord) && /no minimum order/i.test(ord), 'order guide: uses the delivery facts from the site');
  const home = html['index.html'];
  const gl = home.slice(home.indexOf('Guides: '), home.indexOf('Guides: ') + 700);
  for (const g of G) {
    check(gl.includes(`href="/guides/${g}/"`), `homepage: Guides line links to /guides/${g}/`);
    check(home.slice(home.indexOf('<footer')).includes(`href="/guides/${g}/"`), `homepage: footer links to /guides/${g}/`);
    for (const [k, s2] of Object.entries(html)) if (!k.startsWith('guides/') && k !== 'index.html') check(s2.slice(s2.search(/<footer/)).includes(`href="/guides/${g}/"`), `${k}: footer links to /guides/${g}/`);
  }
}

console.log(`\n${failures ? 'FAILED' : 'PASSED'}: ${passes} checks passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
