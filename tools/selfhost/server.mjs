#!/usr/bin/env node
// OpenTrafic — serveur autonome (sans Cloudflare) pour réutiliser site/worker.js tel quel.
// Prérequis : Node.js 22.5 ou plus (module node:sqlite intégré). Aucune dépendance.
//
//   node tools/selfhost/server.mjs
// Variables d'environnement :
//   PORT      port d'écoute (défaut 8787)
//   HOST      adresse d'écoute (défaut 0.0.0.0)
//   DB_PATH   fichier SQLite (défaut ./opentrafic.sqlite)
//   SITE_DIR  dossier des fichiers statiques (défaut site/public à la racine du projet)
//
// Placez ce serveur derrière un reverse proxy HTTPS (Caddy, Nginx) : le GPS et le
// service worker de la PWA exigent HTTPS.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const PORT = parseInt(process.env.PORT || '8787', 10);
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = path.resolve(process.env.DB_PATH || path.join(process.cwd(), 'opentrafic.sqlite'));
const SITE_DIR = path.resolve(process.env.SITE_DIR || path.join(ROOT, 'site', 'public'));
const WORKER_PATH = path.resolve(process.env.WORKER_PATH || path.join(ROOT, 'site', 'worker.js'));

// ---------- base : petite couche compatible avec l'API D1 utilisée par worker.js ----------
class Statement {
  constructor(raw, sql, args) { this.raw = raw; this.sql = sql; this.args = args || []; }
  bind(...args) { return new Statement(this.raw, this.sql, args.map(function (a) { return a === undefined ? null : a; })); }
  async first() { return this.raw.prepare(this.sql).get(...this.args); }
  async all() { return { results: this.raw.prepare(this.sql).all(...this.args), success: true }; }
  async run() {
    const r = this.raw.prepare(this.sql).run(...this.args);
    return { success: true, meta: { changes: Number(r.changes || 0) } };
  }
}

class D1Like {
  constructor(file) {
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  }
  prepare(sql) { return new Statement(this.raw, sql); }
  async batch(stmts) {
    const out = [];
    this.raw.exec('BEGIN');
    try {
      for (const s of stmts) {
        const head = s.sql.trim().slice(0, 12).toUpperCase();
        const st = this.raw.prepare(s.sql);
        if (head.startsWith('SELECT') || head.startsWith('PRAGMA') || head.startsWith('WITH')) {
          out.push({ results: st.all(...s.args), success: true });
        } else {
          const r = st.run(...s.args);
          out.push({ success: true, meta: { changes: Number(r.changes || 0) } });
        }
      }
      this.raw.exec('COMMIT');
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    }
    return out;
  }
}

// ---------- fichiers statiques : équivalent de env.ASSETS.fetch ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.apk': 'application/vnd.android.package-archive'
};

const assets = {
  async fetch(request) {
    const u = new URL(request.url);
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/admin') rel = '/admin.html';           // même raccourci que le site actuel
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(SITE_DIR, rel));
    if (!file.startsWith(SITE_DIR + path.sep) && file !== SITE_DIR) {
      return new Response('Forbidden', { status: 403 });
    }
    try {
      const st = await fs.stat(file);
      if (!st.isFile()) throw new Error('not a file');
      const data = await fs.readFile(file);
      return new Response(data, {
        headers: {
          'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
          'content-length': String(st.size)
        }
      });
    } catch (e) {
      return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
  }
};

// ---------- démarrage ----------
const worker = (await import(pathToFileURL(WORKER_PATH).href)).default;
const env = { DB: new D1Like(DB_PATH), ASSETS: assets };

const server = http.createServer(async function (req, res) {
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && chunks.length > 0;
    const request = new Request('http://' + (req.headers.host || 'localhost') + (req.url || '/'), {
      method: req.method,
      headers: req.headers,
      body: hasBody ? Buffer.concat(chunks) : undefined
    });
    const response = await worker.fetch(request, env);
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    console.error('[opentrafic] erreur :', e && e.message ? e.message : e);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'erreur serveur' }));
  }
});

server.listen(PORT, HOST, function () {
  console.log('[opentrafic] http://' + HOST + ':' + PORT + '  site=' + SITE_DIR + '  base=' + DB_PATH);
});
