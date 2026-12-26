const ALLOWED_TYPES = new Set(['police', 'accident', 'danger', 'bouchon', 'travaux']);
const TTL_MS = 2 * 60 * 60 * 1000;        // un signalement est "actif" 2 h
const RATE_WINDOW_MS = 10 * 60 * 1000;    // fenêtre anti-abus des signalements
const RATE_MAX = 5;                        // 5 signalements max par IP et par 10 min
const PING_RATE_WINDOW_MS = 10 * 60 * 1000;
const PING_RATE_MAX = 120;                 // 120 pings max par IP et par 10 min
// trace de position allégée : moins de lignes écrites par ping
const POINT_MIN_MS = 60 * 1000;            // en déplacement : un point par minute au plus
const POINT_MOVE_M = 40;                   // écart minimal avec le dernier point pour parler de déplacement
const POINT_IDLE_MS = 5 * 60 * 1000;       // à l'arrêt : un point toutes les 5 minutes
const DEVICE_REFRESH_MS = 5 * 60 * 1000;   // ligne devices réécrite au plus toutes les 5 minutes
// compteur des lignes D1 écrites par jour (offre gratuite Sites, remise à zéro à minuit UTC)
const D1_WRITES_DAY_LIMIT = 20000;
const D1_WRITES_MONTH_LIMIT = 200000;
const D1_FLUSH_MS = 5 * 60 * 1000;         // total enregistré en base au plus toutes les 5 minutes
const D1_FLUSH_ROWS = 100;                 // ou dès 100 lignes écrites
const MAX_BODY = 2048;
const MSG_TTL_MS = 24 * 60 * 60 * 1000;   // un message reste visible 24 h
const MSG_MAX_LEN = 160;
const MSG_LIST_MAX = 100;
const MSG_REPORT_HIDE = 3;                 // 3 signalements distincts masquent le message
const MSG_RATE_MAX = 5;                    // 5 messages max par IP et par 10 min
const RELAY_MAX_BODY = 16384;
const RELAY_KEEP_MS = 6 * 60 * 60 * 1000;  // paquets de relais gardés 6 h
const RELAY_TTL_HOPS = 6;                  // durée de vie d'un paquet : 6 relais max
const RELAY_RATE_MAX = 200;                // paquets acceptés max par IP et par 10 min
const TRAFFIC_CELL_DEG = 0.002;            // cellules de trafic d'environ 220 m
const TRAFFIC_KEEP_MS = 45 * 24 * 60 * 60 * 1000; // moyennes de vitesse gardées 45 jours
const TRAFFIC_MIN_SAMPLES = 3;
const DIR_TTL_MS = 6 * 60 * 1000;          // QTV-DIR est publié toutes les 6 min
const DIR_KEEP_MS = 60 * 60 * 1000;             // au moins 3 mesures pour publier une cellule
const LIVE_MS = 90 * 1000;                 // session "en direct" si activité < 90 s
const POINT_TTL_MS = 24 * 60 * 60 * 1000;  // trace de position conservée 24 h
const D1_FREE_BYTES = 500 * 1024 * 1024;   // offre gratuite Cloudflare D1 : 500 Mo par compte
// radars fixes : jeu de données officiel du ministère de l'Intérieur sur data.gouv.fr
const RADARS_DATASET = 'liste-des-radars-fixes-en-france';
const RADARS_API = 'https://www.data.gouv.fr/api/1/datasets/' + RADARS_DATASET + '/';
const RADARS_PAGE = 'https://www.data.gouv.fr/datasets/' + RADARS_DATASET;
const RADAR_CODES = ['ETF', 'ETD', 'ETT', 'ETU', 'ETVM', 'ETFR', 'ETPN'];
const RADAR_TYPES = {
  ETF: 'Radar fixe classique',
  ETD: 'Radar fixe discriminant',
  ETT: 'Radar tourelle',
  ETU: 'Radar urbain',
  ETVM: 'Radar de vitesse moyenne (tronçon)',
  ETFR: 'Radar de feu rouge',
  ETPN: 'Radar de passage à niveau'
};
const RADAR_CHUNK_CHARS = 60000;           // taille max d'un morceau stocké (limite de taille des requêtes D1)
const RADARS_AUTO_MS = 24 * 60 * 60 * 1000; // liste des radars retéléchargée au plus une fois par jour
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ADMIN_HASH_PREFIX = 'opentrafic-admin|';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, x-opentrafic, x-admin-key'
};

let schemaPromise = null;

function ensureSchema(env) {
  if (!schemaPromise) {
    schemaPromise = env.DB.batch([
      env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS reports (' +
        'id TEXT PRIMARY KEY, type TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, ' +
        'created_at INTEGER NOT NULL, ip_hash TEXT, device_id TEXT, session_id TEXT, pos_src TEXT)'
      ),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_reports_created ON reports (created_at)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_reports_ip ON reports (ip_hash, created_at)'),
      env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS devices (' +
        'id TEXT PRIMARY KEY, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, ' +
        'app_version TEXT, platform TEXT, ip_hash TEXT)'
      ),
      env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS sessions (' +
        'id TEXT PRIMARY KEY, device_id TEXT, started_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, ' +
        'app_version TEXT, platform TEXT, last_lat REAL, last_lng REAL, last_accuracy REAL, last_heading REAL, ' +
        'last_pos_src TEXT, report_count INTEGER NOT NULL DEFAULT 0, ip_hash TEXT)'
      ),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_sessions_last ON sessions (last_seen)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_sessions_device ON sessions (device_id)'),
      env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS session_points (' +
        'id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, ts INTEGER NOT NULL, ' +
        'lat REAL, lng REAL, accuracy REAL, heading REAL, pos_src TEXT)'
      ),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_points_session ON session_points (session_id, ts)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)'),
      env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS messages (' +
        'id TEXT PRIMARY KEY, text TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, ' +
        'created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, device_id TEXT, ip_hash TEXT, ' +
        'hidden INTEGER NOT NULL DEFAULT 0)'
      ),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_messages_created ON messages (created_at)'),
      env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS message_reports (' +
        'message_id TEXT NOT NULL, ip_hash TEXT NOT NULL, reason TEXT, created_at INTEGER NOT NULL, ' +
        'PRIMARY KEY (message_id, ip_hash))'
      ),
      env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS relay_packets (' +
        'id TEXT PRIMARY KEY, kind TEXT NOT NULL, body TEXT NOT NULL, origin TEXT, hops INTEGER NOT NULL DEFAULT 0, ' +
        'ip_hash TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)'
      ),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_relay_created ON relay_packets (created_at)'),
      env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS traffic_cells (' +
        'cell TEXT NOT NULL, hour INTEGER NOT NULL, n INTEGER NOT NULL, sum_speed REAL NOT NULL, ' +
        'last_ts INTEGER NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, ' +
        'sum_pace REAL NOT NULL DEFAULT 0, n_pace INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (cell, hour))'
      ),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_traffic_pos ON traffic_cells (lat, lng)'),
      env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS dir_sites (' +
        'id TEXT PRIMARY KEY, lat REAL NOT NULL, lng REAL NOT NULL, axe TEXT, speed REAL, flow REAL, ts INTEGER NOT NULL)'
      ),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_dir_pos ON dir_sites (lat, lng)')
    ]).then(function () {
      // migration douce pour les bases créées avant l'ajout des colonnes
      return Promise.all([
        env.DB.prepare('ALTER TABLE reports ADD COLUMN device_id TEXT').run().catch(function () {}),
        env.DB.prepare('ALTER TABLE reports ADD COLUMN session_id TEXT').run().catch(function () {}),
        env.DB.prepare('ALTER TABLE sessions ADD COLUMN last_heading REAL').run().catch(function () {}),
        env.DB.prepare('ALTER TABLE session_points ADD COLUMN heading REAL').run().catch(function () {}),
        env.DB.prepare('ALTER TABLE traffic_cells ADD COLUMN sum_pace REAL NOT NULL DEFAULT 0').run().catch(function () {}),
        env.DB.prepare('ALTER TABLE traffic_cells ADD COLUMN n_pace INTEGER NOT NULL DEFAULT 0').run().catch(function () {}),
        env.DB.prepare('ALTER TABLE sessions ADD COLUMN last_pos_src TEXT').run().catch(function () {}),
        env.DB.prepare('ALTER TABLE session_points ADD COLUMN pos_src TEXT').run().catch(function () {}),
        env.DB.prepare('ALTER TABLE reports ADD COLUMN pos_src TEXT').run().catch(function () {})
      ]);
    }).catch(function (e) { schemaPromise = null; throw e; });
  }
  return schemaPromise;
}

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }, CORS)
  });
}

async function hashIp(request) {
  const ip = request.headers.get('cf-connecting-ip') || 'anonyme';
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('opentrafic|' + ip));
  return Array.from(new Uint8Array(buf)).slice(0, 12)
    .map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function cleanId(v) {
  return (typeof v === 'string' && ID_RE.test(v)) ? v : null;
}

function cleanText(v) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[^\w.\- +]/g, '').trim().slice(0, 40);
  return s.length ? s : null;
}

// provenance de la position envoyée par l'appli : GPS réel, dernière position connue, manuelle ou estimation tunnel
function cleanPosSrc(v) {
  return (v === 'gps' || v === 'last' || v === 'manual' || v === 'tunnel') ? v : null;
}

function parseInfo(b) {
  const lat = Number(b.lat), lng = Number(b.lng);
  const hasPos = b.lat !== undefined && b.lng !== undefined &&
    Number.isFinite(lat) && Number.isFinite(lng) &&
    lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
  let accuracy = Number(b.accuracy);
  if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100000) accuracy = null;
  let heading = Number(b.heading);
  if (!hasPos || b.heading === undefined || b.heading === null || !Number.isFinite(heading) || heading < 0 || heading > 360) heading = null;
  return {
    lat: hasPos ? lat : null,
    lng: hasPos ? lng : null,
    accuracy: hasPos ? accuracy : null,
    heading: hasPos ? heading : null,
    posSrc: hasPos ? cleanPosSrc(b.posSrc) : null,
    version: cleanText(b.version),
    platform: cleanText(b.platform)
  };
}

