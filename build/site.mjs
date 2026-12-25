#!/usr/bin/env node
/**
 * Site build: the SEO layer around the hand-written pages.
 *
 *   node build/build.mjs     parses the compendium, writes build/verses.json
 *   node build/site.mjs      everything below
 *
 * Writes
 *   verses/index.html + verses/<n>.html   one page per verse (homage, 1-37, colophon)
 *   handout.html                          every verse with one question, for printing
 *   learn/index.html + learn/<slug>.html  published articles only
 *   sitemap.xml, robots.txt, llms.txt, feed.xml
 *   the <head> block (analytics tag, description, canonical, Open Graph, icons,
 *   JSON-LD) into the hand-written pages, between <!-- seo:begin --> and <!-- seo:end -->
 *
 * Every page, generated or hand-written, gets the analytics tag from here
 * (site.json `analytics.script`), and the build fails if a page ends up without it.
 *
 *   node build/site.mjs --preview   also renders queued/review/draft articles
 *                                   into .preview/ (gitignored; build/serve.mjs shows it)
 *
 * Articles live in content/articles/*.md with a frontmatter `status`:
 *   brief -> draft -> review -> queued -> published
 * Only `published` reaches the live site. The drip flips the next `queued` one.
 *
 * Zero npm dependencies, like build.mjs. Vercel serves the repo root with
 * cleanUrls, so /verses/11 is verses/11.html and /learn is learn/index.html.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PREVIEW = process.argv.includes('--preview');
const OUT = PREVIEW ? path.join(ROOT, '.preview') : ROOT;

const SITE = JSON.parse(fs.readFileSync(path.join(HERE, 'site.json'), 'utf8'));
const DATA = JSON.parse(fs.readFileSync(path.join(HERE, 'verses.json'), 'utf8'));
const NOTES = JSON.parse(fs.readFileSync(path.join(ROOT, 'content', 'verse-notes.json'), 'utf8'));
const ORIGIN = SITE.origin.replace(/\/$/, '');

const problems = [];
const warnings = [];
const fail = m => problems.push(m);
const warn = m => warnings.push(m);

/* ---------------------------------------------------------------- helpers */

const esc = s => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const stripTags = s => String(s ?? '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
const slugify = s => stripTags(s).toLowerCase()
  .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const url = p => ORIGIN + (p === '/' ? '/' : p);
const clip = (s, n = 158) => {
  s = stripTags(s).replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1);
  return cut.slice(0, cut.lastIndexOf(' ')).replace(/[,;:.\s]+$/, '') + '…';
};
// <title> text: the first candidate that fits 65 characters, else the last clipped at a word.
const fit = (...c) => c.find(t => t.length <= 65) || clip(c[c.length - 1], 65);
const today = () => new Date().toISOString().slice(0, 10);
const fmtDate = iso => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US',
  { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

function write(rel, content) {
  const dest = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content, 'utf8');
  return rel;
}

function gitDate(rel, except) {
  try {
    const paths = `"${rel}"${except ? ` ":(exclude)${except}"` : ''}`;
    const d = execSync(`git log -1 --format=%cs -- ${paths}`, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().trim();
    if (d) return d;
  } catch { /* not a git checkout */ }
  const f = path.join(ROOT, rel);
  return fs.existsSync(f) ? fs.statSync(f).mtime.toISOString().slice(0, 10) : today();
}

/* --------------------------------------------------------------- verses */

const VERSES = DATA.verses;
// lastmod from git history (playbook §3.6): the verse pages change when the compendium does.
// Learn articles live under content/ too and do not count. When a change to this script or to
// site.json alters what the verse pages say, set versesRevised in site.json to that day.
const VERSES_DATE = [gitDate('content', 'content/articles'), gitDate('build/sources.json'), SITE.versesRevised].sort().pop();
const isNum = v => typeof v.n === 'number';
const verseSlug = v => String(v.n);
const versePath = v => `/verses/${verseSlug(v)}`;
const byKey = new Map(VERSES.map(v => [String(v.n), v]));

function verseName(v) {
  if (v.n === 'homage') return 'The Homage';
  if (v.n === 'colophon') return 'The Closing Verses';
  return `Verse ${v.n}`;
}
function verseTitle(v) {
  return `${verseName(v)}: ${v.topic}`;
}
function verseLabel(v) {           // short, for lists and links
  return isNum(v) ? `${v.n}. ${v.topic}` : verseName(v);
}

/* -------------------------------------------------------------- articles */

// YAML subset: `key: value`, `key: [a, b]`, and indented `- item` / `- q: ...` lists.
function scalar(s) {
  s = String(s).trim();
  if (s.startsWith('[') && s.endsWith(']'))
    return s.slice(1, -1).split(',').map(x => scalar(x)).filter(x => x !== '');
  if ((s.startsWith('"') && s.endsWith('"') && s.length > 1) ||
      (s.startsWith("'") && s.endsWith("'") && s.length > 1))
    return s.slice(1, -1).replace(/\\"/g, '"');
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~' || s === '') return s === '' ? '' : null;
  return s;
}

// "value   # note" -> "value". A # inside quotes or a URL fragment has no space before it.
const uncomment = s => /^\s*["']/.test(s.replace(/^\s*-\s+/, '')) ? s : s.replace(/\s+#\s.*$/, '');

function parseFrontmatter(text) {
  const m = text.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { data: {}, body: text };
  const data = {};
  const lines = m[1].split('\n');
  const keyRe = /^([A-Za-z_][\w-]*):\s*(.*)$/;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) { i++; continue; }
    const km = line.match(keyRe);
    if (!km) { i++; continue; }
    const key = km[1];
    const rest = uncomment(km[2]);
    if (rest.trim() !== '') { data[key] = scalar(rest); i++; continue; }
    const items = [];
    i++;
    while (i < lines.length && (/^\s+\S/.test(lines[i]) || !lines[i].trim())) {
      const l = lines[i];
      if (!l.trim()) { i++; continue; }
      const lm = uncomment(l).match(/^\s*-\s+(.*)$/);
      if (lm) {
        const kv = lm[1].match(keyRe);
        if (kv && !/^https?:/i.test(lm[1])) items.push({ [kv[1]]: scalar(kv[2]) });
        else items.push(scalar(lm[1]));
      } else {
        const kv = l.trim().match(keyRe);
        const last = items[items.length - 1];
        if (kv && last && typeof last === 'object') last[kv[1]] = scalar(kv[2]);
      }
      i++;
    }
    data[key] = items.length ? items : null;   // "date:" with nothing after it is empty, not a list
  }
  return { data, body: m[2] };
}

// Inline markdown: [[v11]] / [[v11|text]] verse links, [text](url), **bold**, *italic*.
function inline(s, ctx) {
  return esc(s)
    .replace(/\[\[(v?\d+|homage|colophon)(?:\|([^\]]+))?\]\]/g, (_, ref, text) => {
      const k = ref.replace(/^v/, '');
      const v = byKey.get(k);
      if (!v) { ctx?.errors.push(`unknown verse reference [[${ref}]]`); return text || ref; }
      ctx?.verses.add(k);
      return `<a href="${versePath(v)}">${text || verseName(v)}</a>`;
    })
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, href) => {
      const ext = /^https?:/i.test(href.replace(/&amp;/g, '&')) && !href.includes(ORIGIN.replace(/^https?:\/\//, ''));
      return ext ? `<a href="${href}" target="_blank" rel="noopener">${text}</a>` : `<a href="${href}">${text}</a>`;
    })
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');
}

