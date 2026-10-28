#!/usr/bin/env node
/**
 * Local preview with Vercel's cleanUrls behaviour: /verses/11 -> verses/11.html,
 * /learn -> learn/index.html. Files in .preview/ (from `site.mjs --preview`)
 * shadow the repo root, so queued and review articles show without touching
 * the tracked files.
 *
 *   node build/serve.mjs            http://localhost:5337
 *   PORT=8080 node build/serve.mjs
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LAYERS = [path.join(ROOT, '.preview'), ROOT];
const PORT = Number(process.env.PORT || 5337);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.pdf': 'application/pdf'
};

function resolve(pathname) {
  const clean = decodeURIComponent(pathname).replace(/\/+$/, '') || '/';
  const tries = clean === '/' ? ['index.html'] : [clean.slice(1), clean.slice(1) + '.html', clean.slice(1) + '/index.html'];
  for (const layer of LAYERS) {
    for (const t of tries) {
      const f = path.join(layer, t);
      if (!f.startsWith(layer)) continue;
      if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
    }
  }
  return null;
}

http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (/\.html$/.test(pathname) && pathname !== '/index.html') {
    res.writeHead(308, { Location: pathname.replace(/\.html$/, '') }); return res.end();
  }
  const f = resolve(pathname);
  if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('404 ' + pathname); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, () => console.log(`Preview on http://localhost:${PORT}`));