// faut-il enregistrer un point de trace pour ce ping ?
// - premier point de la session : oui
// - en déplacement (≥ POINT_MOVE_M depuis le dernier point) : un point par minute au plus
// - à l'arrêt : un point toutes les 5 minutes
async function shouldStorePoint(env, sessionId, lat, lng, now) {
  const last = await env.DB.prepare(
    'SELECT ts, lat, lng FROM session_points WHERE session_id = ? ORDER BY ts DESC LIMIT 1'
  ).bind(sessionId).first();
  if (!last) return true;
  const dt = now - last.ts;
  if (dt >= POINT_IDLE_MS) return true;
  if (dt < POINT_MIN_MS) return false;
  const moved = (typeof last.lat === 'number' && typeof last.lng === 'number')
    ? haversineM(last.lat, last.lng, lat, lng) : Infinity;
  return moved >= POINT_MOVE_M;
}

async function touchSession(env, deviceId, sessionId, info, now, ipHash) {
  const hasPos = typeof info.lat === 'number' && typeof info.lng === 'number';
  await env.DB.batch([
    // ligne devices : écrite seulement si nouvel appareil, version/plateforme changée, ou toutes les 5 min
    env.DB.prepare(
      'INSERT INTO devices (id, first_seen, last_seen, app_version, platform, ip_hash) ' +
      'VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET ' +
      'last_seen = excluded.last_seen, app_version = excluded.app_version, ' +
      'platform = excluded.platform, ip_hash = excluded.ip_hash ' +
      'WHERE excluded.last_seen - devices.last_seen >= ? ' +
      'OR devices.app_version IS NOT excluded.app_version OR devices.platform IS NOT excluded.platform ' +
      'OR devices.ip_hash IS NOT excluded.ip_hash'
    ).bind(deviceId, now, now, info.version, info.platform, ipHash, DEVICE_REFRESH_MS),
    env.DB.prepare(
      'INSERT INTO sessions (id, device_id, started_at, last_seen, app_version, platform, ' +
      'last_lat, last_lng, last_accuracy, last_heading, last_pos_src, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen, ' +
      'app_version = excluded.app_version, platform = excluded.platform, ' +
      'last_lat = COALESCE(excluded.last_lat, sessions.last_lat), ' +
      'last_lng = COALESCE(excluded.last_lng, sessions.last_lng), ' +
      'last_accuracy = COALESCE(excluded.last_accuracy, sessions.last_accuracy), ' +
      'last_pos_src = COALESCE(excluded.last_pos_src, sessions.last_pos_src), ' +
      'last_heading = excluded.last_heading'
    ).bind(
      sessionId, deviceId, now, now, info.version == null ? null : info.version, info.platform == null ? null : info.platform,
      hasPos ? info.lat : null, hasPos ? info.lng : null,
      hasPos ? (info.accuracy == null ? null : info.accuracy) : null, hasPos ? (info.heading == null ? null : info.heading) : null,
      hasPos ? (info.posSrc == null ? null : info.posSrc) : null, ipHash
    )
  ]);
  if (hasPos && await shouldStorePoint(env, sessionId, info.lat, info.lng, now)) {
    await env.DB.prepare(
      'INSERT INTO session_points (session_id, ts, lat, lng, accuracy, heading, pos_src) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(sessionId, now, info.lat, info.lng, info.accuracy == null ? null : info.accuracy, info.heading == null ? null : info.heading,
      info.posSrc == null ? null : info.posSrc).run();
  }
}

// ---------- API publique (application) ----------

async function handlePing(request, env, now) {
  if (request.headers.get('x-opentrafic') !== '1') {
    return json({ error: 'en-tête x-opentrafic requis' }, 400);
  }
  const raw = await request.text();
  if (raw.length > MAX_BODY) return json({ error: 'corps trop volumineux' }, 413);
  let b;
  try { b = JSON.parse(raw); } catch (e) { return json({ error: 'JSON invalide' }, 400); }
  const deviceId = cleanId(b.deviceId);
  const sessionId = cleanId(b.sessionId);
  if (!deviceId || !sessionId) return json({ error: 'identifiants invalides' }, 400);

  const ipHash = await hashIp(request);
  const recent = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM session_points WHERE session_id = ? AND ts > ?'
  ).bind(sessionId, now - PING_RATE_WINDOW_MS).first();
  if (recent && recent.n >= PING_RATE_MAX) {
    return json({ error: 'trop de pings' }, 429);
  }

  await touchSession(env, deviceId, sessionId, parseInfo(b), now, ipHash);
  // échantillon anonyme de vitesse (trafic estimé par les téléphones) : position + vitesse + heure locale
  if (b.lat !== undefined && b.lng !== undefined) {
    await recordTraffic(env, now, Number(b.lat), Number(b.lng), Number(b.speed), Number(b.hour), Number(b.pace)).catch(function () {});
  }
  if (Math.random() < 0.05) {
    await env.DB.prepare('DELETE FROM session_points WHERE ts < ?').bind(now - POINT_TTL_MS).run();
    if (Math.random() < 0.2) await env.DB.prepare('DELETE FROM traffic_cells WHERE last_ts < ?').bind(now - TRAFFIC_KEEP_MS).run();
  }
  return json({ ok: true, now: now });
}

async function handleReports(request, env, now, url) {
  if (request.method === 'GET') {
    const res = await env.DB.prepare(
      'SELECT id, type, lat, lng, created_at FROM reports WHERE created_at > ? ORDER BY created_at DESC LIMIT 500'
    ).bind(now - TTL_MS).all();
    const reports = (res.results || []).map(function (r) {
      return { id: r.id, type: r.type, lat: r.lat, lng: r.lng, ts: r.created_at };
    });
    return json({ reports: reports, ttlMs: TTL_MS, count: reports.length });
  }

  if (request.method === 'POST') {
    if (request.headers.get('x-opentrafic') !== '1') {
      return json({ error: 'en-tête x-opentrafic requis' }, 400);
    }
    const raw = await request.text();
    if (raw.length > MAX_BODY) return json({ error: 'corps trop volumineux' }, 413);
    let body;
    try { body = JSON.parse(raw); } catch (e) { return json({ error: 'JSON invalide' }, 400); }
    if (!body || typeof body !== 'object') return json({ error: 'JSON invalide' }, 400);

    const type = body.type;
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    if (!ALLOWED_TYPES.has(type)) return json({ error: 'type inconnu' }, 400);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return json({ error: 'coordonnées invalides' }, 400);
    }

    const ipHash = await hashIp(request);
    const recent = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM reports WHERE ip_hash = ? AND created_at > ?'
    ).bind(ipHash, now - RATE_WINDOW_MS).first();
    if (recent && recent.n >= RATE_MAX) {
      return json({ error: 'trop de signalements, réessayez plus tard' }, 429);
    }

    const deviceId = cleanId(body.deviceId);
    const sessionId = cleanId(body.sessionId);
    const posSrc = cleanPosSrc(body.posSrc);
    if (deviceId && sessionId) {
      await touchSession(env, deviceId, sessionId, {
        lat: lat, lng: lng, accuracy: null, heading: null, posSrc: posSrc,
        version: cleanText(body.version), platform: cleanText(body.platform)
      }, now, ipHash);
    }

    // identifiant fourni par l'appli (relais) : on garde le même pour dédupliquer
    const givenId = cleanId(body.id);
    const id = givenId || crypto.randomUUID();
    const ins = await env.DB.prepare(
      'INSERT OR IGNORE INTO reports (id, type, lat, lng, created_at, ip_hash, device_id, session_id, pos_src) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(id, type, lat, lng, now, ipHash, deviceId, sessionId, posSrc).run();
    const added = ins && ins.meta && ins.meta.changes ? ins.meta.changes : 0;

    if (added && deviceId && sessionId) {
      await env.DB.prepare('UPDATE sessions SET report_count = report_count + 1 WHERE id = ?')
        .bind(sessionId).run();
    }

    return json({ report: { id: id, type: type, lat: lat, lng: lng, ts: now } }, added ? 201 : 200);
  }

  return json({ error: 'méthode non autorisée' }, 405);
}

// ---------- trafic estimé : moyennes de vitesse par cellule et par heure ----------

async function recordTraffic(env, now, lat, lng, speed, hour, pace) {
  if (!validPos(lat, lng)) return;
  const mps = Number(speed);
  if (!Number.isFinite(mps) || mps < 2 || mps > 45) return;
  let h = parseInt(hour, 10);
  if (!Number.isFinite(h) || h < 0 || h > 23) h = new Date(now + 3600000).getUTCHours();
  const i = Math.round(lat / TRAFFIC_CELL_DEG), j = Math.round(lng / TRAFFIC_CELL_DEG);
  const cell = i + ':' + j;
  const cLat = (i + 0.5) * TRAFFIC_CELL_DEG, cLng = (j + 0.5) * TRAFFIC_CELL_DEG;
  await env.DB.prepare(
    'INSERT INTO traffic_cells (cell, hour, n, sum_speed, last_ts, lat, lng) VALUES (?, ?, 1, ?, ?, ?, ?) ' +
    'ON CONFLICT(cell, hour) DO UPDATE SET ' +
    'sum_speed = CASE WHEN n >= 500 THEN sum_speed * 0.5 + excluded.sum_speed ELSE sum_speed + excluded.sum_speed END, ' +
    'n = CASE WHEN n >= 500 THEN 251 ELSE n + 1 END, last_ts = excluded.last_ts'
  ).bind(cell, h, mps, now, cLat, cLng).run();
  // écart temps réel mesuré pendant la navigation (0,4 à 2,4) : partagé avec les autres téléphones
  const p = Number(pace);
  if (Number.isFinite(p) && p >= 0.4 && p <= 2.4) {
    await env.DB.prepare('UPDATE traffic_cells SET sum_pace = sum_pace + ?, n_pace = n_pace + 1 WHERE cell = ? AND hour = ?')
      .bind(p, cell, h).run();
  }
}

// ---------- capteurs routiers de l'État (Bison Futé / DIR, données ouvertes sans clé) ----------
// qtvDir.xml : vitesse moyenne et débit mesurés toutes les 6 min sur le réseau national non concédé.
// refDir.csv : position des sites en Lambert-93 (x_deb = nord, y_deb = est).
const DIR_URL = 'http://tipi.bison-fute.gouv.fr/bison-fute-ouvert/publicationsDIR/QTV-DIR/';