// The site's lotus mark (the favicon's three petals), used as an ornament on ritual pages.
const LOTUS = '<svg class="lotus" viewBox="6 8 52 48" aria-hidden="true"><path d="M32 11c7.5 7.5 10 15.5 10 23 0 7.2-4 12.2-10 15-6-2.8-10-7.8-10-15 0-7.5 2.5-15.5 10-23z" fill="#E8A84A"/><path d="M26.5 48.5C18 48 11.5 43 9 34.5c7-1.5 12.5.5 16 4.5.5 3.7 1 6.7 1.5 9.5z" fill="#C8821A"/><path d="M37.5 48.5C46 48 52.5 43 55 34.5c-7-1.5-12.5.5-16 4.5-.5 3.7-1 6.7-1.5 9.5z" fill="#C8821A"/><rect x="13" y="52" width="38" height="3" rx="1.5" fill="#C8821A"/></svg>';
const ORNAMENT = `<div class="orn" role="presentation"><span></span>${LOTUS}<span></span></div>`;
// Line icons a heading can open with, written :name: (for example "### :bowl: 2. Invite...").
const ico = d => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  lotus: ico('<path d="M12 4c2.8 2.8 3.8 5.8 3.8 8.6 0 2.7-1.5 4.6-3.8 5.6-2.3-1-3.8-2.9-3.8-5.6C8.2 9.8 9.2 6.8 12 4z"/><path d="M9.9 18c-3.2-.2-5.6-2.1-6.6-5.3 2.6-.6 4.7.2 6 1.7"/><path d="M14.1 18c3.2-.2 5.6-2.1 6.6-5.3-2.6-.6-4.7.2-6 1.7"/><path d="M6 20.5h12"/>'),
  bowl: ico('<path d="M4 11h16a8 8 0 0 1-16 0z"/><path d="M9 20.5h6"/><path d="M12 3.5c-1 1.5 1 2.5 0 4"/>'),
  flame: ico('<path d="M12 3c3 4 5 6.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2.5-5 .3 1.6 1 2.4 2 3 .3-2.8-.2-5.5.5-8z"/><path d="M8 21h8"/>'),
  eye: ico('<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.8"/>'),
  heart: ico('<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>'),
  gate: ico('<path d="M5 21V11a7 7 0 0 1 14 0v10"/><path d="M3 21h18"/><path d="M12 21v-5"/>'),
  moon: ico('<path d="M19 14.5A8 8 0 1 1 9.5 5a6.5 6.5 0 0 0 9.5 9.5z"/>')
};

