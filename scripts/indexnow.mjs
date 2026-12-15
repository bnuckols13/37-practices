#!/usr/bin/env node
/**
 * Tell IndexNow search engines (Bing, Yandex, Seznam, Naver, Yep) which pages
 * changed, so they recrawl now instead of on their own schedule. ChatGPT search
 * and Copilot lean on Bing's index. Google does not take IndexNow; it reads the
 * sitemap. Ported from briannuckols-site/scripts/indexnow.mjs.
 *
 *   node build/build.mjs && node build/site.mjs
 *   git push                                   # Vercel deploys main; wait until live
 *   node scripts/indexnow.mjs                  # submit pages whose content changed
 *
 *   node scripts/indexnow.mjs --dry-run        list what would be sent, send nothing
 *   node scripts/indexnow.mjs --all            submit every URL in the sitemap
 *   node scripts/indexnow.mjs <url> [<url>...] submit these URLs only
 *   node scripts/indexnow.mjs verses/12.html   repo file paths work too; pages outside the
 *                                              sitemap (404, privacy, flyer) are skipped
 *   node scripts/indexnow.mjs --wait ...       first wait, up to ten minutes, until the live
 *                                              site serves these pages as they are in the repo
 *   node scripts/indexnow.mjs --no-state ...   leave scripts/indexnow-state.json alone
 *
 * .github/workflows/search-engines.yml runs this with --wait --no-state on every push to
 * main, for the pages that push changed.
 *
 * "Changed" means the page's <main> (or <body>, for the hand-written pages)
 * hashes differently than at the last successful submission, recorded per URL in
 * scripts/indexnow-state.json. Commit that file after a run.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = '37practices.space';
const KEY = '15425b4249c2ef282fa8b93c56831e97';
const KEY_LOCATION = `https://${HOST}/${KEY}.txt`;
const ENDPOINT = 'https://api.indexnow.org/indexnow';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STATE_FILE = join(ROOT, 'scripts', 'indexnow-state.json');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const all = args.includes('--all');
const wait = args.includes('--wait');
const noState = args.includes('--no-state');
const explicit = args.filter((a) => !a.startsWith('--'));
const WAIT_MS = Number(process.env.INDEXNOW_WAIT_MS) || 10 * 60 * 1000;
const POLL_MS = 20 * 1000;
const isUrl = (a) => /^https?:/i.test(a);

// "verses/12.html" -> https://37practices.space/verses/12, "index.html" -> the home page.
function urlFor(arg) {
  if (isUrl(arg)) return arg;
  const p = arg.replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\.html$/, '').replace(/(^|\/)index$/, '');
  return `https://${HOST}/${p}`;
}

function sitemapUrls() {
  const f = join(ROOT, 'sitemap.xml');
  if (!existsSync(f)) throw new Error('sitemap.xml not found. Run node build/site.mjs first.');
  return [...readFileSync(f, 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
}

function fileFor(url) {
  const p = new URL(url).pathname.replace(/\/+$/, '');
  const tries = p === '' ? ['index.html'] : [`${p.slice(1)}.html`, `${p.slice(1)}/index.html`];
  return tries.map((t) => join(ROOT, t)).find(existsSync) || null;
}

function contentHash(url) {
  const file = fileFor(url);
  if (!file) return null;
  const html = readFileSync(file, 'utf8');
  const part = html.match(/<main[\s>][\s\S]*<\/main>/) || html.match(/<body[\s>][\s\S]*<\/body>/);
  return createHash('sha256').update(part ? part[0] : html).digest('hex').slice(0, 16);
}

const loadState = () => (existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, 'utf8')) : {});
function saveState(state) {
  const sorted = Object.fromEntries(Object.entries(state).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(STATE_FILE, JSON.stringify(sorted, null, 2) + '\n');
}

async function status(url) {
  try { return (await fetch(url, { method: 'HEAD', redirect: 'manual' })).status; } catch { return 0; }
}

async function assertLive(newUrls) {
  const res = await fetch(KEY_LOCATION).catch(() => null);
  const body = res?.ok ? (await res.text()).trim() : '';
  if (body !== KEY) throw new Error(`Key file is not live at ${KEY_LOCATION} (deploy first).`);
  const missing = [];
  for (const url of newUrls.slice(0, 25)) if ((await status(url)) !== 200) missing.push(url);
  if (missing.length) throw new Error(`Not live yet (deploy first, or wait for it to finish):\n  ${missing.join('\n  ')}`);
}

// The live copy of each page (up to five) must match the repo before anything is submitted.
const sameText = (a, b) => a.replace(/\r/g, '') === b.replace(/\r/g, '');
async function waitForDeploy(urlList) {
  const sample = urlList.map((u) => [u, fileFor(u)]).filter(([, f]) => f).slice(0, 5);
  if (!sample.length) return;
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const stale = [];
    for (const [u, f] of sample) {
      const res = await fetch(u, { cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } }).catch(() => null);
      const body = res?.ok ? await res.text() : '';
      if (!sameText(body, readFileSync(f, 'utf8'))) stale.push(u);
    }
    if (!stale.length) { console.log('The deploy is live.'); return; }
    if (Date.now() >= deadline) {
      throw new Error(`The live site still differs from the repo after ${Math.round(WAIT_MS / 60000)} minute(s):\n  ${stale.join('\n  ')}`);
    }
    console.log(`Waiting for the deploy: ${stale.length} page(s) not live yet.`);
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

async function submit(urlList) {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host: HOST, key: KEY, keyLocation: KEY_LOCATION, urlList })
  });
  // 200 = accepted; 202 = accepted, key check still pending (normal on first use)
  if (res.status !== 200 && res.status !== 202) {
    const reasons = { 400: 'bad request', 403: 'key not valid', 422: 'URL/host/key mismatch', 429: 'too many requests' };
    throw new Error(`IndexNow returned ${res.status} (${reasons[res.status] ?? 'unexpected'}): ${await res.text()}`);
  }
  console.log(`Submitted ${urlList.length} URL(s): HTTP ${res.status}`);
}

async function main() {
  const state = loadState();
  const current = new Map(sitemapUrls().map((u) => [u, contentHash(u)]));
  let changed;
  let removed = [];
  if (explicit.length) {
    const foreign = explicit.filter(isUrl).filter((u) => new URL(u).host !== HOST);
    if (foreign.length) throw new Error(`Not on ${HOST}: ${foreign.join(', ')}`);
    // A URL is sent as given; a file path only if its page is in the sitemap.
    const skipped = explicit.filter((a) => !isUrl(a) && !current.has(urlFor(a)));
    if (skipped.length) console.log(`Skipped, not in the sitemap: ${skipped.join(', ')}`);
    changed = [...new Set(explicit.filter((a) => !skipped.includes(a)).map(urlFor))];
  } else {
    changed = [...current].filter(([u, h]) => all || state[u] !== h).map(([u]) => u);
    removed = Object.keys(state).filter((u) => !current.has(u));
  }
  const urls = [...changed, ...removed];
  if (!urls.length) { console.log(explicit.length ? 'Nothing to submit.' : 'Nothing changed since the last submission.'); return; }

  const fresh = changed.filter((u) => !(u in state));
  console.log(`${changed.length} changed (${fresh.length} new), ${removed.length} removed:`);
  for (const u of changed) console.log(`  ${u in state ? '~' : '+'} ${u}`);
  for (const u of removed) console.log(`  - ${u}`);
  if (wait) await waitForDeploy(changed);
  if (dryRun) { console.log('\n--dry-run: nothing sent.'); return; }

  await assertLive(fresh);
  await submit(urls);
  if (noState) return;
  for (const u of changed) if (current.has(u)) state[u] = current.get(u);
  for (const u of removed) delete state[u];
  saveState(state);
  console.log('State saved to scripts/indexnow-state.json. Commit it with the next change.');
}

main().catch((err) => { console.error(err.message); process.exit(1); });