function lambert93ToWgs(xEst, yNord) {
  const n = 0.7256077650532670, C = 11754255.426096, Xs = 700000, Ys = 12655612.0499, e = 0.08181919106;
  const dX = xEst - Xs, dY = Ys - yNord;
  const R = Math.hypot(dX, dY);
  const lng = (3 * Math.PI / 180) + Math.atan(dX / dY) / n;
  const L = Math.log(C / R) / n;
  let phi = 2 * Math.atan(Math.exp(L)) - Math.PI / 2;
  for (let k = 0; k < 12; k++) {
    const s = e * Math.sin(phi);
    const phi2 = 2 * Math.atan(Math.exp(L) * Math.pow((1 + s) / (1 - s), e / 2)) - Math.PI / 2;
    if (Math.abs(phi2 - phi) < 1e-11) { phi = phi2; break; }
    phi = phi2;
  }
  return { lat: phi * 180 / Math.PI, lng: lng * 180 / Math.PI };
}

function parseDirSites(xml, csv) {
  const pos = {};
  csv.split(/\r?\n/).forEach(function (line) {
    const f = line.split(';');
    if (f.length < 17 || f[0] === 'code_pme') return;
    const xe = Number(f[16]), yn = Number(f[15]);
    if (!Number.isFinite(xe) || !Number.isFinite(yn) || xe < 0 || yn < 6000000) return;
    pos[f[0]] = { p: lambert93ToWgs(xe, yn), axe: f[4] || '' };
  });
  const out = [];
  const blocks = xml.split('<siteMeasurements>');
  for (let k = 1; k < blocks.length; k++) {
    const b = blocks[k].split('</siteMeasurements>')[0];
    const idm = /<measurementSiteReference[^>]*id="([^"]+)"/.exec(b);
    if (!idm || !pos[idm[1]]) continue;
    const sp = /<speed>([0-9.]+)<\/speed>/.exec(b);
    const fl = /<vehicleFlowRate>([0-9.]+)<\/vehicleFlowRate>/.exec(b);
    if (!sp) continue;
    const speed = Number(sp[1]), flow = fl ? Number(fl[1]) : 0;
    if (!Number.isFinite(speed) || speed < 4 || speed > 180 || flow < 10) continue;
    out.push({ id: idm[1], lat: pos[idm[1]].p.lat, lng: pos[idm[1]].p.lng, axe: pos[idm[1]].axe, speed: speed, flow: flow });
  }
  return out;
}

async function refreshDirSites(env, now) {
  const opt = { signal: AbortSignal.timeout(9000) };
  const res = await Promise.all([fetch(DIR_URL + 'qtvDir.xml', opt), fetch(DIR_URL + 'refDir.csv', opt)]);
  if (!res[0].ok || !res[1].ok) throw new Error('DIR HTTP ' + res[0].status);
  const sites = parseDirSites(await res[0].text(), await res[1].text());
  if (!sites.length) throw new Error('DIR vide');
  // un seul enregistrement pour tous les capteurs (1 ligne écrite au lieu de ~1 300) :
  // les mesures sont relues et filtrées en mémoire par handleTraffic.
  const blob = { ts: now, sites: sites.map(function (s) {
    return [s.id, Math.round(s.lat * 100000) / 100000, Math.round(s.lng * 100000) / 100000, s.axe || '', Math.round(s.speed * 10) / 10, Math.round(s.flow)];
  }) };
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('dir_sites_data', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(JSON.stringify(blob)).run();
}

// rafraîchit les capteurs au plus une fois toutes les 6 min ; un échec n'est retenté qu'après 6 min
async function ensureDirSites(env, now) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'dir_try'").first();
  const last = row ? Number(row.value) : 0;
  if (now - last < DIR_TTL_MS) return;
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('dir_try', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(String(now)).run();
  await refreshDirSites(env, now);
}

async function handleTraffic(env, now, url) {
  const latRaw = url.searchParams.get('lat'), lngRaw = url.searchParams.get('lng');
  const lat = Number(latRaw), lng = Number(lngRaw);
  if (latRaw === null || lngRaw === null || !validPos(lat, lng)) return json({ error: 'position requise' }, 400);
  const r = clampInt(url.searchParams.get('r'), 20000, 1000, 50000);
  let hours = String(url.searchParams.get('hours') || '').split(',').map(function (x) { return parseInt(x, 10); })
    .filter(function (x) { return x >= 0 && x <= 23; });
  if (!hours.length) hours = [new Date(now + 3600000).getUTCHours()];
  hours = hours.slice(0, 4);
  const dLat = r / 111320, dLng = r / (111320 * Math.max(0.05, Math.cos(lat * Math.PI / 180)));
  const marks = hours.map(function () { return '?'; }).join(',');
  const sql = 'SELECT cell, lat, lng, SUM(n) AS n, SUM(sum_speed) AS ss, SUM(sum_pace) AS sp, SUM(n_pace) AS np FROM traffic_cells ' +
    'WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ? AND hour IN (' + marks + ') AND last_ts > ? GROUP BY cell LIMIT 400';
  const res = await env.DB.prepare(sql)
    .bind(lat - dLat, lat + dLat, lng - dLng, lng + dLng, ...hours, now - TRAFFIC_KEEP_MS).all();
  const cells = [];
  (res.results || []).forEach(function (c) {
    if (!c.n || c.n < TRAFFIC_MIN_SAMPLES || !c.ss) return;
    const cell = { lat: c.lat, lng: c.lng, v: Math.round((c.ss / c.n) * 3.6 * 10) / 10, n: c.n };
    if (c.np >= 2 && c.sp) cell.p = Math.round((c.sp / c.np) * 100) / 100;
    cells.push(cell);
  });
  // capteurs routiers DIR (même fuseau que les téléphones : l'heure n'est pas filtrée)
  let dirErr = false;
  try { await ensureDirSites(env, now); } catch (e) { dirErr = true; }
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'dir_sites_data'").first();
    const blob = row ? JSON.parse(row.value) : null;
    if (blob && blob.ts > now - DIR_KEEP_MS && Array.isArray(blob.sites)) {
      let count = 0;
      for (let i = 0; i < blob.sites.length && count < 250; i++) {
        const s = blob.sites[i];
        if (!(s[1] >= lat - dLat && s[1] <= lat + dLat && s[2] >= lng - dLng && s[2] <= lng + dLng)) continue;
        cells.push({ lat: s[1], lng: s[2], v: Math.round(s[4]), n: 3, d: 1, axe: s[3] || '', flow: Math.round(s[5] || 0) });
        count++;
      }
    }
  } catch (e) { dirErr = true; }
  return json({ now: now, hours: hours, cells: cells, dir: dirErr ? 0 : 1 });
}

// ---------- messages entre utilisateurs + signalement de message ----------

function validPos(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

function haversineM(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function cleanMessage(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MSG_MAX_LEN);
}

// messages visibles autour d'un point (rayon en mètres), créés après « since »
async function listMessages(env, now, lat, lng, radiusM, since) {
  const dLat = radiusM / 111320;
  const dLng = radiusM / (111320 * Math.max(0.05, Math.cos(lat * Math.PI / 180)));
  const from = Math.max(now - MSG_TTL_MS, since || 0);
  const res = await env.DB.prepare(
    'SELECT id, text, lat, lng, created_at FROM messages WHERE hidden = 0 AND created_at > ? ' +
    'AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ? ORDER BY created_at DESC LIMIT ' + MSG_LIST_MAX
  ).bind(from, lat - dLat, lat + dLat, lng - dLng, lng + dLng).all();
  const out = [];
  (res.results || []).forEach(function (r) {
    if (haversineM(lat, lng, r.lat, r.lng) <= radiusM) {
      out.push({ id: r.id, t: r.text, lat: r.lat, lng: r.lng, ts: r.created_at });
    }
  });
  return out;
}

async function storeMessage(env, now, id, text, lat, lng, ts, deviceId, ipHash) {
  await env.DB.prepare(
    'INSERT OR IGNORE INTO messages (id, text, lat, lng, created_at, expires_at, device_id, ip_hash, hidden) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)'
  ).bind(id, text, lat, lng, ts, ts + MSG_TTL_MS, deviceId || null, ipHash || null).run();
}

// un signalement de message : masqué quand MSG_REPORT_HIDE sources distinctes l'ont signalé
async function reportMessage(env, now, messageId, reporter, reason) {
  await env.DB.prepare(
    'INSERT OR IGNORE INTO message_reports (message_id, ip_hash, reason, created_at) VALUES (?, ?, ?, ?)'
  ).bind(messageId, reporter, reason || null, now).run();
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM message_reports WHERE message_id = ?').bind(messageId).first();
  const hidden = !!(row && row.n >= MSG_REPORT_HIDE);
  if (hidden) await env.DB.prepare('UPDATE messages SET hidden = 1 WHERE id = ?').bind(messageId).run();
  return hidden;
}

async function handleMessages(request, env, now, url) {
  if (request.method === 'GET') {
    const lat = Number(url.searchParams.get('lat')), lng = Number(url.searchParams.get('lng'));
    if (!validPos(lat, lng)) return json({ error: 'position requise' }, 400);
    const r = clampInt(url.searchParams.get('r'), 15000, 500, 50000);
    const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
    const messages = await listMessages(env, now, lat, lng, r, since);
    return json({ now: now, ttlMs: MSG_TTL_MS, messages: messages });
  }
  if (request.method === 'POST') {
    if (request.headers.get('x-opentrafic') !== '1') return json({ error: 'en-tête x-opentrafic requis' }, 400);
    const raw = await request.text();
    if (raw.length > MAX_BODY) return json({ error: 'corps trop volumineux' }, 413);
    let b;
    try { b = JSON.parse(raw); } catch (e) { return json({ error: 'JSON invalide' }, 400); }
    if (!b || typeof b !== 'object') return json({ error: 'JSON invalide' }, 400);
    const text = cleanMessage(b.text);
    const lat = Number(b.lat), lng = Number(b.lng);
    if (text.length < 2) return json({ error: 'message trop court' }, 400);
    if (!validPos(lat, lng)) return json({ error: 'coordonnées invalides' }, 400);
    const ipHash = await hashIp(request);
    const recent = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM messages WHERE ip_hash = ? AND created_at > ?'
    ).bind(ipHash, now - RATE_WINDOW_MS).first();
    if (recent && recent.n >= MSG_RATE_MAX) return json({ error: 'trop de messages, réessayez plus tard' }, 429);
    const id = crypto.randomUUID();
    const deviceId = cleanId(b.deviceId);
    await storeMessage(env, now, id, text, lat, lng, now, deviceId, ipHash);
    return json({ message: { id: id, t: text, lat: lat, lng: lng, ts: now } }, 201);
  }
  return json({ error: 'méthode non autorisée' }, 405);
}