// Block markdown: ## headings, paragraphs, > quotes, - and 1. lists, and "* * *" for an ornament.
function markdown(src, ctx) {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  const para = [];
  // A line ending in a backslash breaks there (for prayers and verse set line by line).
  const flush = () => {
    if (!para.length) return;
    const text = para.map(l => l.replace(/\\$/, '\u0001')).join(' ');
    // A paragraph that is only "→ [text](url)" becomes a button.
    const btn = text.match(/^→\s*(\[[^\]]+\]\([^)\s]+\))$/);
    if (btn) { out.push(`<p class="jump">${inline(btn[1], ctx)}</p>`); para.length = 0; return; }
    out.push(`<p>${inline(text, ctx).replace(/\u0001 ?/g, '<br>')}</p>`);
    para.length = 0;
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) { flush(); i++; continue; }
    if ((m = line.match(/^(#{2,4})\s+(.+?)\s*$/))) {
      flush();
      const lvl = m[1].length;
      const im = m[2].match(/^:([a-z]+):\s*(.+)$/);
      const icon = im && ICONS[im[1]] ? ICONS[im[1]] : '';
      const text = icon ? im[2] : m[2];
      const id = slugify(text);
      if (lvl === 2) ctx.toc.push({ id, text: stripTags(inline(text)) });
      out.push(`<h${lvl} id="${id}">${icon}${inline(text, ctx)}</h${lvl}>`);
      i++; continue;
    }
    if (/^\* \* \*\s*$/.test(line)) { flush(); out.push(ORNAMENT); i++; continue; }
    if (/^>/.test(line)) {
      flush();
      const buf = [];
      while (i < lines.length && /^>/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      out.push(`<blockquote>${markdown(buf.join('\n'), { ...ctx, toc: [] })}</blockquote>`);
      continue;
    }
    const listRe = /^\s*([-*]|\d+[.)])\s+/;
    if (listRe.test(line)) {
      flush();
      const ordered = /^\s*\d/.test(line);
      const items = [];
      while (i < lines.length && (listRe.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        if (listRe.test(lines[i])) items.push(lines[i].replace(listRe, ''));
        else items[items.length - 1] += ' ' + lines[i].trim();
        i++;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map(t => `<li>${inline(t, ctx)}</li>`).join('')}</${tag}>`);
      continue;
    }
    para.push(line.trim());
    i++;
  }
  flush();
  return out.join('\n');
}

const STATUSES = ['brief', 'draft', 'review', 'queued', 'published'];

function loadArticles() {
  const dir = path.join(ROOT, 'content', 'articles');
  if (!fs.existsSync(dir)) return [];
  const list = [];
  const slugs = new Set();
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.md') && !f.startsWith('_'))) {
    const { data, body } = parseFrontmatter(fs.readFileSync(path.join(dir, file), 'utf8'));
    const a = { file, ...data, body };
    a.slug = a.slug || file.replace(/\.md$/, '').replace(/^\d+-/, '');
    a.status = a.status || 'brief';
    a.verses = (Array.isArray(a.verses) ? a.verses : a.verses != null ? [a.verses] : []).map(String);
    a.faq = Array.isArray(a.faq) ? a.faq.filter(f => f && f.q && f.a) : [];
    a.sources = Array.isArray(a.sources) ? a.sources : [];
    a.keywords = Array.isArray(a.keywords) ? a.keywords : [];

    const where = `content/articles/${file}`;
    if (!STATUSES.includes(a.status)) fail(`${where}: unknown status "${a.status}"`);
    if (slugs.has(a.slug)) fail(`${where}: duplicate slug "${a.slug}"`);
    slugs.add(a.slug);
    if (!a.title) fail(`${where}: no title`);
    for (const k of a.verses) if (!byKey.has(k)) fail(`${where}: verses lists unknown verse ${k}`);
    if (a.cluster && !SITE.clusters[a.cluster]) warn(`${where}: cluster "${a.cluster}" is not in site.json`);

    const live = a.status === 'published';
    if (live || a.status === 'queued') {
      // The briannuckols.com drip stalled on outline stubs; nothing half-written gets past queued.
      if (!a.description) fail(`${where}: ${a.status} article needs a description`);
      if (!a.answer) fail(`${where}: ${a.status} article needs an answer (the 40 to 60 word direct answer)`);
      const words = body.split(/\s+/).filter(Boolean).length;
      if (words < 500) fail(`${where}: ${a.status} article is ${words} words; under 500 reads as a stub`);
      const marker = (body + JSON.stringify(a.faq)).match(/\b(STUB|TODO|TK)\b|\[verify\]|\[cite\]/);
      if (marker) fail(`${where}: ${a.status} article still carries "${marker[0]}"`);
    }
    if (live && !/^\d{4}-\d{2}-\d{2}$/.test(String(a.date || ''))) fail(`${where}: published article needs date: YYYY-MM-DD`);
    if (a.description && String(a.description).length > 170) warn(`${where}: description is ${String(a.description).length} chars (aim for 150 to 160)`);
    list.push(a);
  }
  return list.sort((x, y) => (x.order ?? 999) - (y.order ?? 999) || x.slug.localeCompare(y.slug));
}

/* ------------------------------------------------------------- JSON-LD */

const ID = {
  website: `${ORIGIN}/#website`,
  org: `${ORIGIN}/#organization`,
  text: `${ORIGIN}/#text`,
  book: `${ORIGIN}/#olga-book`
};

const LD = {
  website: () => ({
    '@type': 'WebSite', '@id': ID.website, url: url('/'), name: SITE.siteName,
    inLanguage: SITE.language, publisher: { '@id': ID.org }
  }),
  organization: () => ({
    '@type': 'Organization', '@id': ID.org, name: SITE.publisherName, url: url('/'),
    logo: { '@type': 'ImageObject', url: url('/assets/apple-touch-icon.png') }
  }),
  text: () => ({
    '@type': 'Book', '@id': ID.text, name: SITE.text.title,
    alternateName: SITE.text.alternateNames, sameAs: SITE.text.sameAs,
    author: {
      '@type': 'Person', name: SITE.text.author,
      alternateName: SITE.text.authorAlternateNames, sameAs: SITE.text.authorSameAs,
      birthDate: SITE.text.authorDates.split('–')[0], deathDate: SITE.text.authorDates.split('–')[1]
    },
    inLanguage: 'bo', locationCreated: SITE.text.composed,
    about: ['Bodhisattva', 'Bodhicitta', 'Lojong', 'Tibetan Buddhism']
  }),
  book: () => ({
    '@type': 'Book', '@id': ID.book, name: SITE.book.name, alternateName: SITE.book.alternateName,
    author: { '@type': 'Person', name: SITE.book.author },
    inLanguage: SITE.book.inLanguage, about: { '@id': ID.text }, description: SITE.book.note
  }),
  course: () => ({
    '@type': 'Course', name: 'The 37 Practices of a Bodhisattva: a ten-week study group',
    description: SITE.pages['toolkit.html'].description,
    url: url('/toolkit'), provider: { '@id': ID.org }, isAccessibleForFree: true,
    about: { '@id': ID.text }, inLanguage: SITE.language,
    hasCourseInstance: {
      '@type': 'CourseInstance', courseMode: 'Blended', courseWorkload: 'PT15H',
      courseSchedule: { '@type': 'Schedule', repeatFrequency: 'P1W', repeatCount: 10, duration: 'PT90M' }
    }
  })
};

function breadcrumbs(trail) {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: trail.map((t, i) => ({ '@type': 'ListItem', position: i + 1, name: t.name, item: url(t.path) }))
  };
}

const ldScript = nodes => nodes.length
  ? `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': nodes })
      .replace(/</g, '\\u003c')}</script>`
  : '';

/* ------------------------------------------------------------------ head */

function seoHead({ title, description, pathName, type = 'website', ld = [], noindex = false, published, modified }) {
  const canonical = url(pathName);
  const tags = [
    // First and synchronous: assets/analytics.js sets the consent defaults before Google's tag loads.
    SITE.analytics?.script && `<script src="${SITE.analytics.script}"></script>`,
    description && `<meta name="description" content="${esc(description)}">`,
    `<link rel="canonical" href="${canonical}">`,
    noindex && `<meta name="robots" content="noindex, follow">`,
    `<meta property="og:site_name" content="${esc(SITE.siteName)}">`,
    `<meta property="og:type" content="${type}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    description && `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:url" content="${canonical}">`,
    SITE.ogImage && `<meta property="og:image" content="${url(SITE.ogImage)}">`,
    `<meta name="twitter:card" content="${SITE.ogImage ? 'summary_large_image' : 'summary'}">`,
    published && `<meta property="article:published_time" content="${published}">`,
    modified && `<meta property="article:modified_time" content="${modified}">`,
    `<link rel="alternate" type="application/rss+xml" title="${esc(SITE.siteName)}" href="/feed.xml">`,
    SITE.themeColor && `<meta name="theme-color" content="${SITE.themeColor}">`,
    ...(SITE.icons || []).map(i =>
      `<link rel="${i.rel}" href="${i.href}"${i.sizes ? ` sizes="${i.sizes}"` : ''}${i.type ? ` type="${i.type}"` : ''}>`),
    SITE.analytics?.vercel && `<script defer src="/_vercel/insights/script.js"></script>`,
    ldScript(ld)
  ];
  return tags.filter(Boolean).join('\n');
}

/* --------------------------------------------------------------- chrome */

const FONTS = 'https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,600;1,300;1,400&family=Cinzel:wght@400;600&family=Lato:wght@300;400;700&display=swap';

// pageType and verse become <html data-page-type data-verse>, which analytics.js sends with every event.
function page({ title, head, body, active, pageType = 'other', verse }) {
  const nav = [
    ['/learn', 'Learn'],
    ['/verses', 'The Verses'],
    ['/study-the-verses', 'Compare Commentaries'],
    ['/toolkit', 'Facilitator Guide'],
    ['/#book', 'The Book']
  ].map(([h, t]) => `<a href="${h}"${active === h ? ' aria-current="page"' : ''}>${t}</a>`).join('');
  return `<!DOCTYPE html>
<html lang="${SITE.language}" data-page-type="${pageType}"${verse ? ` data-verse="${esc(verse)}"` : ''}>
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
${head}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="${FONTS}" rel="stylesheet">
<link rel="stylesheet" href="/assets/site.css">
</head>
<body>
<header class="topbar">
  <a class="brand" href="/">37 Practices · Sangha Initiative</a>
  <nav class="links" aria-label="Site">${nav}</nav>
</header>
${body}
<footer class="foot">
  <div class="foot-orn">❧</div>
  <p class="foot-ded">"May the benefit of this project surpass all our expectations and make many, many people happy."</p>
  <nav class="foot-links" aria-label="Footer">
    <a href="/">Home</a><a href="/verses">All 37 verses</a><a href="/learn">Learn</a>
    <a href="/toolkit">Facilitator guide</a><a href="/handout">Printable handout</a><a href="/toolkit#register">Register a group</a><a href="/feed.xml">RSS</a>${SITE.analytics?.script ? `
    <a href="/privacy">Privacy</a><a href="#" data-consent-open>Cookie choices</a>` : ''}
  </nav>
  <p class="foot-sub">Dedicated with gratitude to Garchen Rinpoche</p>
</footer>
</body>
</html>
`;
}

function crumbs(trail) {
  return `<nav class="crumbs" aria-label="Breadcrumb">${trail.map((t, i) =>
    i === trail.length - 1 ? `<span aria-current="page">${esc(t.name)}</span>` : `<a href="${t.path}">${esc(t.name)}</a>`
  ).join('<span class="sep">›</span>')}</nav>`;
}

function cta(pageType) {
  return `<aside class="cta">
  <p class="cta-h">Study this with others</p>
  <p>Four to eight people and this text are enough to begin. The free facilitator guide has a ten-week plan, a script for each session, and an invitation you can send to your sangha.</p>
  <p class="cta-row"><a class="btn" href="/toolkit" data-cta="${pageType}_invite_band">Open the facilitator guide</a><a class="btn ghost" href="/toolkit#register" data-cta="${pageType}_register">Register your group</a></p>
</aside>
${signup()}`;
}

// The book-news box. The same markup goes into the hand-written pages between
// <!-- signup:begin --> and <!-- signup:end -->. assets/signup.js sends it without leaving
// the page; with scripts off, the form still posts and the mail service shows its own thanks.
function signup() {
  const nl = SITE.newsletter;
  if (!nl?.action) return '';
  return `<form class="signup" id="newsForm" action="${esc(nl.action)}" method="post">
  <p class="signup-h">${esc(nl.heading)}</p>
  <p>${esc(nl.body)}</p>
  <input type="hidden" name="subject" value="37 Practices: book news sign-up">
  <input type="hidden" name="list" value="Book news">
  <input type="text" name="_gotcha" tabindex="-1" autocomplete="off" style="display:none">
  <p class="signup-row"><label for="nl-email">Your email</label>
  <input id="nl-email" type="email" name="${esc(nl.emailField)}" required autocomplete="email">
  <button type="submit">Sign up</button></p>
  <p class="signup-msg" role="status" aria-live="polite" hidden></p>
  <p class="signup-note">${esc(nl.note)} <a href="/privacy">Privacy</a></p>
</form>
<script src="/assets/signup.js" defer></script>`;
}

/* ------------------------------------------------------------ renderers */

function renderVerse(v, i, articles) {
  const prev = VERSES[i - 1], next = VERSES[i + 1];
  const title = verseTitle(v);
  const docTitle = fit(`${title} | The 37 Practices of a Bodhisattva`, `${title} | 37 Practices`, title);
  const said = v.commentaries.filter(c => !c.pointer);
  const talks = v.commentaries.filter(c => c.pointer);
  const of37 = isNum(v) ? `Verse ${v.n} of the 37 Practices of a Bodhisattva` : `${verseName(v)} of the 37 Practices of a Bodhisattva`;
  const nTrans = ['one translation', 'two translations', 'three translations'][v.rootText.length - 1];
  const description = [`${v.line} ${of37}, in ${nTrans} with commentary.`, `${v.line} ${of37}, with commentary.`, `${v.line} ${of37}.`]
    .find(d => d.length <= 165) || clip(`${v.line} ${of37}.`);
  const trail = [{ name: 'Home', path: '/' }, { name: 'The 37 Practices', path: '/verses' }, { name: verseName(v), path: versePath(v) }];

  const root = v.rootText.map(r => {
    const t = DATA.translations[r.key];
    const lic = t.licenseUrl ? `<a href="${t.licenseUrl}" target="_blank" rel="noopener">${esc(t.license)}</a>` : '';
    return `<figure class="root">
  <blockquote>${r.stanzas.map(s => `<p>${esc(s).replace(/\*([^*]+)\*/g, '<em>$1</em>').replace(/\n/g, '<br>')}</p>`).join('')}</blockquote>
  <figcaption><a href="${t.url}" target="_blank" rel="noopener">${esc(t.label)}</a> · ${esc(t.sublabel)}${lic ? ' · ' + lic : ''}</figcaption>
</figure>`;
  }).join('\n');

  const synth = `<section class="synth">
  <h2>Across the commentaries</h2>
  <p>${v.note}</p>
  <p class="ask"><strong>A question for your group.</strong> ${esc(v.ask)}</p>
</section>`;

  const comm = v.commentaries.length ? `<section class="comm">
  <h2>What the teachers say</h2>
${said.map(c => {
    const m = DATA.commentators[c.key] || {};
    return `  <div class="teacher" id="${c.key.toLowerCase()}">
    <h3>${esc(m.name)} <span class="lin">${esc(m.lineage || '')}</span></h3>
    <p>${c.html}</p>
    <p class="src">Full commentary: <a href="${m.url}" target="_blank" rel="noopener">${esc(new URL(m.url).hostname.replace(/^www\./, ''))}</a>${m.urlNote ? ` <span class="note">(${esc(m.urlNote)})</span>` : ''}</p>
  </div>`;
  }).join('\n')}
${talks.length ? `  <h3>Recorded talks and subscriber pages</h3>
  <ul class="talks">${talks.map(c => {
    const m = DATA.commentators[c.key] || {};
    return `<li><a href="${m.url}" target="_blank" rel="noopener">${esc(m.name)}</a>: ${c.html}</li>`;
  }).join('')}</ul>` : ''}
${v.further ? `  <p class="further">Further reading: ${esc(v.further.name)}, ${esc(v.further.note)}</p>` : ''}
</section>` : '';

  const related = articles.filter(a => a.verses.includes(String(v.n)));
  const rel = related.length ? `<section class="related">
  <h2>Read more on this verse</h2>
  <ul>${related.map(a => `<li><a href="/learn/${a.slug}">${esc(a.title)}</a></li>`).join('')}</ul>
</section>` : '';

  const pager = `<nav class="pager" aria-label="Verse navigation">
  ${prev ? `<a rel="prev" href="${versePath(prev)}">← ${esc(verseLabel(prev))}</a>` : '<span></span>'}
  ${next ? `<a rel="next" href="${versePath(next)}">${esc(verseLabel(next))} →</a>` : '<span></span>'}
</nav>`;

  const ld = [
    {
      '@type': 'WebPage', '@id': url(versePath(v)) + '#page', url: url(versePath(v)), name: title,
      description, dateModified: VERSES_DATE, isPartOf: { '@id': ID.website }, about: { '@id': ID.text },
      breadcrumb: breadcrumbs(trail), inLanguage: SITE.language
    },
    LD.text(), LD.website()
  ];

  const lede = isNum(v)
    ? `Verse ${v.n} of <cite>${esc(SITE.text.title)}</cite>, the fourteenth-century Tibetan poem by ${esc(SITE.text.author)} (${esc(SITE.text.authorDates)}). It belongs to the section on ${esc(v.blockTitle.replace(/^The /, '').toLowerCase())}.`
    : `${verseName(v)} of <cite>${esc(SITE.text.title)}</cite> by ${esc(SITE.text.author)} (${esc(SITE.text.authorDates)}).`;

  const body = `<main class="wrap verse">
${crumbs(trail)}
<p class="kicker">${esc(v.blockTitle)}${isNum(v) ? ` · Verse ${v.n} of 37` : ''}</p>
<h1>${esc(title)}</h1>
<p class="lede">${esc(v.line)}</p>
<p class="context">${lede}</p>
<p class="byline">Updated <time datetime="${VERSES_DATE}">${fmtDate(VERSES_DATE)}</time></p>
${root}
${synth}
${comm}
${rel}
${v.care ? `<p class="care">${v.care}</p>` : ''}
<p class="browse"><a href="/study-the-verses#${isNum(v) ? 'v' + v.n : v.n}" data-cta="verse_open_browser">Compare all translations and commentaries side by side</a></p>
${pager}
${cta('verse')}
</main>`;

  return page({
    title: docTitle,
    head: seoHead({ title, description, pathName: versePath(v), ld }),
    body, active: '/verses', pageType: 'verse', verse: String(v.n)
  });
}

// The study groups' opening question, answered with verses. Which row a visitor opens is
// not sent to analytics: "Addiction or despair" says something about the person.
function finder() {
  const f = NOTES.finder;
  const articles = new Map(loadArticles().map(x => [x.slug, x]));
  const care = k => NOTES.care[k] ? `<p class="care">${inline(NOTES.care[k])}</p>` : '';
  const rows = f.rows.map(r => {
    const links = r.verses.map(n => byKey.get(String(n)) || fail(`content/verse-notes.json: finder row "${r.label}" lists unknown verse ${n}`)).filter(Boolean)
      .map(v => `<li><a href="${versePath(v)}">${esc(verseLabel(v))}</a><span class="vl">${esc(v.line)}</span></li>`);
    const a = r.article && articles.get(r.article);
    if (r.article && a?.status !== 'published') fail(`content/verse-notes.json: finder row "${r.label}" points at ${r.article}, which is not published`);
    if (a) links.unshift(`<li><a href="/learn/${a.slug}">${esc(a.title)}</a></li>`);
    return `<details name="finder"><summary>${esc(r.label)}</summary><ul>${links.join('')}</ul>${care(r.care)}</details>`;
  }).join('\n');
  return `<section class="finder" id="refuge">
<h2>${esc(f.heading)}</h2>
<p>${esc(f.intro)}</p>
${rows}
</section>`;
}

// Every verse with one question, on paper. The verses are Adam Pearcey's translation because
// its licence (CC BY-NC 4.0) allows copies to be handed out with credit.
function renderHandout() {
  const pathName = '/handout';
  const title = 'The 37 Practices of a Bodhisattva: Group Handout';
  const description = 'All 37 verses of The 37 Practices of a Bodhisattva with one discussion question for each, free to print and hand out to a study group.';
  const t = DATA.translations.pearcey;
  const trail = [{ name: 'Home', path: '/' }, { name: 'Group handout', path: pathName }];
  const blocks = DATA.blocks.map(b => `<section class="block">
<h2>${esc(b.title)}</h2>
${b.verses.map(k => byKey.get(String(k))).filter(Boolean).map(v => {
    const r = v.rootText.find(x => x.key === 'pearcey');
    if (!r) { fail(`handout: verse ${v.n} has no Pearcey translation`); return ''; }
    return `<div class="hv"><h3>${esc(isNum(v) ? `${v.n}. ${v.topic}` : verseName(v))}</h3>
${r.stanzas.map(s => `<p class="ht">${esc(s).replace(/\*([^*]+)\*/g, '<em>$1</em>').replace(/\n/g, '<br>')}</p>`).join('')}
<p class="hq">${esc(v.ask)}</p></div>`;
  }).join('\n')}
</section>`).join('\n');
  const ld = [
    { '@type': 'WebPage', '@id': url(pathName) + '#page', url: url(pathName), name: title, description,
      isPartOf: { '@id': ID.website }, about: { '@id': ID.text }, breadcrumb: breadcrumbs(trail),
      inLanguage: SITE.language, isAccessibleForFree: true },
    LD.text(), LD.website()
  ];
  const body = `<main class="wrap handout">
${crumbs(trail)}
<h1>The 37 Practices of a Bodhisattva</h1>
<p class="lede">Every verse, with one question for your group under each.</p>
<p class="cta-row"><a class="btn" href="${SITE.handoutPdf}" data-cta="handout_pdf">Download the PDF</a></p>
<p class="credit">By ${esc(SITE.text.author)} (${esc(SITE.text.authorDates)}). Translated by <a href="${t.url}">Adam Pearcey</a>, Lotsawa House, 2006, and shared under <a href="${t.licenseUrl}">CC BY-NC 4.0</a>: copy it freely with this credit, for non-commercial use only. The section headings, verse titles and questions were added by 37practices.space.</p>
${blocks}
<section class="block help">
<h2>If someone in the group needs help</h2>
<p class="care">${inline(NOTES.care.harm)}</p>
<p class="care">${inline(NOTES.care.despair)}</p>
</section>
${cta('handout')}
</main>`;
  return page({ title: fit(title), head: seoHead({ title, description, pathName, ld }), body, active: '/toolkit', pageType: 'handout' });
}

function renderVerseIndex() {
  const pathName = '/verses';
  const title = 'The 37 Practices of a Bodhisattva: All 37 Verses';
  const description = 'All thirty-seven verses of The 37 Practices of a Bodhisattva by Gyalse Tokme Zangpo, grouped by section, each with three translations and teachers\' commentary.';
  const trail = [{ name: 'Home', path: '/' }, { name: 'The 37 Practices', path: pathName }];
  const blocks = DATA.blocks.map(b => `<section class="block">
  <h2>${esc(b.title)}</h2>
  <ol class="vlist">${b.verses.map(k => byKey.get(String(k))).filter(Boolean).map(v =>
    `<li><a href="${versePath(v)}"><span class="vn">${isNum(v) ? v.n : '·'}</span><span><span class="vt">${esc(isNum(v) ? v.topic : verseName(v))}</span><span class="vl">${esc(v.line)}</span></span></a></li>`).join('')}</ol>
</section>`).join('\n');
  const ld = [
    {
      '@type': 'CollectionPage', '@id': url(pathName) + '#page', url: url(pathName), name: title, description,
      isPartOf: { '@id': ID.website }, about: { '@id': ID.text }, breadcrumb: breadcrumbs(trail),
      mainEntity: {
        '@type': 'ItemList', numberOfItems: VERSES.length,
        itemListElement: VERSES.map((v, i) => ({ '@type': 'ListItem', position: i + 1, name: verseTitle(v), url: url(versePath(v)) }))
      }
    },
    LD.text(), LD.website()
  ];
  const body = `<main class="wrap">
${crumbs(trail)}
<p class="kicker">Gyalse Tokme Zangpo · ${esc(SITE.text.authorDates)}</p>
<h1>The 37 Practices of a Bodhisattva</h1>
<p class="lede"><cite>${esc(SITE.text.title)}</cite> is a Tibetan poem of thirty-seven short verses, composed by ${esc(SITE.text.author)} in the fourteenth century at the ${esc(SITE.text.composed)}.</p>
${finder()}
<p>Each verse names one practice and ends with the refrain "this is the practice of a bodhisattva." The text moves from the value of a human life, through refuge and the three capacities, to exchanging self and others, working with adversity, the six perfections, and daily conduct.</p>
<p>Each verse has its own page, with three English translations, summaries of what Garchen Rinpoche, the Dalai Lama and other teachers say about it, and one question for a group. All thirty-seven are also on <a href="/handout" data-cta="verses_handout">a handout you can print</a>.</p>
${blocks}
${cta('verse_index')}
</main>`;
  return page({ title: fit(`${title} | Translations and Commentary`, title), head: seoHead({ title, description, pathName, ld }), body, active: '/verses', pageType: 'verse_index' });
}

function renderArticle(a) {
  const ctx = { toc: [], verses: new Set(a.verses), errors: [] };
  const html = markdown(a.body, ctx);
  ctx.errors.forEach(e => fail(`content/articles/${a.file}: ${e}`));
  const pathName = `/learn/${a.slug}`;
  const trail = [{ name: 'Home', path: '/' }, { name: 'Learn', path: '/learn' }, { name: a.title, path: pathName }];
  const author = a.author || SITE.defaultAuthor.name;
  const date = a.date || today();
  const updated = a.updated && a.updated !== date ? a.updated : null;

  const toc = ctx.toc.length >= 3
    ? `<nav class="toc" aria-label="Contents"><p class="toc-h">In this article</p><ol>${ctx.toc.map(t => `<li><a href="#${t.id}">${esc(t.text)}</a></li>`).join('')}</ol></nav>`
    : '';
  const faq = a.faq.length ? `<section class="faq" id="questions">
  <h2>Questions people ask</h2>
${a.faq.map(f => `  <h3>${esc(f.q)}</h3>\n  <p>${inline(f.a, ctx)}</p>`).join('\n')}
</section>` : '';
  const verses = [...ctx.verses].map(k => byKey.get(k)).filter(Boolean)
    .sort((x, y) => VERSES.indexOf(x) - VERSES.indexOf(y));
  const vlist = verses.length ? `<section class="related">
  <h2>Verses in this article</h2>
  <ul>${verses.map(v => `<li><a href="${versePath(v)}">${esc(verseTitle(v))}</a></li>`).join('')}</ul>
</section>` : '';
  const sources = a.sources.length ? `<section class="sources">
  <h2>Sources</h2>
  <ol>${a.sources.map(s => `<li>${inline(String(s), ctx)}</li>`).join('')}</ol>
</section>` : '';

  const ld = [
    {
      '@type': 'Article', '@id': url(pathName) + '#article', headline: a.title,
      image: url(a.image || SITE.ogImage),
      description: a.description, datePublished: date, dateModified: updated || date,
      author: { '@type': 'Person', name: author, ...(SITE.defaultAuthor.url && author === SITE.defaultAuthor.name ? { url: SITE.defaultAuthor.url } : {}) },
      publisher: { '@id': ID.org }, mainEntityOfPage: url(pathName), inLanguage: SITE.language,
      about: [{ '@id': ID.text }], keywords: a.keywords.join(', ') || undefined,
      isAccessibleForFree: true,
      speakable: { '@type': 'SpeakableSpecification', cssSelector: ['h1', '.answer'] },
      mentions: verses.map(v => ({ '@type': 'WebPage', name: verseTitle(v), url: url(versePath(v)) }))
    },
    breadcrumbs(trail),
    ...(a.faq.length ? [{
      '@type': 'FAQPage', mainEntity: a.faq.map(f => ({
        '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: stripTags(inline(f.a)) }
      }))
    }] : []),
    LD.organization(), LD.text()
  ];

  const ritual = a.layout === 'ritual';
  const body = `<main class="wrap article${ritual ? ' ritual' : ''}">
${crumbs(trail)}
${a.cluster ? `<p class="kicker">${esc(SITE.clusters[a.cluster] || a.cluster)}</p>` : ''}
<h1>${esc(a.title)}</h1>
<p class="byline">By ${esc(author)} · <time datetime="${date}">${fmtDate(date)}</time>${updated ? ` · Updated <time datetime="${updated}">${fmtDate(updated)}</time>` : ''}</p>
${ritual ? ORNAMENT + '\n' : ''}<div class="answer"><p class="answer-h">In brief</p><p>${inline(a.answer || '', ctx)}</p></div>
${a.jump ? `<p class="jump"><a href="#${esc(String(a.jump))}">${esc(String(a.jumpText || 'Go to the practice'))} <span aria-hidden="true">↓</span></a></p>\n` : ''}${toc}
<div class="prose">
${html}
</div>
${faq}
${vlist}
${sources}
${cta('article')}
</main>`;

  return page({
    title: a.seoTitle || fit(`${a.title} | 37 Practices of a Bodhisattva`, `${a.title} | 37 Practices`, a.title),
    head: seoHead({ title: a.title, description: a.description, pathName, type: 'article', ld, published: date, modified: updated || date }),
    body, active: '/learn', pageType: 'article'
  });
}

function renderLearnIndex(articles) {
  const pathName = '/learn';
  const title = 'Learn: The 37 Practices of a Bodhisattva in Daily Life';
  const description = 'Articles on The 37 Practices of a Bodhisattva, Garchen Rinpoche\'s teaching, bodhicitta and mind training, and running a sangha study group.';
  const trail = [{ name: 'Home', path: '/' }, { name: 'Learn', path: pathName }];
  const groups = new Map();
  for (const a of [...articles].sort((x, y) => String(y.date).localeCompare(String(x.date)))) {
    const k = a.cluster || 'other';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(a);
  }
  const list = articles.length ? [...groups].map(([k, as]) => `<section class="block">
  <h2>${esc(SITE.clusters[k] || 'More')}</h2>
  <ul class="alist">${as.map(a => `<li><a href="/learn/${a.slug}">${esc(a.title)}</a><p>${esc(a.description)}</p><p class="meta"><time datetime="${a.date}">${fmtDate(a.date)}</time></p></li>`).join('')}</ul>
</section>`).join('\n')
    : `<p>The first articles are in preparation. Until they arrive, <a href="/verses">the verse pages</a> are the place to start.</p>`;
  const ld = [
    {
      '@type': 'CollectionPage', '@id': url(pathName) + '#page', url: url(pathName), name: title, description,
      isPartOf: { '@id': ID.website }, breadcrumb: breadcrumbs(trail),
      mainEntity: { '@type': 'ItemList', itemListElement: articles.map((a, i) => ({ '@type': 'ListItem', position: i + 1, name: a.title, url: url(`/learn/${a.slug}`) })) }
    },
    LD.website()
  ];
  const body = `<main class="wrap">
${crumbs(trail)}
<h1>Learn</h1>
<p class="lede">Articles on reading and practising <cite>${esc(SITE.text.title)}</cite>: what the verses mean, how Garchen Rinpoche teaches them, and how to study them with a group.</p>
${list}
${cta('learn_index')}
</main>`;
  return page({ title: `${title}`, head: seoHead({ title, description, pathName, ld, noindex: !articles.length }), body, active: '/learn', pageType: 'learn_index' });
}

/* ------------------------------------------------- hand-written pages */

function injectHead(file, cfg) {
  const f = path.join(ROOT, file);
  if (!fs.existsSync(f)) { warn(`${file} not found; no SEO block written.`); return; }
  let html = fs.readFileSync(f, 'utf8').replace(/\r/g, '');   // LF, so a rebuild shows only real changes
  const title = cfg.title || (html.match(/<title>([^<]*)<\/title>/) || [])[1] || SITE.siteName;
  if (cfg.title) html = html.replace(/<title>[^<]*<\/title>/, `<title>${esc(cfg.title)}</title>`);
  html = html.replace(/\n?<!-- seo:begin -->[\s\S]*?<!-- seo:end -->/, '');
  html = html.replace(/\n?<meta name="description"[^>]*>/gi, '').replace(/\n?<link rel="canonical"[^>]*>/gi, '');
  // The block below carries the analytics tag; a copy left in the page would count every visit twice.
  html = html.replace(/\n?<script src="\/?assets\/analytics\.js"><\/script>/gi, '');
  html = html.replace(/<!-- signup:begin -->[\s\S]*?<!-- signup:end -->/, () => `<!-- signup:begin -->\n${signup()}\n<!-- signup:end -->`);
  const ld = (cfg.jsonld || []).map(k => LD[k]?.()).filter(Boolean);
  if (cfg.path !== '/') ld.push(breadcrumbs([{ name: 'Home', path: '/' }, { name: stripTags(title).split(/ [—|:] /)[0], path: cfg.path }]));
  const block = `\n<!-- seo:begin -->\n${seoHead({ title: stripTags(title), description: cfg.description, pathName: cfg.path, ld, noindex: cfg.noindex })}\n<!-- seo:end -->`;
  html = html.replace(/(<meta name="viewport"[^>]*>)/i, `$1${block}`);
  if (PREVIEW) write(file, html); else fs.writeFileSync(f, html, 'utf8');
}

/* ------------------------------------------------------------ crawl files */

function sitemap(entries) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map(e => `  <url><loc>${url(e.path)}</loc><lastmod>${e.lastmod}</lastmod></url>`).join('\n')}
</urlset>
`;
}

// Crawler policy per journalism-master/GROWTH/SEO-AEO-PLAYBOOK.md §1.2: search and
// user-fetch bots are always allowed by name; training bots follow site.json.
const SEARCH_BOTS = ['Googlebot', 'Bingbot', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot',
  'Perplexity-User', 'Claude-SearchBot', 'Claude-User', 'DuckAssistBot', 'Applebot'];
const TRAINING_BOTS = ['GPTBot', 'ClaudeBot', 'Google-Extended', 'Applebot-Extended', 'CCBot', 'meta-externalagent'];

function robots() {
  const blockTraining = SITE.crawlers?.trainingBots === 'block';
  const closed = ['/build/', '/content/', '/scripts/'].map(p => `Disallow: ${p}`).join('\n');
  return `# ${ORIGIN.replace(/^https?:\/\//, '')}
# Search engines and AI answer engines are welcome to read and cite the site.
${SEARCH_BOTS.map(b => `User-agent: ${b}`).join('\n')}
Allow: /
${closed}

# AI training crawlers: ${blockTraining ? 'blocked' : 'allowed'} (site.json crawlers.trainingBots)
${TRAINING_BOTS.map(b => `User-agent: ${b}`).join('\n')}
${blockTraining ? 'Disallow: /' : `Allow: /\n${closed}`}

User-agent: *
Allow: /
${closed}

Sitemap: ${url('/sitemap.xml')}
`;
}

function llms(articles) {
  const pages = SITE.pages;
  return `# ${SITE.siteName}

> ${pages['index.html'].description} The site gathers the root text in three English translations with summaries of commentary by seven teachers, a free ten-week facilitator guide for sangha study groups, and articles on practice.

Key facts:
- ${SITE.text.title} (also called ${SITE.text.alternateNames.slice(0, 2).join('; ')}) is a Tibetan poem by ${SITE.text.author} (${SITE.text.authorDates}), composed at the ${SITE.text.composed}.
- It has a homage, thirty-seven verses each ending "this is the practice of a bodhisattva," and closing verses.
- Garchen Rinpoche (Drikung Kagyu) teaches it as the heart of his instruction; this site leads with the Garchen Institute translation and his commentary.
- ${SITE.book.author}'s Ukrainian commentary, "${SITE.book.name}," written during the war in Ukraine, is being translated into English; study groups can meet her in a monthly Zoom Q&A.

## Start here
- [Home](${url('/')}): the study-group initiative, the ten-week plan, the monthly Q&A with Olga, and the book.
- [All 37 verses](${url('/verses')}): the verse list by section, one page per verse.
- [Compare commentaries](${url('/study-the-verses')}): every verse side by side, with the translations and commentaries together.
- [Group handout](${url('/handout')}): all 37 verses with one discussion question each, to print.
- [Facilitator guide](${url('/toolkit')}): ${pages['toolkit.html'].description}

## Verses
${VERSES.map(v => `- [${verseTitle(v)}](${url(versePath(v))}): ${v.line}`).join('\n')}
${articles.length ? `
## Articles
${articles.map(a => `- [${a.title}](${url('/learn/' + a.slug)}): ${a.description}`).join('\n')}
` : ''}
## Optional
- [RSS feed](${url('/feed.xml')})
- [Sitemap](${url('/sitemap.xml')})
`;
}

// Full-text feed (playbook §1.8): the article body goes in content:encoded.
function feed(articles) {
  const items = [...articles].sort((x, y) => String(y.date).localeCompare(String(x.date))).slice(0, 30);
  const rfc = d => new Date(d + 'T12:00:00Z').toUTCString();
  const full = a => {
    const ctx = { toc: [], verses: new Set(), errors: [] };
    const html = `<p><strong>In brief:</strong> ${inline(a.answer || '', ctx)}</p>\n${markdown(a.body, ctx)}`
      .replace(/href="\//g, `href="${ORIGIN}/`);
    return `<![CDATA[${html.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel>
  <title>${esc(SITE.siteName)}</title>
  <link>${url('/')}</link>
  <atom:link href="${url('/feed.xml')}" rel="self" type="application/rss+xml"/>
  <description>${esc(SITE.pages['index.html'].description)}</description>
  <language>${SITE.language}</language>
${items.map(a => `  <item>
    <title>${esc(a.title)}</title>
    <link>${url('/learn/' + a.slug)}</link>
    <guid isPermaLink="true">${url('/learn/' + a.slug)}</guid>
    <pubDate>${rfc(a.date)}</pubDate>
    <description>${esc(a.description)}</description>
    <content:encoded>${full(a)}</content:encoded>
  </item>`).join('\n')}
</channel>
</rss>
`;
}

/* ------------------------------------------------------------------ main */

console.log(`Site build${PREVIEW ? ' (preview: all non-brief articles, into .preview/)' : ''}`);
const all = loadArticles();
const shown = all.filter(a => a.status === 'published' || (PREVIEW && ['queued', 'review', 'draft'].includes(a.status)));
const live = all.filter(a => a.status === 'published');

// Render into memory first, so a failure leaves the tree untouched.
const outputs = [];
VERSES.forEach((v, i) => outputs.push([`verses/${verseSlug(v)}.html`, renderVerse(v, i, shown)]));
outputs.push(['verses/index.html', renderVerseIndex()]);
outputs.push(['handout.html', renderHandout()]);
for (const a of shown) outputs.push([`learn/${a.slug}.html`, renderArticle(a)]);
outputs.push(['learn/index.html', renderLearnIndex(shown)]);

if (problems.length) {
  console.error('\nSITE BUILD FAILED\n');
  problems.forEach(p => console.error('  x ' + p));
  process.exit(1);
}

if (!PREVIEW) {
  // Drop generated article pages whose article is no longer published.
  const learnDir = path.join(ROOT, 'learn');
  if (fs.existsSync(learnDir)) {
    const keep = new Set(live.map(a => `${a.slug}.html`).concat('index.html'));
    for (const f of fs.readdirSync(learnDir)) if (f.endsWith('.html') && !keep.has(f)) {
      fs.unlinkSync(path.join(learnDir, f));
      console.log(`  removed learn/${f} (no longer published)`);
    }
  }
}
for (const [rel, html] of outputs) write(rel, html);

for (const [file, cfg] of Object.entries(SITE.pages)) injectHead(file, cfg);

// lastmod from git history (playbook §3.6): the verse pages change when the compendium does.
const versesDate = VERSES_DATE;
const entries = [
  ...Object.entries(SITE.pages).filter(([, c]) => !c.noindex).map(([f, c]) => ({ path: c.path, lastmod: gitDate(f) })),
  { path: '/verses', lastmod: versesDate },
  ...VERSES.map(v => ({ path: versePath(v), lastmod: versesDate })),
  { path: '/handout', lastmod: versesDate },
  ...(live.length ? [{ path: '/learn', lastmod: live.reduce((m, a) => (String(a.updated || a.date) > m ? String(a.updated || a.date) : m), versesDate) }] : []),
  ...live.map(a => ({ path: `/learn/${a.slug}`, lastmod: String(a.updated || a.date) }))
];
write('sitemap.xml', sitemap(entries));
write('robots.txt', robots());
write('llms.txt', llms(live));
write('feed.xml', feed(live));

// The build that went live on 2026-10-28 carried no analytics tag on any page. Refuse to finish that way again.
if (!PREVIEW && SITE.analytics?.script) {
  const tag = `<script src="${SITE.analytics.script}"></script>`;
  const htmlIn = dir => fs.existsSync(path.join(ROOT, dir))
    ? fs.readdirSync(path.join(ROOT, dir)).filter(f => f.endsWith('.html')).map(f => path.posix.join(dir, f)) : [];
  const pagesOnDisk = [...htmlIn('.'), ...htmlIn('verses'), ...htmlIn('learn')];
  const tagCount = f => fs.readFileSync(path.join(ROOT, f), 'utf8').split(tag).length - 1;
  const untagged = pagesOnDisk.filter(f => tagCount(f) === 0);
  const doubled = pagesOnDisk.filter(f => tagCount(f) > 1);
  if (untagged.length || doubled.length) {
    console.error('\nSITE BUILD FAILED: analytics tag');
    untagged.forEach(f => console.error(`  x ${f} has no ${tag}`));
    doubled.forEach(f => console.error(`  x ${f} has the tag more than once`));
    process.exit(1);
  }
  console.log(`  analytics tag on all ${pagesOnDisk.length} pages`);
}

const count = s => all.filter(a => a.status === s).length;
console.log(`  ${VERSES.length} verse pages + verse index`);
console.log(`  articles: ${count('published')} published · ${count('queued')} queued · ${count('review')} in review · ${count('draft')} draft · ${count('brief')} brief`);
const next = all.filter(a => a.status === 'queued')[0];
console.log(`  next in the drip: ${next ? `${next.title} (content/articles/${next.file})` : 'nothing queued'}`);
console.log(`  sitemap: ${entries.length} URLs · robots.txt · llms.txt · feed.xml`);
console.log(`  SEO head written into ${Object.keys(SITE.pages).join(', ')}`);
if (warnings.length) {
  console.log('\n  warnings:');
  warnings.forEach(w => console.log('    ! ' + w));
}
console.log(PREVIEW ? '\n  preview written to .preview/  (node build/serve.mjs)' : '\n  done');