async function handleMessageReport(request, env, now) {
  if (request.method !== 'POST') return json({ error: 'méthode non autorisée' }, 405);
  if (request.headers.get('x-opentrafic') !== '1') return json({ error: 'en-tête x-opentrafic requis' }, 400);
  const raw = await request.text();
  if (raw.length > MAX_BODY) return json({ error: 'corps trop volumineux' }, 413);
  let b;
  try { b = JSON.parse(raw); } catch (e) { return json({ error: 'JSON invalide' }, 400); }
  const id = (b && typeof b.id === 'string' && b.id.length >= 6 && b.id.length <= 64) ? b.id : null;
  if (!id) return json({ error: 'message inconnu' }, 400);
  const reason = cleanText(b.reason);
  const ipHash = await hashIp(request);
  const exists = await env.DB.prepare('SELECT id FROM messages WHERE id = ?').bind(id).first();
  if (!exists) return json({ error: 'message inconnu' }, 404);
  const hidden = await reportMessage(env, now, id, ipHash, reason);
  return json({ ok: true, hidden: hidden });
}

// ---------- relais store-and-forward : les paquets (signalements, messages, signalements de message) ----------
// Un téléphone dépose ses paquets et récupère les nouveaux. Les paquets sont dédupliqués par identifiant
// et gardés RELAY_KEEP_MS ; le nombre de relais (hops) limite la propagation.

function cleanRelayPacket(p, now) {
  if (!p || typeof p !== 'object') return null;
  const id = (typeof p.id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(p.id)) ? p.id : null;
  const kind = p.k;
  if (!id || !['report', 'msg', 'mrep'].includes(kind)) return null;
  const b = p.b;
  if (!b || typeof b !== 'object') return null;
  const ts = Number(b.ts);
  let ttl = parseInt(b.ttl, 10);
  if (!Number.isFinite(ttl)) ttl = RELAY_TTL_HOPS;
  ttl = Math.max(0, Math.min(RELAY_TTL_HOPS, ttl));
  const origin = (typeof b.o === 'string' && /^[A-Za-z0-9_-]{4,24}$/.test(b.o)) ? b.o : null;
  const age = now - ts;
  if (kind === 'report') {
    const lat = Number(b.lat), lng = Number(b.lng);
    if (!ALLOWED_TYPES.has(b.type) || !validPos(lat, lng)) return null;
    if (!Number.isFinite(ts) || age > TTL_MS || age < -300000) return null;
    return { id: id, k: kind, b: { type: b.type, lat: lat, lng: lng, ts: ts, ttl: ttl, o: origin } };
  }
  if (kind === 'msg') {
    const lat = Number(b.lat), lng = Number(b.lng);
    const text = cleanMessage(b.t);
    if (!validPos(lat, lng) || text.length < 2) return null;
    if (!Number.isFinite(ts) || age > MSG_TTL_MS || age < -300000) return null;
    return { id: id, k: kind, b: { t: text, lat: lat, lng: lng, ts: ts, ttl: ttl, o: origin } };
  }
  const target = (typeof b.m === 'string' && b.m.length >= 6 && b.m.length <= 64) ? b.m : null;
  if (!target) return null;
  if (!Number.isFinite(ts) || age > MSG_TTL_MS || age < -300000) return null;
  return { id: id, k: kind, b: { m: target, ts: ts, ttl: ttl, o: origin } };
}

async function applyRelayPacket(env, now, p, ipHash) {
  const b = p.b;
  if (p.k === 'report') {
    await env.DB.prepare(
      'INSERT OR IGNORE INTO reports (id, type, lat, lng, created_at, ip_hash, device_id, session_id) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)'
    ).bind(p.id, b.type, b.lat, b.lng, b.ts, ipHash).run();
  } else if (p.k === 'msg') {
    await storeMessage(env, now, p.id, cleanMessage(b.t), b.lat, b.lng, b.ts, null, ipHash);
    // des signalements sont peut-être arrivés avant le message
    const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM message_reports WHERE message_id = ?').bind(p.id).first();
    if (r && r.n >= MSG_REPORT_HIDE) await env.DB.prepare('UPDATE messages SET hidden = 1 WHERE id = ?').bind(p.id).run();
  } else if (p.k === 'mrep') {
    await reportMessage(env, now, b.m, 'relay:' + (b.o || ipHash), 'relais');
  }
}

async function handleRelay(request, env, now) {
  if (request.method !== 'POST') return json({ error: 'méthode non autorisée' }, 405);
  if (request.headers.get('x-opentrafic') !== '1') return json({ error: 'en-tête x-opentrafic requis' }, 400);
  const raw = await request.text();
  if (raw.length > RELAY_MAX_BODY) return json({ error: 'corps trop volumineux' }, 413);
  let b;
  try { b = JSON.parse(raw); } catch (e) { return json({ error: 'JSON invalide' }, 400); }
  if (!b || typeof b !== 'object') return json({ error: 'JSON invalide' }, 400);
  const ipHash = await hashIp(request);
  const incoming = Array.isArray(b.packets) ? b.packets.slice(0, 40) : [];
  let accepted = 0;
  if (incoming.length) {
    const recent = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM relay_packets WHERE ip_hash = ? AND created_at > ?'
    ).bind(ipHash, now - RATE_WINDOW_MS).first();
    if (recent && recent.n >= RELAY_RATE_MAX) return json({ error: 'trop de paquets, réessayez plus tard' }, 429);
  }
  for (let i = 0; i < incoming.length; i++) {
    const p = cleanRelayPacket(incoming[i], now);
    if (!p) continue;
    const ins = await env.DB.prepare(
      'INSERT OR IGNORE INTO relay_packets (id, kind, body, origin, hops, ip_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(p.id, p.k, JSON.stringify(p.b), p.b.o || null, RELAY_TTL_HOPS - p.b.ttl, ipHash, now, now + RELAY_KEEP_MS).run();
    const added = ins && ins.meta && ins.meta.changes ? ins.meta.changes : 0;
    if (added) {
      accepted++;
      try { await applyRelayPacket(env, now, p, ipHash); } catch (e) { /* un paquet en erreur ne bloque pas les autres */ }
    }
  }
  // paquets à récupérer : ceux arrivés après le curseur du client (ou des 6 dernières heures)
  let cursor = Math.max(0, Number(b.cursor) || 0);
  if (cursor < now - RELAY_KEEP_MS) cursor = now - RELAY_KEEP_MS;
  if (cursor > now) cursor = now;
  const res = await env.DB.prepare(
    'SELECT id, kind, body, hops, created_at FROM relay_packets WHERE created_at > ? ORDER BY created_at ASC LIMIT 60'
  ).bind(cursor).all();
  const packets = (res.results || []).map(function (r) {
    let body = {};
    try { body = JSON.parse(r.body); } catch (e) { body = {}; }
    return { id: r.id, k: r.kind, b: body };
  });
  if (Math.random() < 0.05) {
    await env.DB.prepare('DELETE FROM relay_packets WHERE expires_at < ?').bind(now).run();
    await env.DB.prepare('DELETE FROM messages WHERE expires_at < ?').bind(now).run();
  }
  return json({ ok: true, now: now, accepted: accepted, cursor: now, ttlHops: RELAY_TTL_HOPS, packets: packets });
}

// ---------- API administrateur ----------

async function adminState(env) {
  if (env.ADMIN_KEY) return { configured: true, mode: 'secret' };
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'admin_key_hash'").first();
  const configured = !!(row && row.value);
  return { configured: configured, mode: configured ? 'db' : 'none' };
}

async function isAdmin(request, env) {
  const given = request.headers.get('x-admin-key') || '';
  if (!given) return false;
  if (env.ADMIN_KEY) return safeEqual(given, env.ADMIN_KEY);
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'admin_key_hash'").first();
  if (!row || !row.value) return false;
  const hash = await sha256Hex(ADMIN_HASH_PREFIX + given);
  return safeEqual(hash, row.value);
}

function clampInt(v, def, min, max) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, n));
}

async function scalar(env, sql, arg) {
  const row = arg === undefined
    ? await env.DB.prepare(sql).first()
    : await env.DB.prepare(sql).bind(arg).first();
  return row && typeof row.n === 'number' ? row.n : 0;
}

// ---------- radars fixes (data.gouv.fr) ----------
async function readRadarMeta(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'radars_meta'").first();
    return row && row.value ? JSON.parse(row.value) : null;
  } catch (e) { return null; }
}

async function countDirSites(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'dir_sites_data'").first();
    const blob = row && row.value ? JSON.parse(row.value) : null;
    return blob && Array.isArray(blob.sites) ? blob.sites.length : 0;
  } catch (e) { return 0; }
}

async function readRadarData(env, meta) {
  if (!meta || !meta.count || !meta.chunks) return '[]';
  const keys = [];
  for (let i = 0; i < meta.chunks; i++) keys.push('radars_chunk_' + meta.version + '_' + i);
  const res = await env.DB.batch(keys.map(function (k) {
    return env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(k);
  }));
  return res.map(function (r) { return (r.results && r.results[0] && r.results[0].value) || ''; }).join('');
}

function decodeRadarCsv(buf) {
  try { return new TextDecoder('windows-1252').decode(buf); } catch (e) {
    const u = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
    return s;
  }
}

// CSV du ministère : « Numéro de radar;Type de radar;Date de mise en service;VMA;Latitude;Longitude »
function parseRadarsCsv(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const f = line.split(';').map(function (s) { return s.trim().replace(/^"|"$/g, ''); });
    if (f.length < 6) continue;
    const id = f[0];
    const ti = RADAR_CODES.indexOf(f[1].toUpperCase());
    const lat = parseFloat(f[4]), lng = parseFloat(f[5]);
    if (!id || ti < 0 || !isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    const vma = /^\d{1,3}$/.test(f[3]) ? parseInt(f[3], 10) : null;
    let date = '';
    const dm = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(f[2]);
    if (dm) date = dm[3] + '-' + dm[2] + '-' + dm[1];
    out.push([id, Math.round(lat * 1e5) / 1e5, Math.round(lng * 1e5) / 1e5, ti, vma, date]);
  }
  return out;
}

// ---------- infos trajet : actualités locales (villes du trajet et destination) ----------
const NEWS_TTL_MS = 10 * 60 * 1000;             // cache des résultats par jeu de villes
const NEWS_CITY_TTL_MS = 24 * 60 * 60 * 1000;   // cache du géocodage inversé
const NEWS_MAX_CITIES = 3;
const NEWS_ALERT_RE = /(accident|collision|carambolage|travaux|fermeture|ferm[ée]e?s?\b|manifestation|perturbation|bouchon|embouteillage|gr[èe]ve|intemp[ée]rie|verglas|neige|inondation|crue|incendie|vigilance|d[ée]viation|route coup[ée]e|orage|temp[êe]te|canicule|pollution)/i;
const newsCache = new Map();      // clé villes -> { at, data }
const newsGeoCache = new Map();   // "lat,lng" -> { at, city }

function normTxt(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function cleanXml(s) {
  s = String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  s = s.replace(/<[^>]+>/g, ' ');
  s = s.replace(/&#x([0-9a-fA-F]+);/g, function (m, h) { try { return String.fromCodePoint(parseInt(h, 16)); } catch (e) { return ''; } });
  s = s.replace(/&#(\d+);/g, function (m, n) { try { return String.fromCodePoint(parseInt(n, 10)); } catch (e) { return ''; } });
  return s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

async function fetchTextTimed(url, ms, diag) {
  const ctl = new AbortController();
  const timer = setTimeout(function () { ctl.abort(); }, ms);
  try {
    const r = await fetch(url, {
      headers: { 'user-agent': HEALTH_UA, accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8' },
      signal: ctl.signal
    });
    if (!r.ok) { if (diag) diag.push('HTTP ' + r.status); return ''; }
    const txt = await r.text();
    if (diag) diag.push('ok ' + txt.length);
    return txt;
  } catch (e) {
    if (diag) diag.push(String((e && e.message) || e));
    return '';
  } finally {
    clearTimeout(timer);
  }
}

function parseRssItems(xml) {
  const out = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) && out.length < 40) {
    const it = m[1];
    const pick = function (tag) {
      const mm = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>').exec(it);
      return mm ? mm[1] : '';
    };
    let title = cleanXml(pick('title'));
    const link = cleanXml(pick('link'));
    const ts = Date.parse(pick('pubDate').trim()) || 0;
    let source = cleanXml(pick('source')) || cleanXml(pick('News:Source'));
    if (!source) {
      const idx = title.lastIndexOf(' - ');
      if (idx > 10) source = title.slice(idx + 3);
    }
    if (source && title.length > source.length + 3 && title.slice(-(source.length + 3)) === ' - ' + source) {
      title = title.slice(0, -(source.length + 3));
    }
    if (title && link) out.push({ t: title, s: source, l: link, d: ts });
  }
  return out;
}

async function reverseCity(lat, lng) {
  const key = lat.toFixed(2) + ',' + lng.toFixed(2);
  const now = Date.now();
  const hit = newsGeoCache.get(key);
  if (hit && now - hit.at < NEWS_CITY_TTL_MS) return hit.city;
  const ctl = new AbortController();
  const timer = setTimeout(function () { ctl.abort(); }, 5000);
  try {
    const url = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&accept-language=fr&lat=' +
      lat.toFixed(5) + '&lon=' + lng.toFixed(5);
    const r = await fetch(url, { headers: { 'user-agent': HEALTH_UA, accept: 'application/json' }, signal: ctl.signal });
    if (!r.ok) return null;
    const j = await r.json();
    const a = (j && j.address) || {};
    const city = a.city || a.town || a.village || a.municipality || a.county || null;
    newsGeoCache.set(key, { at: Date.now(), city: city });
    if (newsGeoCache.size > 500) newsGeoCache.delete(newsGeoCache.keys().next().value);
    return city;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCityNews(city, dbg) {
  // Bing News RSS d'abord (joignable depuis Cloudflare, requêtes simples), Google News RSS en secours
  const queries = [city + ' route', city + ' accident'];
  const seen = new Set();
  let items = [];
  const parts = await Promise.all(queries.map(async function (q) {
    const t0 = Date.now();
    const d = dbg ? [] : null;
    const list = parseRssItems(await fetchTextTimed(
      'https://www.bing.com/news/search?q=' + encodeURIComponent(q) + '&format=rss&setlang=fr&cc=FR', 6000, d));
    if (dbg) dbg.push({ city: city, q: q, src: 'bing', n: list.length, ms: Date.now() - t0, d: d });
    return list;
  }));
  parts.forEach(function (list) {
    list.forEach(function (it) {
      const k = normTxt(it.t);
      if (k && !seen.has(k)) { seen.add(k); items.push(it); }
    });
  });
  if (!items.length) {
    const q = '"' + city + '" (circulation OR travaux OR route OR accident OR manifestation OR météo OR fermeture OR déviation)';
    const t0 = Date.now();
    const d = dbg ? [] : null;
    items = parseRssItems(await fetchTextTimed(
      'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=fr&gl=FR&ceid=FR:fr', 7000, d));
    if (dbg) dbg.push({ city: city, q: q, src: 'google', n: items.length, ms: Date.now() - t0, d: d });
  }
  return items.slice(0, 12);
}

async function handleNews(now, url) {
  const destRaw = (url.searchParams.get('dest') || '').slice(0, 160);
  const ptsRaw = (url.searchParams.get('pts') || '').slice(0, 200);
  const cities = [];
  const addCity = function (c) {
    c = String(c || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (c.length < 2) return;
    const k = normTxt(c);
    if (cities.some(function (x) { return normTxt(x) === k; })) return;
    if (cities.length < NEWS_MAX_CITIES) cities.push(c);
  };
  // ville de destination : premier segment du libellé (« Ville, Département, France »)
  addCity(String(destRaw).split(',')[0].replace(/\b\d{5}\b/g, '').trim());
  // villes traversées : géocodage inversé d'au plus 2 points du tracé (1 requête/s max chez Nominatim)
  const pts = [];
  String(ptsRaw).split(';').slice(0, 2).forEach(function (p) {
    const a = p.split(',');
    const lat = parseFloat(a[0]), lng = parseFloat(a[1]);
    if (isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) pts.push([lat, lng]);
  });
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) await new Promise(function (r) { setTimeout(r, 1100); });
    addCity(await reverseCity(pts[i][0], pts[i][1]));
  }
  if (!cities.length) return { fetchedAt: now, cities: [], items: [] };
  const cacheKey = cities.map(normTxt).sort().join('|');
  const dbg = url.searchParams.get('debug') === '1' ? [] : null;
  const hit = newsCache.get(cacheKey);
  if (!dbg && hit && now - hit.at < NEWS_TTL_MS) return hit.data;
  const perCity = await Promise.all(cities.map(function (c) { return fetchCityNews(c, dbg); }));
  if (dbg) return { fetchedAt: now, cities: cities, items: perCity, debug: dbg };
  const seen = new Set();
  let items = [];
  cities.forEach(function (c, i) {
    (perCity[i] || []).slice(0, 4).forEach(function (it) {
      const k = normTxt(it.t);
      if (!k || seen.has(k)) return;
      seen.add(k);
      items.push({ t: it.t, s: it.s, l: it.l, d: it.d, c: c, a: NEWS_ALERT_RE.test(it.t) ? 1 : 0, r: k.indexOf(normTxt(c)) >= 0 ? 1 : 0 });
    });
  });
  // temps réel : on ne garde que les infos récentes (30 jours), les plus fraîches d'abord
  const fresh = items.filter(function (it) { return !it.d || now - it.d <= 30 * 86400000; });
  if (fresh.length) items = fresh;
  const hot = now - 48 * 3600000;
  items.sort(function (a, b) {
    if (b.r !== a.r) return b.r - a.r;
    const ah = (a.a && a.d > hot) ? 1 : 0, bh = (b.a && b.d > hot) ? 1 : 0;
    if (bh !== ah) return bh - ah;
    return b.d - a.d;
  });
  items = items.slice(0, 9);
  const data = { fetchedAt: now, cities: cities, items: items };
  newsCache.set(cacheKey, { at: now, data: data });
  if (newsCache.size > 50) newsCache.delete(newsCache.keys().next().value);
  return data;
}

let radarImportPromise = null;
// premier appel public sans données en base : import automatique depuis data.gouv.fr
async function ensureRadars(env, now) {
  if (!radarImportPromise) {
    radarImportPromise = refreshRadars(env, now)
      .then(function (r) { return r && r.meta ? r.meta : null; })
      .catch(function () { return null; })
      .then(function (m) { radarImportPromise = null; return m; });
  }
  return radarImportPromise;
}

// mise à jour automatique : au premier appel public de la journée, si la liste date de plus de 24 h,
// on la retélécharge (un échec n'est retenté qu'au bout d'une heure)
async function autoRefreshRadars(env, now) {
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'radars_try'").first();
    if (row && now - Number(row.value) < 60 * 60 * 1000) return;
    await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('radars_try', ?)").bind(String(now)).run();
    await ensureRadars(env, now);
  } catch (e) {}
}

// télécharge la dernière liste CSV publiée sur data.gouv.fr et la stocke en base
async function refreshRadars(env, now) {
  const dsRes = await fetch(RADARS_API, { headers: { 'user-agent': HEALTH_UA, accept: 'application/json' } });
  if (!dsRes.ok) return { error: 'data.gouv.fr indisponible (HTTP ' + dsRes.status + ')' };
  const ds = await dsRes.json();
  const csvs = (ds.resources || []).filter(function (r) { return r && r.format === 'csv' && r.url; });
  if (!csvs.length) return { error: 'aucun fichier CSV dans le jeu de données' };
  csvs.sort(function (a, b) { return String(b.last_modified || '').localeCompare(String(a.last_modified || '')); });
  const res = csvs[0];
  const csvRes = await fetch(res.url, { headers: { 'user-agent': HEALTH_UA } });
  if (!csvRes.ok) return { error: 'téléchargement du CSV impossible (HTTP ' + csvRes.status + ')' };
  const buf = await csvRes.arrayBuffer();
  if (buf.byteLength > 5 * 1024 * 1024) return { error: 'fichier CSV trop volumineux' };
  const rows = parseRadarsCsv(decodeRadarCsv(buf));
  if (rows.length < 100) return { error: 'fichier CSV inattendu (aucun radar reconnu)' };
  const counts = RADAR_CODES.map(function () { return 0; });
  rows.forEach(function (r) { counts[r[3]]++; });
  const types = RADAR_CODES.map(function (c, i) { return { code: c, label: RADAR_TYPES[c], count: counts[i] }; });
  const version = String(now);
  const text = JSON.stringify(rows);
  const chunks = [];
  for (let i = 0; i < text.length; i += RADAR_CHUNK_CHARS) chunks.push(text.slice(i, i + RADAR_CHUNK_CHARS));
  const meta = {
    version: version,
    fetchedAt: now,
    count: rows.length,
    chunks: chunks.length,
    bytes: text.length,
    source: 'data.gouv.fr — Ministère de l’Intérieur (Licence Ouverte 2.0)',
    datasetTitle: ds.title || 'Liste des radars fixes en France',
    datasetUpdatedAt: ds.last_modified || null,
    resourceTitle: res.title || '',
    resourceUpdatedAt: res.last_modified || null,
    resourceUrl: res.url,
    pageUrl: ds.page || RADARS_PAGE,
    types: types
  };
  const stmts = chunks.map(function (c, i) {
    return env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind('radars_chunk_' + version + '_' + i, c);
  });
  stmts.push(env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind('radars_meta', JSON.stringify(meta)));
  await env.DB.batch(stmts);
  // supprime les morceaux de la version précédente
  await env.DB.prepare("DELETE FROM settings WHERE key LIKE 'radars_chunk_%' AND key NOT LIKE ?")
    .bind('radars_chunk_' + version + '_%').run().catch(function () {});
  return { ok: true, meta: meta };
}

async function handleAdmin(request, env, now, url, path) {
  if (path === '/api/admin/status' && request.method === 'GET') {
    const st = await adminState(env);
    return json({ configured: st.configured, mode: st.mode });
  }

  if (path === '/api/admin/setup' && request.method === 'POST') {
    const st = await adminState(env);
    if (st.configured) return json({ error: 'clé administrateur déjà configurée' }, 409);
    const raw = await request.text();
    if (raw.length > 2048) return json({ error: 'corps trop volumineux' }, 413);
    let b;
    try { b = JSON.parse(raw); } catch (e) { return json({ error: 'JSON invalide' }, 400); }
    const key = (b && typeof b.key === 'string') ? b.key : '';
    if (key.length < 8 || key.length > 100) {
      return json({ error: 'la clé doit contenir de 8 à 100 caractères' }, 400);
    }
    const hash = await sha256Hex(ADMIN_HASH_PREFIX + key);
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('admin_key_hash', ?)").bind(hash).run();
    return json({ ok: true }, 201);
  }

  if (!(await isAdmin(request, env))) {
    return json({ error: 'clé administrateur invalide ou absente' }, 401);
  }

  if (path === '/api/admin/overview' && request.method === 'GET') {
    const liveThreshold = now - LIVE_MS;
    const values = await Promise.all([
      scalar(env, 'SELECT COUNT(*) AS n FROM devices'),
      scalar(env, 'SELECT COUNT(*) AS n FROM devices WHERE first_seen > ?', now - 86400000),
      scalar(env, 'SELECT COUNT(*) AS n FROM devices WHERE last_seen > ?', now - 86400000),
      scalar(env, 'SELECT COUNT(*) AS n FROM sessions'),
      scalar(env, 'SELECT COUNT(*) AS n FROM sessions WHERE last_seen > ?', liveThreshold),
      scalar(env, 'SELECT COUNT(DISTINCT device_id) AS n FROM sessions WHERE last_seen > ?', liveThreshold),
      scalar(env, 'SELECT COUNT(*) AS n FROM sessions WHERE started_at > ?', now - 86400000),
      scalar(env, 'SELECT COUNT(*) AS n FROM reports'),
      scalar(env, 'SELECT COUNT(*) AS n FROM reports WHERE created_at > ?', now - TTL_MS),
      scalar(env, 'SELECT COUNT(*) AS n FROM reports WHERE created_at > ?', now - 86400000)
    ]);
    return json({
      now: now,
      ttlMs: TTL_MS,
      liveMs: LIVE_MS,
      stats: {
        devices: values[0],
        newDevices24h: values[1],
        activeDevices24h: values[2],
        sessions: values[3],
        liveSessions: values[4],
        liveDevices: values[5],
        sessions24h: values[6],
        reports: values[7],
        activeReports: values[8],
        reports24h: values[9]
      }
    });
  }

  if (path === '/api/admin/reports' && request.method === 'GET') {
    const limit = clampInt(url.searchParams.get('limit'), 200, 1, 500);
    const status = url.searchParams.get('status') || 'all';
    const base = 'SELECT id, type, lat, lng, created_at, device_id, session_id, pos_src FROM reports';
    const res = status === 'active'
      ? await env.DB.prepare(base + ' WHERE created_at > ? ORDER BY created_at DESC LIMIT ?').bind(now - TTL_MS, limit).all()
      : await env.DB.prepare(base + ' ORDER BY created_at DESC LIMIT ?').bind(limit).all();
    const reports = (res.results || []).map(function (r) {
      return {
        id: r.id, type: r.type, lat: r.lat, lng: r.lng, ts: r.created_at,
        deviceId: r.device_id || null, sessionId: r.session_id || null, posSrc: r.pos_src || null,
        active: r.created_at > now - TTL_MS
      };
    });
    return json({ now: now, ttlMs: TTL_MS, reports: reports });
  }

  if (path === '/api/admin/sessions' && request.method === 'GET') {
    const limit = clampInt(url.searchParams.get('limit'), 100, 1, 300);
    const res = await env.DB.prepare(
      'SELECT id, device_id, started_at, last_seen, app_version, platform, last_lat, last_lng, ' +
      'last_accuracy, last_heading, last_pos_src, report_count FROM sessions ORDER BY last_seen DESC LIMIT ?'
    ).bind(limit).all();
    const liveThreshold = now - LIVE_MS;
    const sessions = (res.results || []).map(function (r) {
      return {
        id: r.id, deviceId: r.device_id, startedAt: r.started_at, lastSeen: r.last_seen,
        durationMs: Math.max(0, r.last_seen - r.started_at),
        active: r.last_seen > liveThreshold,
        version: r.app_version || null, platform: r.platform || null,
        lastLat: r.last_lat, lastLng: r.last_lng, accuracy: r.last_accuracy, heading: r.last_heading,
        posSrc: r.last_pos_src || null, reportCount: r.report_count || 0
      };
    });
    return json({ now: now, liveMs: LIVE_MS, sessions: sessions });
  }

  if (path === '/api/admin/session' && request.method === 'GET') {
    const id = cleanId(url.searchParams.get('id'));
    if (!id) return json({ error: 'identifiant de session invalide' }, 400);
    const s = await env.DB.prepare(
      'SELECT id, device_id, started_at, last_seen, app_version, platform, last_lat, last_lng, ' +
      'last_accuracy, last_heading, last_pos_src, report_count FROM sessions WHERE id = ?'
    ).bind(id).first();
    if (!s) return json({ error: 'session introuvable' }, 404);
    const pts = await env.DB.prepare(
      'SELECT ts, lat, lng, accuracy, pos_src FROM session_points WHERE session_id = ? ORDER BY ts ASC LIMIT 400'
    ).bind(id).all();
    const reps = await env.DB.prepare(
      'SELECT id, type, lat, lng, created_at, pos_src FROM reports WHERE session_id = ? ORDER BY created_at DESC LIMIT 200'
    ).bind(id).all();
    return json({
      now: now,
      session: {
        id: s.id, deviceId: s.device_id, startedAt: s.started_at, lastSeen: s.last_seen,
        active: s.last_seen > now - LIVE_MS,
        version: s.app_version || null, platform: s.platform || null,
        lastLat: s.last_lat, lastLng: s.last_lng, accuracy: s.last_accuracy, heading: s.last_heading,
        posSrc: s.last_pos_src || null, reportCount: s.report_count || 0
      },
      points: (pts.results || []).map(function (p) { return { ts: p.ts, lat: p.lat, lng: p.lng, accuracy: p.accuracy, posSrc: p.pos_src || null }; }),
      reports: (reps.results || []).map(function (r) {
        return { id: r.id, type: r.type, lat: r.lat, lng: r.lng, ts: r.created_at, posSrc: r.pos_src || null };
      })
    });
  }

  if (path === '/api/admin/devices' && request.method === 'GET') {
    const limit = clampInt(url.searchParams.get('limit'), 100, 1, 300);
    const res = await env.DB.prepare(
      'SELECT d.id, d.first_seen, d.last_seen, d.app_version, d.platform, ' +
      '(SELECT COUNT(*) FROM sessions s WHERE s.device_id = d.id) AS session_count, ' +
      '(SELECT COUNT(*) FROM reports r WHERE r.device_id = d.id) AS report_count, ' +
      '(SELECT s.last_lat FROM sessions s WHERE s.device_id = d.id AND s.last_lat IS NOT NULL ' +
      'AND s.last_lng IS NOT NULL ORDER BY s.last_seen DESC LIMIT 1) AS last_lat, ' +
      '(SELECT s.last_lng FROM sessions s WHERE s.device_id = d.id AND s.last_lat IS NOT NULL ' +
      'AND s.last_lng IS NOT NULL ORDER BY s.last_seen DESC LIMIT 1) AS last_lng, ' +
      '(SELECT s.last_accuracy FROM sessions s WHERE s.device_id = d.id AND s.last_lat IS NOT NULL ' +
      'AND s.last_lng IS NOT NULL ORDER BY s.last_seen DESC LIMIT 1) AS last_accuracy, ' +
      '(SELECT s.last_pos_src FROM sessions s WHERE s.device_id = d.id AND s.last_lat IS NOT NULL ' +
      'AND s.last_lng IS NOT NULL ORDER BY s.last_seen DESC LIMIT 1) AS last_pos_src, ' +
      '(SELECT s.last_seen FROM sessions s WHERE s.device_id = d.id AND s.last_lat IS NOT NULL ' +
      'AND s.last_lng IS NOT NULL ORDER BY s.last_seen DESC LIMIT 1) AS pos_at ' +
      'FROM devices d ORDER BY d.last_seen DESC LIMIT ?'
    ).bind(limit).all();
    const devices = (res.results || []).map(function (r) {
      return {
        id: r.id, firstSeen: r.first_seen, lastSeen: r.last_seen,
        version: r.app_version || null, platform: r.platform || null,
        lastLat: r.last_lat, lastLng: r.last_lng, accuracy: r.last_accuracy, posAt: r.pos_at, posSrc: r.last_pos_src || null,
        sessionCount: r.session_count || 0, reportCount: r.report_count || 0
      };
    });
    return json({ now: now, liveMs: LIVE_MS, devices: devices });
  }

  if (path === '/api/admin/session/delete' && request.method === 'POST') {
    let b = {};
    try { b = JSON.parse(await request.text()); } catch (e) { b = {}; }
    const id = cleanId(b && b.id);
    if (!id) return json({ error: 'identifiant de session invalide' }, 400);
    if (!b || b.confirm !== true) return json({ error: 'confirmation requise' }, 400);
    const s = await env.DB.prepare('SELECT id, device_id FROM sessions WHERE id = ?').bind(id).first();
    if (!s) return json({ error: 'session introuvable' }, 404);
    const deviceId = s.device_id || null;
    const counts = {
      reports: await scalar(env, 'SELECT COUNT(*) AS n FROM reports WHERE session_id = ?', id),
      sessionPoints: await scalar(env, 'SELECT COUNT(*) AS n FROM session_points WHERE session_id = ?', id),
      sessions: 1,
      devices: 0
    };
    const del = [
      env.DB.prepare('DELETE FROM reports WHERE session_id = ?').bind(id),
      env.DB.prepare('DELETE FROM session_points WHERE session_id = ?').bind(id),
      env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(id)
    ];
    if (deviceId) {
      const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE device_id = ?').bind(deviceId).first();
      const total = left && left.n ? left.n : 0;
      if (total <= 1) {
        del.push(env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(deviceId));
        counts.devices = 1;
      }
    }
    await env.DB.batch(del);
    return json({ ok: true, deletedAt: now, sessionId: id, deviceId: deviceId, deleted: counts });
  }

  if (path === '/api/admin/reset' && request.method === 'POST') {
    let b = {};
    try { b = JSON.parse(await request.text()); } catch (e) { b = {}; }
    if (!b || b.confirm !== true) return json({ error: 'confirmation requise' }, 400);
    const counts = {
      reports: await scalar(env, 'SELECT COUNT(*) AS n FROM reports'),
      sessions: await scalar(env, 'SELECT COUNT(*) AS n FROM sessions'),
      sessionPoints: await scalar(env, 'SELECT COUNT(*) AS n FROM session_points'),
      devices: await scalar(env, 'SELECT COUNT(*) AS n FROM devices'),
      messages: await scalar(env, 'SELECT COUNT(*) AS n FROM messages'),
      messageReports: await scalar(env, 'SELECT COUNT(*) AS n FROM message_reports'),
      relayPackets: await scalar(env, 'SELECT COUNT(*) AS n FROM relay_packets'),
      trafficCells: await scalar(env, 'SELECT COUNT(*) AS n FROM traffic_cells'),
      dirSites: await countDirSites(env)
    };
    const hadRadars = await readRadarMeta(env);
    counts.radars = (hadRadars && hadRadars.count) || 0;
    // la clé administrateur (settings.admin_key_hash) est conservée
    await env.DB.batch([
      env.DB.prepare('DELETE FROM reports'),
      env.DB.prepare('DELETE FROM sessions'),
      env.DB.prepare('DELETE FROM session_points'),
      env.DB.prepare('DELETE FROM devices'),
      env.DB.prepare('DELETE FROM messages'),
      env.DB.prepare('DELETE FROM message_reports'),
      env.DB.prepare('DELETE FROM relay_packets'),
      env.DB.prepare('DELETE FROM traffic_cells'),
      env.DB.prepare('DELETE FROM dir_sites'),
      env.DB.prepare("DELETE FROM settings WHERE key LIKE 'radars_%' OR key IN ('dir_try', 'dir_sites_data')")
    ]);
    healthCache = null;
    return json({ ok: true, resetAt: now, deleted: counts });
  }

  if (path === '/api/admin/radars' && request.method === 'GET') {
    return json({ ok: true, meta: await readRadarMeta(env), source: { dataset: RADARS_API, page: RADARS_PAGE } });
  }

  if (path === '/api/admin/radars/refresh' && request.method === 'POST') {
    try {
      const r = await refreshRadars(env, now);
      if (r.error) return json({ ok: false, error: r.error }, 502);
      return json(r);
    } catch (e) {
      return json({ ok: false, error: 'téléchargement ou import impossible' }, 502);
    }
  }

  if (path === '/api/admin/db' && request.method === 'GET') {
    const t0 = Date.now();
    try {
      if (!env.DB) return json({ ok: false, checkedAt: now, ms: 0, error: 'base indisponible' });
      const safe = function (p) { return p.catch(function () { return null; }); };
      const [tbl, pc, ps, pcFn, reports, sessions, points, devices, oldest, lastReport, lastSession, dataBytes, writes] = await Promise.all([
        safe(env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()),
        safe(env.DB.prepare('PRAGMA page_count').first()),
        safe(env.DB.prepare('PRAGMA page_size').first()),
        safe(env.DB.prepare('SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()').first()),
        scalar(env, 'SELECT COUNT(*) AS n FROM reports'),
        scalar(env, 'SELECT COUNT(*) AS n FROM sessions'),
        scalar(env, 'SELECT COUNT(*) AS n FROM session_points'),
        scalar(env, 'SELECT COUNT(*) AS n FROM devices'),
        safe(env.DB.prepare('SELECT MIN(ts) AS oldest FROM session_points').first()),
        safe(env.DB.prepare('SELECT MAX(created_at) AS last FROM reports').first()),
        safe(env.DB.prepare('SELECT MAX(last_seen) AS last FROM sessions').first()),
        // volume des données stockées (octets des champs + un forfait par ligne)
        safe(env.DB.prepare(
          'SELECT ' +
          "(SELECT COALESCE(SUM(LENGTH(id) + LENGTH(type) + LENGTH(COALESCE(ip_hash, '')) + LENGTH(COALESCE(device_id, '')) + LENGTH(COALESCE(session_id, '')) + 24), 0) FROM reports) + " +
          "(SELECT COALESCE(SUM(LENGTH(id) + LENGTH(COALESCE(device_id, '')) + LENGTH(COALESCE(app_version, '')) + LENGTH(COALESCE(platform, '')) + LENGTH(COALESCE(ip_hash, '')) + 40), 0) FROM sessions) + " +
          "(SELECT COALESCE(SUM(LENGTH(id) + LENGTH(COALESCE(app_version, '')) + LENGTH(COALESCE(platform, '')) + LENGTH(COALESCE(ip_hash, '')) + 24), 0) FROM devices) + " +
          "(SELECT COUNT(*) * 32 FROM session_points) + " +
          "(SELECT COALESCE(SUM(LENGTH(key) + LENGTH(value)), 0) FROM settings) AS bytes"
        ).first()),
        readD1Writes(env, now)
      ]);
      const found = (tbl && tbl.results ? tbl.results : []).map(function (r) { return r.name; });
      const missing = ['reports', 'sessions', 'session_points', 'devices', 'settings']
        .filter(function (n) { return found.indexOf(n) < 0; });
      // taille exacte si D1 l'expose, sinon estimation (données x 1,2 + pages de schéma)
      let sizeBytes = null, sizeSource = null;
      if (pcFn && typeof pcFn.bytes === 'number' && pcFn.bytes > 0) { sizeBytes = pcFn.bytes; sizeSource = 'exact'; }
      else if (pc && ps && typeof pc.page_count === 'number' && typeof ps.page_size === 'number') { sizeBytes = pc.page_count * ps.page_size; sizeSource = 'exact'; }
      else if (dataBytes && typeof dataBytes.bytes === 'number') { sizeBytes = Math.round(dataBytes.bytes * 1.2) + 8192; sizeSource = 'estimate'; }
      return json({
        ok: missing.length === 0,
        checkedAt: now,
        ms: Date.now() - t0,
        sizeBytes: sizeBytes,
        sizeSource: sizeSource,
        limitBytes: D1_FREE_BYTES,
        freeBytes: sizeBytes !== null ? Math.max(0, D1_FREE_BYTES - sizeBytes) : null,
        missingTables: missing,
        writes: writes,
        tables: { reports: reports, sessions: sessions, sessionPoints: points, devices: devices },
        oldestPointAt: oldest ? oldest.oldest : null,
        newestReportAt: lastReport ? lastReport.last : null,
        newestSessionAt: lastSession ? lastSession.last : null
      });
    } catch (e) {
      return json({ ok: false, checkedAt: now, ms: Date.now() - t0, error: 'base inaccessible' });
    }
  }

  return json({ error: 'route administrateur inconnue' }, 404);
}

// ---------- état des serveurs (page web et administration) ----------

const HEALTH_TTL_MS = 20000;         // résultat gardé 20 s pour limiter les appels externes
const HEALTH_TIMEOUT_MS = 6000;      // délai max par serveur
const HEALTH_UA = 'OpenTrafic-healthcheck/1.0 (+https://opentrafic-apk-sejnqq.freebuff.site)';
let healthCache = null;              // { at, data }

function jsonCheck(test) {
  return function (txt) {
    try { return test(JSON.parse(txt)) ? '' : 'réponse inattendue'; }
    catch (e) { return 'réponse illisible'; }
  };
}

// appelle un serveur, mesure sa durée de réponse et vérifie sa réponse
async function probe(url, opts, check) {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, HEALTH_TIMEOUT_MS);
  const o = Object.assign({ method: 'GET', headers: {} }, opts || {});
  o.headers = Object.assign({ 'User-Agent': HEALTH_UA, 'Accept': '*/*' }, o.headers);
  o.signal = ctrl.signal;
  try {
    const r = await fetch(url, o);
    if (!r.ok) return { ok: false, ms: Date.now() - t0, detail: 'HTTP ' + r.status };
    if (check) {
      const bad = check(await r.text());
      if (bad) return { ok: false, ms: Date.now() - t0, detail: bad };
    }
    return { ok: true, ms: Date.now() - t0, detail: '' };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, detail: (e && e.name === 'AbortError') ? 'délai dépassé' : 'injoignable' };
  } finally {
    clearTimeout(timer);
  }
}

async function serverHealth(env) {
  const now = Date.now();
  if (healthCache && now - healthCache.at < HEALTH_TTL_MS) return healthCache.data;
  const overpassOpts = {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'data=' + encodeURIComponent('[out:json][timeout:4];way["highway"]["tunnel"](around:500,48.8566,2.3522);out count;')
  };
  const checkElements = jsonCheck(function (j) { return j && Array.isArray(j.elements); });
  const checks = await Promise.all([
    (async function () {
      const t0 = Date.now();
      try {
        if (!env.DB) return { ok: false, ms: Date.now() - t0, detail: 'base indisponible' };
        await env.DB.prepare('SELECT 1 AS n').first();
        return { ok: true, ms: Date.now() - t0, detail: '' };
      } catch (e) { return { ok: false, ms: Date.now() - t0, detail: 'base inaccessible' }; }
    })(),
    probe('https://router.project-osrm.org/route/v1/driving/2.35,48.85;2.36,48.85?overview=false', null,
      jsonCheck(function (j) { return j && j.code === 'Ok'; })),
    probe('https://nominatim.openstreetmap.org/search?format=json&limit=1&q=Paris', null,
      jsonCheck(function (j) { return Array.isArray(j) && j.length > 0; })),
    probe('https://overpass-api.de/api/interpreter', overpassOpts, checkElements),
    probe('https://overpass.kumi.systems/api/interpreter', overpassOpts, checkElements),
    probe('https://tile.openstreetmap.org/0/0/0.png', { method: 'HEAD' })
  ]);
  const defs = [
    ['api', 'Site OpenTrafic (API + base)', 'Signalements, sessions, administration'],
    ['osrm', 'OSRM (calcul d’itinéraire)', 'Trajets et guidage'],
    ['nominatim', 'Nominatim (recherche d’adresse)', 'Recherche de destination'],
    ['overpass1', 'Overpass principal (overpass-api.de)', 'Tunnels OpenStreetMap'],
    ['overpass2', 'Overpass de secours (overpass.kumi.systems)', 'Tunnels OpenStreetMap si le principal échoue'],
    ['tiles', 'Tuiles OpenStreetMap', 'Fond de carte']
  ];
  const servers = defs.map(function (d, i) {
    return { id: d[0], name: d[1], role: d[2], ok: checks[i].ok, ms: checks[i].ms, detail: checks[i].detail };
  });
  const data = { checkedAt: now, ok: servers.every(function (s) { return s.ok; }), servers: servers };
  healthCache = { at: now, data: data };
  return data;
}

async function handleApi(request, env) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }
  const url = new URL(request.url);
  if (url.pathname === '/api/health' && request.method === 'GET') {
    if (url.searchParams.get('fresh') === '1') healthCache = null;   // bouton « Revérifier »
    return json(await serverHealth(env));
  }
  if (!env.DB) return json({ error: 'base de données indisponible' }, 503);
  await ensureSchema(env);

  const path = url.pathname;
  const now = Date.now();

  if (path === '/api/radars') {
    if (request.method !== 'GET') return json({ error: 'méthode non autorisée' }, 405);
    let meta = await readRadarMeta(env);
    if (!meta || !meta.count) meta = await ensureRadars(env, now);   // aucune donnée : import depuis data.gouv.fr
    else if (now - (meta.fetchedAt || 0) > RADARS_AUTO_MS) {          // liste de plus de 24 h : mise à jour automatique
      await autoRefreshRadars(env, now);
      meta = (await readRadarMeta(env)) || meta;
    }
    if (url.searchParams.get('meta') === '1') return json({ meta: meta });
    if (!meta) return json({ meta: null, radars: [] });
    // liste servie telle quelle (morceaux déjà en JSON) : pas de relecture/écriture JSON côté worker,
    // et cache navigateur/CDN de 5 minutes (la version change avec la méta, vérifiée à part)
    let data = '[]';
    try { data = (await readRadarData(env, meta)) || '[]'; } catch (e) { data = '[]'; }
    const body = '{"meta":' + JSON.stringify(meta) + ',"radars":' + data + '}';
    return new Response(body, {
      headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' }, CORS)
    });
  }
  if (path === '/api/news' && request.method === 'GET') {
    return json(await handleNews(now, url));
  }
  if (path === '/api/ping') {
    if (request.method !== 'POST') return json({ error: 'méthode non autorisée' }, 405);
    return handlePing(request, env, now);
  }
  if (path === '/api/reports') {
    return handleReports(request, env, now, url);
  }
  if (path === '/api/messages') {
    return handleMessages(request, env, now, url);
  }
  if (path === '/api/messages/report') {
    return handleMessageReport(request, env, now);
  }
  if (path === '/api/relay') {
    return handleRelay(request, env, now);
  }
  if (path === '/api/traffic' && request.method === 'GET') {
    return handleTraffic(env, now, url);
  }
  if (path.startsWith('/api/admin/')) {
    return handleAdmin(request, env, now, url, path);
  }
  return json({ error: 'route inconnue' }, 404);
}

// ---------- compteur des lignes D1 écrites par jour ----------
// Chaque requête API utilise une copie de env dont la base compte les lignes modifiées
// (meta.changes de D1 : insertions, mises à jour et suppressions). Le total est enregistré
// dans settings (clé d1_writes_AAAA-MM-JJ) au plus toutes les 5 minutes ou tous les 100 lignes.
// Le compteur ajoute donc très peu d'écritures (et sa propre écriture n'est pas comptée).
let d1Pending = { day: '', n: 0 };
let d1LastFlush = 0;

function utcDay(now) {
  return new Date(now).toISOString().slice(0, 10);
}

function trackD1Writes(n) {
  if (!n || n < 1) return;
  const day = utcDay(Date.now());
  if (d1Pending.day !== day) d1Pending = { day: day, n: 0 };
  d1Pending.n += n;
}

function trackedStmt(st) {
  return {
    __d1: st,
    bind: function () { return trackedStmt(st.bind.apply(st, arguments)); },
    first: function () { return st.first.apply(st, arguments); },
    all: function () { return st.all.apply(st, arguments); },
    raw: function () { return st.raw.apply(st, arguments); },
    run: function () {
      return st.run.apply(st, arguments).then(function (r) {
        trackD1Writes((r && r.meta && r.meta.changes) || 0);
        return r;
      });
    }
  };
}

function trackedDb(db) {
  return {
    prepare: function (sql) { return trackedStmt(db.prepare(sql)); },
    batch: function (stmts) {
      const real = stmts.map(function (s) { return (s && s.__d1) ? s.__d1 : s; });
      return db.batch(real).then(function (res) {
        let n = 0;
        if (Array.isArray(res)) {
          res.forEach(function (r) { n += (r && r.meta && r.meta.changes) || 0; });
        }
        trackD1Writes(n);
        return res;
      });
    }
  };
}

function envWithWriteTracking(env) {
  if (!env.DB) return env;
  const t = Object.create(env);
  t.DB = trackedDb(env.DB);
  return t;
}

// enregistre le total en attente dans settings ; appelé après la réponse de l'API
async function flushD1Writes(env, now) {
  if (!d1Pending.n || !env.DB) return;
  const today = utcDay(now);
  if (d1Pending.day === today && d1Pending.n < D1_FLUSH_ROWS && now - d1LastFlush < D1_FLUSH_MS) return;
  const day = d1Pending.day, n = d1Pending.n;
  d1Pending = { day: today, n: 0 };
  d1LastFlush = now;
  try {
    await env.DB.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET ' +
      'value = CAST(CAST(settings.value AS INTEGER) + CAST(excluded.value AS INTEGER) AS TEXT)'
    ).bind('d1_writes_' + day, String(n)).run();
  } catch (e) {
    // échec : on remet les lignes en attente pour le prochain envoi
    if (d1Pending.day === day) d1Pending.n += n;
  }
}

// total du jour, du mois et des derniers jours (pour la page d'administration)
async function readD1Writes(env, now) {
  const today = utcDay(now);
  const month = today.slice(0, 7);
  const byDay = {};
  try {
    const res = await env.DB.prepare(
      "SELECT key, value FROM settings WHERE key LIKE 'd1_writes_%' ORDER BY key DESC LIMIT 62"
    ).all();
    ((res && res.results) || []).forEach(function (r) {
      const d = String(r.key || '').slice('d1_writes_'.length);
      const n = parseInt(r.value, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(n)) byDay[d] = n;
    });
  } catch (e) { /* base indisponible : compteurs vides */ }
  // ajoute les lignes pas encore enregistrées (moins de 5 minutes) pour aujourd'hui
  if (d1Pending.day === today && d1Pending.n) byDay[today] = (byDay[today] || 0) + d1Pending.n;
  let monthUsed = 0;
  Object.keys(byDay).forEach(function (d) { if (d.slice(0, 7) === month) monthUsed += byDay[d]; });
  const days = Object.keys(byDay).sort().reverse().slice(0, 7).map(function (d) { return { day: d, n: byDay[d] }; });
  return {
    day: today,
    today: byDay[today] || 0,
    dailyLimit: D1_WRITES_DAY_LIMIT,
    monthUsed: monthUsed,
    monthlyLimit: D1_WRITES_MONTH_LIMIT,
    days: days
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, envWithWriteTracking(env));
      } catch (e) {
        return json({ error: 'erreur serveur' }, 500);
      } finally {
        await flushD1Writes(env, Date.now()).catch(function () {});
      }
    }
    return env.ASSETS.fetch(request);
  }
};
