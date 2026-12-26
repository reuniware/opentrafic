(function () {
  'use strict';

  var TYPES = {
    police:   { label: 'Police',   icon: '👮', color: '#1e6bff' },
    accident: { label: 'Accident', icon: '💥', color: '#e53935' },
    danger:   { label: 'Danger',   icon: '⚠️', color: '#f9a825' },
    bouchon:  { label: 'Bouchon',  icon: '🚗', color: '#8e24aa' },
    travaux:  { label: 'Travaux',  icon: '🚧', color: '#fb8c00' }
  };
  var STORAGE_KEY = 'opentrafic.reports.v1';
  var OSRM = 'https://router.project-osrm.org';
  var NOMINATIM = 'https://nominatim.openstreetmap.org';
  var API = 'https://opentrafic-apk-sejnqq.freebuff.site/api/reports';
  var PING_URL = 'https://opentrafic-apk-sejnqq.freebuff.site/api/ping';
  var HIDDEN_KEY = 'opentrafic.hidden.v1';
  var DEVICE_KEY = 'opentrafic.device.v1';
  var SESSION_KEY = 'opentrafic.session.v1';
  var APP_VERSION = '1.44';
  var PLATFORM = 'android';

  function randomId() {
    var s = '';
    if (window.crypto && window.crypto.getRandomValues) {
      var a = new Uint8Array(12);
      window.crypto.getRandomValues(a);
      for (var i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2);
    } else {
      s = Date.now().toString(16) + Math.random().toString(16).slice(2, 12);
    }
    return 'd' + s;
  }
  function validId(v) { return /^[A-Za-z0-9_-]{8,64}$/.test(v || ''); }

  var deviceId = '';
  var sessionId = '';
  try {
    deviceId = localStorage.getItem(DEVICE_KEY) || '';
    if (!validId(deviceId)) { deviceId = randomId(); localStorage.setItem(DEVICE_KEY, deviceId); }
  } catch (e) { if (!validId(deviceId)) deviceId = randomId(); }
  try {
    sessionId = sessionStorage.getItem(SESSION_KEY) || '';
    if (!validId(sessionId)) { sessionId = randomId(); sessionStorage.setItem(SESSION_KEY, sessionId); }
  } catch (e) { if (!validId(sessionId)) sessionId = randomId(); }

  var lastPing = 0;
  // signale à l'administration que l'appli est ouverte (identifiant anonyme + position si connue)
  function pingServer(force) {
    if (navigator.onLine === false) return;
    var now = Date.now();
    if (!force && now - lastPing < 25000) return;
    lastPing = now;
    var body = { deviceId: deviceId, sessionId: sessionId, version: APP_VERSION, platform: PLATFORM };
    if (user && user.latlng && !tunnelMode) {
      body.lat = user.latlng.lat;
      body.lng = user.latlng.lng;
      body.accuracy = user.accuracy;
      // provenance de la position, lue par l'admin : GPS réel, dernière position connue ou manuelle
      body.posSrc = posSource === 'gps' ? 'gps' : (posSource === 'manual' ? 'manual' : 'last');
      if (user.moving && user.heading !== null) body.heading = Math.round(user.heading);
      // échantillon anonyme de vitesse : sert au trafic estimé des autres téléphones
      if (user.moving && user.speed !== null && user.speed >= 2) {
        body.speed = Math.round(user.speed * 10) / 10;
        body.hour = new Date().getHours();
        // écart temps réel mesuré pendant la navigation : partagé avec les autres téléphones
        if (navActive && navDrive.samples >= 1 && !tunnelMode) body.pace = Math.round(navDrive.factor * 100) / 100;
      }
    }
    fetch(PING_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-opentrafic': '1' },
      body: JSON.stringify(body)
    }).then(function (r) {
      if (r.status === 429 || r.status >= 500) markFail(httpError(r.status));
      else markNet(true);
    }).catch(function () { lastPing = 0; markFail(); });
  }

  var $ = function (id) { return document.getElementById(id); };

  // ---------- carte ----------
  var map = L.map('map', { zoomControl: false, attributionControl: false }).setView([46.6, 2.4], 6);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; contributeurs OpenStreetMap'
  }).addTo(map);

  // iPhone / iPad : Safari ignore user-scalable=no. Sans ce blocage, un pincement
  // zoome toute la page et les barres, panneaux et boutons se décalent hors écran.
  // La carte garde son propre zoom (pincement sur la carte, géré par Leaflet).
  function lockPageZoom() {
    function stop(e) { if (e.cancelable !== false) e.preventDefault(); }
    document.addEventListener('gesturestart', stop, { passive: false });
    document.addEventListener('gesturechange', stop, { passive: false });
    document.addEventListener('gestureend', stop, { passive: false });
    document.addEventListener('touchmove', function (e) {
      if (!e.touches || e.touches.length < 2) return;
      var t = e.target;
      var onMap = !!(t && t.closest && t.closest('#map'));
      // sur la carte, le pincement zoome la carte ; il est bloqué partout ailleurs
      // (et sur la carte quand le zoom au pincement est coupé, carte tournée)
      if (onMap && map.touchZoom && map.touchZoom.enabled()) return;
      if (e.cancelable !== false) e.preventDefault();
    }, { passive: false });
  }
  lockPageZoom();
  // débloque le son des bips au premier toucher (iPhone et Android l'exigent)
  document.addEventListener('pointerdown', unlockBeep);
  document.addEventListener('touchstart', unlockBeep, { passive: true });

  var reportLayer = L.layerGroup().addTo(map);
  var routeLayer = L.layerGroup().addTo(map);

  // ---------- position ----------
  var user = { latlng: null, accuracy: 0, heading: null, moving: false, speed: null };
  var userMarker = null, accuracyCircle = null, userWrap = null, userArrow = null;
  var follow = true;
  var firstFix = false;
  var lastFix = null;
  var MOVE_SPEED = 0.8; // m/s (~3 km/h) : en dessous, le cap GPS n'est pas fiable

  function distM(a, b) {
    var R = 6371000, rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  }
  function bearingDeg(a, b) {
    var rad = Math.PI / 180;
    var y = Math.sin((b.lng - a.lng) * rad) * Math.cos(b.lat * rad);
    var x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) -
      Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lng - a.lng) * rad);
    return (Math.atan2(y, x) / rad + 360) % 360;
  }

  // point à l'arrêt, flèche orientée vers la direction de déplacement en roulant
  var userIcon = L.divIcon({
    className: '',
    html: '<div class="user-wrap"><div class="user-arrow"><svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">' +
      '<path d="M16 2.5 L28.5 29 L16 22.5 L3.5 29 Z" fill="#1e6bff" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/></svg></div>' +
      '<div class="user-dot"></div></div>',
    iconSize: [32, 32], iconAnchor: [16, 16]
  });
  // écart angulaire le plus court entre deux caps (degrés), dans [-180, 180]
  function angleDelta(from, to) {
    return (((to - from + 540) % 360) + 360) % 360 - 180;
  }
  var arrowAngle = 0;   // angle cumulé de la flèche : elle tourne par le plus court chemin, sans faire le tour
  function updateUserIcon() {
    if (!userWrap) return;
    userWrap.classList.toggle('moving', !!user.moving);
    if (user.moving && user.heading !== null && userArrow) {
      arrowAngle += angleDelta(arrowAngle, user.heading);
      userArrow.style.transform = 'rotate(' + arrowAngle.toFixed(1) + 'deg)';
    }
  }

  // orientation de la carte comme Waze : « cap en haut » quand on roule et qu'on suit la position
  var mapEl = document.getElementById('map');
  var headingUp = false;
  var mapHeading = 0;
  var mapRot = 0;   // rotation cumulée : la carte ne fait pas un tour complet en passant par le nord

  function updateMapRotation() {
    var rot = headingUp ? -mapRot : 0;
    mapEl.style.transform = 'rotate(' + rot.toFixed(1) + 'deg)';
    mapEl.style.setProperty('--counter', (headingUp ? mapRot : 0).toFixed(1) + 'deg');
    if (headingUp) {
      if (map.dragging && map.dragging.enabled()) map.dragging.disable();
      if (map.touchZoom && map.touchZoom.enabled()) map.touchZoom.disable();
    } else {
      if (map.dragging && !map.dragging.enabled()) map.dragging.enable();
      if (map.touchZoom && !map.touchZoom.enabled()) map.touchZoom.enable();
    }
  }
  function setMapHeading(deg) {
    deg = ((deg % 360) + 360) % 360;
    if (deg > 180) deg -= 360;
    var d = angleDelta(mapHeading, deg);
    if (Math.abs(d) < 0.5) return;
    mapHeading = deg;
    mapRot += d;
    if (headingUp) updateMapRotation();
  }
  function autoZoom() {
    if (!headingUp || user.speed === null) return;
    var sp = user.speed;
    // comme Waze : carte rapprochée en ville, plus large sur voie rapide
    var target = sp < 6 ? 18 : sp < 15 ? 17 : sp < 26 ? 16 : 15;
    if (!navActive && target > 17) target = 17;
    if (map.getZoom() !== target) map.setZoom(target);
  }

  // même calcul que distM : gardé comme nom pour les appelants existants
  function haversine(a, b) {
    return distM(a, b);
  }
  function validLatLng(lat, lng) {
    return typeof lat === 'number' && typeof lng === 'number' && isFinite(lat) && isFinite(lng) &&
      Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  }
  // données venues du serveur ou d'un voisin : on refuse ce qui est incomplet ou aberrant
  function validReport(r) {
    return !!(r && typeof r.id === 'string' && r.id && TYPES[r.type] && validLatLng(r.lat, r.lng) &&
      typeof r.ts === 'number' && isFinite(r.ts) && r.ts > 0);
  }
  function validMsg(m) {
    return !!(m && typeof m.id === 'string' && m.id && typeof m.t === 'string' && validLatLng(m.lat, m.lng) &&
      typeof m.ts === 'number' && isFinite(m.ts) && m.ts > 0);
  }

  function fmtDist(m) {
    if (m < 1000) return Math.max(0, Math.round(m / 10) * 10) + ' m';
    var km = (m / 1000).toFixed(1);
    if (km.slice(-2) === '.0') km = km.slice(0, -2);
    return km + ' km';
  }
  function fmtDur(s) {
    var min = Math.max(1, Math.round(s / 60));
    if (min < 60) return min + ' min';
    return Math.floor(min / 60) + ' h ' + (min % 60 ? (min % 60) + ' min' : '');
  }
  function setStatus(text, cls) {
    var el = $('gpsStatus');
    el.textContent = text;
    el.className = cls || '';
  }
  var toastTimer = null;
  function toast(msg) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.add('hidden'); }, 2600);
  }

  // ---------- mode de son (comme Waze : complet, alertes uniquement, silencieux) ----------
  var SOUND_KEY = 'opentrafic.sound.v1';
  var SOUND_MODES = ['full', 'alerts', 'mute'];
  var SOUND_LABELS = {
    full: 'Son complet : guidage vocal et alertes',
    alerts: 'Alertes uniquement : pas de guidage vocal',
    mute: 'Silencieux : alertes visuelles seulement'
  };
  var SOUND_ICONS = { full: '🔊', alerts: '🔔', mute: '🔇' };
  var soundMode = 'full';
  try {
    var savedSound = localStorage.getItem(SOUND_KEY);
    if (SOUND_MODES.indexOf(savedSound) >= 0) soundMode = savedSound;
  } catch (e) {}
  function updateSoundBtn() {
    var b = $('soundBtn');
    if (!b) return;
    b.textContent = SOUND_ICONS[soundMode];
    b.title = SOUND_LABELS[soundMode];
    b.setAttribute('aria-label', 'Mode de son : ' + SOUND_LABELS[soundMode]);
    b.classList.toggle('muted', soundMode !== 'full');
  }
  function setSoundMode(mode) {
    soundMode = mode;
    try { localStorage.setItem(SOUND_KEY, mode); } catch (e) {}
    updateSoundBtn();
    if (mode !== 'full') {
      stopSpeak();
    }
    toast(SOUND_LABELS[mode]);
  }

  // ---------- radars fixes (liste officielle data.gouv.fr, téléchargée par l'admin) ----------
  var RADARS_URL = 'https://opentrafic-apk-sejnqq.freebuff.site/api/radars';
  var NEWS_URL = 'https://opentrafic-apk-sejnqq.freebuff.site/api/news';
  // repli si le serveur OpenTrafic est indisponible : téléchargement direct depuis data.gouv.fr
  var RADAR_DATASET_API = 'https://www.data.gouv.fr/api/1/datasets/liste-des-radars-fixes-en-france/';
  var RADAR_DATASET_PAGE = 'https://www.data.gouv.fr/datasets/liste-des-radars-fixes-en-france';
  var RADAR_CODES = ['ETF', 'ETD', 'ETT', 'ETU', 'ETVM', 'ETFR', 'ETPN'];
  var RADAR_TYPE_LABELS = {
    ETF: 'Radar fixe classique',
    ETD: 'Radar fixe discriminant',
    ETT: 'Radar tourelle',
    ETU: 'Radar urbain',
    ETVM: 'Radar de vitesse moyenne (tronçon)',
    ETFR: 'Radar de feu rouge',
    ETPN: 'Radar de passage à niveau'
  };
  var RADAR_FALLBACK_MS = 24 * 60 * 60 * 1000;   // repli direct retéléchargé au plus une fois par jour
  var RADAR_ICONS = { ETF: '📷', ETD: '📷', ETT: '📷', ETU: '📷', ETVM: '⏱', ETFR: '🚦', ETPN: '🚂' };
  var RADAR_WARN = { ETFR: true, ETPN: true };
  var MIN_RADAR_ZOOM = 10;        // en dessous, les icônes se chevaucheraient
  var MAX_RADAR_MARKERS = 800;
  var RADAR_NAV_WARN_M = 600;     // navigation : premier avertissement
  var RADAR_NAV_NEAR_M = 200;     // navigation : second avertissement
  var RADAR_FREE_WARN_M = 400;    // hors navigation : radar droit devant
  var RADAR_STORE_META = 'opentrafic.radars.meta.v1';
  var RADAR_STORE_DATA = 'opentrafic.radars.data.v1';
  var RADAR_STORE_ON = 'opentrafic.radars.on.v1';
  var radars = [];                // [id, lat, lng, indexType, vma, date]
  var radarMeta = null;
  var radarTypes = [];
  var radarOn = true;
  var radarIcons = {};
  var radarLayer = L.layerGroup();
  var radarNavStage = {};         // id -> 1 (averti une fois) | 2 (averti deux fois)
  var radarFreeAt = {};           // id -> date du dernier avertissement hors navigation
  var radarAlertTimer = null;
  var RADAR_GRID_DEG = 0.02;      // index spatial : cases de ~2,2 km
  var radarGrid = null;           // case -> radars
  var radarById = {};
  try { radarOn = localStorage.getItem(RADAR_STORE_ON) !== '0'; } catch (e) {}

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function radarTypeOf(r) {
    var t = radarTypes[r[3]] || {};
    return { code: t.code || 'ETF', label: t.label || 'Radar' };
  }
  function radarIconFor(r) {
    var t = radarTypeOf(r);
    if (!radarIcons[t.code]) {
      radarIcons[t.code] = L.divIcon({
        className: '',
        html: '<div class="radar-pin' + (RADAR_WARN[t.code] ? ' warn' : '') + '">' + (RADAR_ICONS[t.code] || '📷') + '</div>',
        iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -13]
      });
    }
    return radarIcons[t.code];
  }
  function fmtIsoDay(iso) {
    var p = String(iso || '').split('-');
    return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : String(iso || '');
  }
  function radarPopup(r) {
    var t = radarTypeOf(r);
    var h = '<b>' + (RADAR_ICONS[t.code] || '📷') + ' ' + escHtml(t.label) + '</b>';
    if (r[4]) h += '<br>Vitesse maximale : ' + r[4] + ' km/h';
    if (r[5]) h += '<br>Mise en service : ' + fmtIsoDay(r[5]);
    h += '<br><small>Radar n° ' + escHtml(r[0]) + ' · source data.gouv.fr</small>';
    return h;
  }
  // index spatial des radars : une recherche ne parcourt que les cases voisines (au lieu des 3 300 radars)
  function radarCell(lat, lng) {
    return Math.floor((lat + 90) / RADAR_GRID_DEG) + ':' + Math.floor((lng + 180) / RADAR_GRID_DEG);
  }
  function buildRadarGrid() {
    radarGrid = {};
    radarById = {};
    for (var i = 0; i < radars.length; i++) {
      var r = radars[i];
      var k = radarCell(r[1], r[2]);
      (radarGrid[k] || (radarGrid[k] = [])).push(r);
      radarById[r[0]] = r;
    }
  }
  function radarsNear(lat, lng, radiusM) {
    var out = [];
    if (!radarGrid || !radars.length) return out;
    var dLat = radiusM / 111000 + RADAR_GRID_DEG;
    var dLng = radiusM / (111000 * Math.max(0.1, Math.cos(lat * Math.PI / 180))) + RADAR_GRID_DEG;
    var i0 = Math.floor((lat - dLat + 90) / RADAR_GRID_DEG), i1 = Math.floor((lat + dLat + 90) / RADAR_GRID_DEG);
    var j0 = Math.floor((lng - dLng + 180) / RADAR_GRID_DEG), j1 = Math.floor((lng + dLng + 180) / RADAR_GRID_DEG);
    for (var i = i0; i <= i1; i++) {
      for (var j = j0; j <= j1; j++) {
        var cell = radarGrid[i + ':' + j];
        if (!cell) continue;
        for (var n = 0; n < cell.length; n++) out.push(cell[n]);
      }
    }
    return out;
  }
  function renderRadarsInView() {
    if (!radarLayer) return;
    radarLayer.clearLayers();
    if (!radarOn || !radars.length || !radarGrid) return;
    if (map.getZoom() < MIN_RADAR_ZOOM) return;
    var b = map.getBounds().pad(0.1);
    var i0 = Math.floor((b.getSouth() + 90) / RADAR_GRID_DEG), i1 = Math.floor((b.getNorth() + 90) / RADAR_GRID_DEG);
    var j0 = Math.floor((b.getWest() + 180) / RADAR_GRID_DEG), j1 = Math.floor((b.getEast() + 180) / RADAR_GRID_DEG);
    var n = 0;
    for (var i = i0; i <= i1 && n < MAX_RADAR_MARKERS; i++) {
      for (var j = j0; j <= j1 && n < MAX_RADAR_MARKERS; j++) {
        var cell = radarGrid[i + ':' + j];
        if (!cell) continue;
        for (var k = 0; k < cell.length && n < MAX_RADAR_MARKERS; k++) {
          var r = cell[k];
          radarLayer.addLayer(L.marker([r[1], r[2]], { icon: radarIconFor(r), keyboard: false }).bindPopup(radarPopup(r)));
          n++;
        }
      }
    }
  }
  function applyRadars(meta, list) {
    radarMeta = meta || null;
    radarTypes = (meta && meta.types) || [];
    radars = list || [];
    radarNavStage = {};
    radarFreeAt = {};
    buildRadarGrid();
    renderRadarsInView();
  }
  // même lecture du CSV que le serveur : « Numéro;Type;Date de mise en service;VMA;Latitude;Longitude »
  function parseRadarsCsvClient(text) {
    var lines = String(text || '').split(/\r?\n/);
    var out = [];
    for (var i = 1; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      var f = line.split(';').map(function (s) { return s.trim().replace(/^"|"$/g, ''); });
      if (f.length < 6) continue;
      var id = f[0];
      var ti = RADAR_CODES.indexOf(f[1].toUpperCase());
      var lat = parseFloat(f[4]), lng = parseFloat(f[5]);
      if (!id || ti < 0 || !isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
      var vma = /^\d{1,3}$/.test(f[3]) ? parseInt(f[3], 10) : null;
      var date = '';
      var dm = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(f[2]);
      if (dm) date = dm[3] + '-' + dm[2] + '-' + dm[1];
      out.push([id, Math.round(lat * 1e5) / 1e5, Math.round(lng * 1e5) / 1e5, ti, vma, date]);
    }
    return out;
  }

  // repli : dernier CSV officiel téléchargé directement sur data.gouv.fr (sans le serveur OpenTrafic)
  function loadRadarsFromDataGouv() {
    fetch(RADAR_DATASET_API, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('data.gouv.fr HTTP ' + r.status);
      return r.json();
    }).then(function (ds) {
      var csvs = (ds && ds.resources || []).filter(function (r) { return r && r.format === 'csv' && r.url; });
      if (!csvs.length) throw new Error('aucun fichier CSV');
      csvs.sort(function (a, b) { return String(b.last_modified || '').localeCompare(String(a.last_modified || '')); });
      var res = csvs[0];
      return fetch(res.url, { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('CSV HTTP ' + r.status);
        return r.arrayBuffer();
      }).then(function (buf) {
        var text;
        try { text = new TextDecoder('windows-1252').decode(buf); }
        catch (e) {
          var u = new Uint8Array(buf);
          text = '';
          for (var i = 0; i < u.length; i++) text += String.fromCharCode(u[i]);
        }
        var rows = parseRadarsCsvClient(text);
        if (rows.length < 100) throw new Error('fichier CSV inattendu');
        var counts = RADAR_CODES.map(function () { return 0; });
        rows.forEach(function (r) { counts[r[3]]++; });
        var meta = {
          version: 'dg-' + (res.last_modified || ds.last_modified || Date.now()),
          fetchedAt: Date.now(),
          count: rows.length,
          source: 'data.gouv.fr — Ministère de l’Intérieur (Licence Ouverte 2.0)',
          datasetTitle: ds.title || 'Liste des radars fixes en France',
          datasetUpdatedAt: ds.last_modified || null,
          resourceTitle: res.title || '',
          resourceUpdatedAt: res.last_modified || null,
          resourceUrl: res.url,
          pageUrl: ds.page || RADAR_DATASET_PAGE,
          types: RADAR_CODES.map(function (c, i) { return { code: c, label: RADAR_TYPE_LABELS[c], count: counts[i] }; })
        };
        try {
          localStorage.setItem(RADAR_STORE_META, JSON.stringify(meta));
          localStorage.setItem(RADAR_STORE_DATA, JSON.stringify({ radars: rows }));
        } catch (e) {}
        applyRadars(meta, rows);
      });
    }).catch(function () {});
  }

  function loadRadars() {
    // 1) copie locale (utilisable hors ligne)
    try {
      var cm = JSON.parse(localStorage.getItem(RADAR_STORE_META) || 'null');
      var cd = JSON.parse(localStorage.getItem(RADAR_STORE_DATA) || 'null');
      if (cm && cd && cd.radars && cd.radars.length) applyRadars(cm, cd.radars);
    } catch (e) {}
    // 2) version en ligne : la liste n'est retéléchargée que si elle a changé
    fetch(RADARS_URL + '?meta=1', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (j) {
      var meta = j && j.meta;
      if (!meta || !meta.version) throw new Error('liste absente');
      var have = null;
      try { have = JSON.parse(localStorage.getItem(RADAR_STORE_META) || 'null'); } catch (e) {}
      if (have && have.version === meta.version && radars.length) return;
      return fetch(RADARS_URL, { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (full) {
        if (!full || !full.meta || !full.radars || !full.radars.length) throw new Error('liste vide');
        try {
          localStorage.setItem(RADAR_STORE_META, JSON.stringify(full.meta));
          localStorage.setItem(RADAR_STORE_DATA, JSON.stringify({ radars: full.radars }));
        } catch (e) {}
        applyRadars(full.meta, full.radars);
      });
    }).catch(function () {
      // serveur OpenTrafic indisponible : repli direct sur data.gouv.fr
      // (liste déjà téléchargée par ce repli : au plus un nouvel essai par 24 h)
      var hm = null, hd = null;
      try {
        hm = JSON.parse(localStorage.getItem(RADAR_STORE_META) || 'null');
        hd = JSON.parse(localStorage.getItem(RADAR_STORE_DATA) || 'null');
      } catch (e) {}
      var recent = hm && hd && hd.radars && hd.radars.length &&
        String(hm.version || '').indexOf('dg-') === 0 && Date.now() - (hm.fetchedAt || 0) < RADAR_FALLBACK_MS;
      if (!recent) loadRadarsFromDataGouv();
    });
  }
  function updateRadarBtn() {
    var b = $('radarBtn');
    if (!b) return;
    b.classList.toggle('active', radarOn);
    b.title = radarOn ? 'Masquer les radars' : 'Afficher les radars';
    b.setAttribute('aria-label', b.title);
  }
  function setRadarsOn(on) {
    radarOn = !!on;
    try { localStorage.setItem(RADAR_STORE_ON, radarOn ? '1' : '0'); } catch (e) {}
    if (radarOn) { if (!map.hasLayer(radarLayer)) radarLayer.addTo(map); }
    else if (map.hasLayer(radarLayer)) map.removeLayer(radarLayer);
    radarNavStage = {};
    radarFreeAt = {};
    updateRadarBtn();
    renderRadarsInView();
  }
  // ---------- bips discrets à l'approche d'un radar ----------
  // Deux bips courts au premier avertissement, trois plus rapprochés au second.
  // Respecte le mode de son : rien en mode « Silencieux ».
  var audioCtx = null;
  function unlockBeep() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(function () {});
    } catch (e) {}
  }
  function radarBeep(count) {
    if (soundMode === 'mute') return;
    try {
      unlockBeep();
      if (!audioCtx || audioCtx.state === 'suspended') return;
      var n = count || 2;
      var gap = n > 2 ? 0.12 : 0.16;
      var t0 = audioCtx.currentTime + 0.02;
      for (var i = 0; i < n; i++) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        var start = t0 + i * gap;
        osc.type = 'sine';
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.09, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.09);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(start);
        osc.stop(start + 0.1);
      }
    } catch (e) {}
  }

  function radarVoice(r, dist) {
    var t = radarTypeOf(r);
    var label = t.label.replace(/\s*\([^)]*\)/g, '');
    var d = Math.max(10, Math.round(dist / 10) * 10);
    return label + (r[4] ? ', ' + r[4] + ' kilomètres heure' : '') + ', dans ' + d + ' mètres';
  }
  function alertRadar(r, dist, near) {
    var t = radarTypeOf(r);
    var el = $('radarAlert');
    if (el) {
      el.innerHTML = '<span class="raIco">' + (RADAR_ICONS[t.code] || '📷') + '</span><span>' + escHtml(t.label) +
        (r[4] ? ' · ' + r[4] + ' km/h' : '') + '<b>Dans ' + fmtDist(dist) + '</b></span>';
      el.classList.remove('hidden');
      clearTimeout(radarAlertTimer);
      radarAlertTimer = setTimeout(function () { el.classList.add('hidden'); }, 7000);
    }
    radarBeep(near ? 3 : 2);
    speak(radarVoice(r, dist), 'alert');
  }
  // distance du premier avertissement, adaptée à la vitesse (comme Waze : plus on roule vite, plus on prévient tôt)
  function radarWarnDist() {
    var sp = user.speed;
    if (sp === null || !(sp > 0)) return RADAR_NAV_WARN_M;
    return Math.round(Math.max(500, Math.min(1000, sp * 25)) / 50) * 50;
  }
  // radar le plus proche devant, posé sur l'itinéraire (bandeau d'alerte et affichage permanent)
  function nearestRadarAhead(traveled, maxAhead) {
    if (!radars.length || !user.latlng || !route) return null;
    var best = null;
    var cands = radarsNear(user.latlng.lat, user.latlng.lng, maxAhead + 250);
    for (var i = 0; i < cands.length; i++) {
      var r = cands[i];
      var p = projectOnRoute(L.latLng(r[1], r[2]));
      if (p.off > 45) continue;
      var ahead = p.dist - traveled;
      if (ahead < -5 || ahead > maxAhead) continue;
      if (!best || ahead < best.ahead) best = { r: r, ahead: ahead };
    }
    return best;
  }
  // en navigation : radars posés sur l'itinéraire, devant le véhicule
  function checkRadarsNav(traveled) {
    if (!radarOn || !radars.length || !user.latlng || !route) return;
    var warn = radarWarnDist();
    var cands = radarsNear(user.latlng.lat, user.latlng.lng, warn + 250);
    for (var i = 0; i < cands.length; i++) {
      var r = cands[i];
      var p = projectOnRoute(L.latLng(r[1], r[2]));
      if (p.off > 45) continue;              // pas sur l'itinéraire
      var ahead = p.dist - traveled;
      var id = r[0];
      if (ahead < -20) { delete radarNavStage[id]; continue; }   // dépassé
      var stage = radarNavStage[id] || 0;
      if (stage === 0 && ahead > 0 && ahead <= warn) {
        radarNavStage[id] = 1;
        alertRadar(r, ahead);
      } else if (stage === 1 && ahead > 0 && ahead <= RADAR_NAV_NEAR_M) {
        radarNavStage[id] = 2;
        alertRadar(r, ahead, true);
      }
    }
    // radars dépassés qui sont sortis de la zone : on oublie leur état
    for (var key in radarNavStage) {
      var rr = radarById[key];
      if (!rr) { delete radarNavStage[key]; continue; }
      if (projectOnRoute(L.latLng(rr[1], rr[2])).dist - traveled < -20) delete radarNavStage[key];
    }
  }
  // hors navigation : radar à moins de 400 m droit devant, dans le sens de la marche
  function checkRadarsFree() {
    if (!radarOn || !radars.length || !user.latlng || !user.moving || user.heading === null) return;
    var now = Date.now();
    var best = null, bestD = Infinity;
    var cands = radarsNear(user.latlng.lat, user.latlng.lng, RADAR_FREE_WARN_M);
    for (var i = 0; i < cands.length; i++) {
      var r = cands[i];
      var p = { lat: r[1], lng: r[2] };
      var d = distM(user.latlng, p);
      if (d > RADAR_FREE_WARN_M || d >= bestD) continue;
      var diff = Math.abs((((bearingDeg(user.latlng, p) - user.heading) % 360) + 540) % 360 - 180);
      if (diff > 55) continue;               // pas dans le sens de la marche
      if (radarFreeAt[r[0]] && now - radarFreeAt[r[0]] < 60000) continue;
      best = r; bestD = d;
    }
    if (best) {
      radarFreeAt[best[0]] = now;
      alertRadar(best, bestD);
    }
  }
  map.on('moveend zoomend', renderRadarsInView);

  // ---------- infos trajet : actualités des villes traversées et de la destination ----------
  var newsItems = [], newsCities = [], newsAt = 0, newsKey = '', newsFetching = false, newsSheetOpen = false;
  var newsSeen = {};

  function fmtAgo(ms) {
    if (!ms) return '';
    var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 3600) return 'il y a ' + Math.max(1, Math.round(s / 60)) + ' min';
    if (s < 86400) return 'il y a ' + Math.round(s / 3600) + ' h';
    return 'il y a ' + Math.round(s / 86400) + ' j';
  }
  // point du tracé à une distance donnée du départ
  function routePointAt(dist) {
    var cum = route.cum, l = route.latlngs;
    if (!l || !l.length) return null;
    if (dist <= 0) return l[0];
    if (dist >= route.total) return l[l.length - 1];
    for (var i = 1; i < cum.length; i++) {
      if (cum[i] >= dist) {
        var t = (dist - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]);
        return L.latLng(l[i - 1].lat + (l[i].lat - l[i - 1].lat) * t, l[i - 1].lng + (l[i].lng - l[i - 1].lng) * t);
      }
    }
    return l[l.length - 1];
  }
  function updateNewsBtn() {
    var b = $('newsBtn');
    if (!b) return;
    b.classList.toggle('hidden', !newsItems.length);
    var dot = $('newsDot');
    if (dot) dot.classList.toggle('hidden', !newsItems.some(function (it) { return it.a; }));
  }
  function renderNewsSheet() {
    var ul = $('newsList');
    if (!ul) return;
    $('newsCities').textContent = newsCities.join(' · ');
    if (!newsItems.length) {
      ul.innerHTML = '<li class="nempty">Aucune info récente sur ce trajet.</li>';
      return;
    }
    ul.innerHTML = newsItems.map(function (it) {
      return '<li class="' + (it.a ? 'alert' : '') + '">' +
        '<a href="' + escHtml(it.l) + '" target="_blank" rel="noopener">' + (it.a ? '⚠ ' : '') + escHtml(it.t) + '</a>' +
        '<div class="nmeta"><span class="ncity">' + escHtml(it.c) + '</span>' +
        (it.s ? '<span>' + escHtml(it.s) + '</span>' : '') + (it.d ? '<span>' + fmtAgo(it.d) + '</span>' : '') + '</div></li>';
    }).join('');
  }
  function openNewsSheet() {
    newsSheetOpen = true;
    renderNewsSheet();
    $('newsSheet').classList.remove('hidden');
  }
  function closeNewsSheet() {
    newsSheetOpen = false;
    var s = $('newsSheet');
    if (s) s.classList.add('hidden');
  }
  function loadRouteNews(force) {
    if (!route || !dest) return;
    var key = dest.label + '|' + Math.round(route.total);
    if (!force && key === newsKey && Date.now() - newsAt < 5 * 60 * 1000) return;
    if (newsFetching) return;
    newsFetching = true;
    newsKey = key;
    var pts = [];
    [0.5, 0.75].forEach(function (f) {
      var p = routePointAt(route.total * f);
      if (p) pts.push(p.lat.toFixed(4) + ',' + p.lng.toFixed(4));
    });
    fetch(NEWS_URL + '?dest=' + encodeURIComponent(dest.label) + '&pts=' + encodeURIComponent(pts.join(';')))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        newsFetching = false;
        if (!j) return;
        var had = newsItems.length > 0;
        newsItems = j.items || [];
        newsCities = j.cities || [];
        newsAt = Date.now();
        var fresh = null;
        newsItems.forEach(function (it) {
          var id = it.l || it.t;
          if (it.a && !newsSeen[id]) { newsSeen[id] = 1; if (!fresh) fresh = it; }
        });
        updateNewsBtn();
        if (had && fresh) toast('📰 ' + fresh.c + ' : ' + fresh.t.slice(0, 90));
        if (newsSheetOpen) renderNewsSheet();
      })
      .catch(function () { newsFetching = false; });
  }

  // affichage permanent pendant la navigation : vitesse actuelle + radar devant sur l'itinéraire
  function updateRadarHud(traveled) {
    var chip = $('navSpeed');
    var kmh = (user.speed !== null && user.speed >= 1) ? Math.round(user.speed * 3.6) : null;
    var near = (radarOn && radars.length) ? nearestRadarAhead(traveled, radarWarnDist() + 250) : null;
    if (chip) {
      if (kmh === null) chip.classList.add('hidden');
      else {
        chip.classList.remove('hidden');
        $('navSpeedVal').textContent = String(kmh);
        chip.classList.toggle('over', !!(near && near.r[4] && kmh > near.r[4]));
      }
    }
    var meta = $('navMeta');
    if (near && meta) {
      var t = radarTypeOf(near.r);
      var info = (RADAR_ICONS[t.code] || '📷') + ' ' + (t.label.length > 20 ? 'Radar' : t.label) +
        (near.r[4] ? ' ' + near.r[4] + ' km/h' : '') + ' · dans ' + fmtDist(near.ahead);
      meta.innerHTML = escHtml(meta.textContent) + ' <span class="nrMeta">· ' + escHtml(info) + '</span>';
    }
  }

  // ---------- mode résilient : GPS perdu, hors ligne, relais entre téléphones, messages ----------
  var LAST_POS_KEY = 'opentrafic.lastpos.v1';
  var OUTBOX_KEY = 'opentrafic.relay.out.v1';
  var SEEN_KEY = 'opentrafic.relay.seen.v1';
  var CURSOR_KEY = 'opentrafic.relay.cursor.v1';
  var MESH_KEY = 'opentrafic.mesh.reports.v1';
  var MSG_KEY = 'opentrafic.messages.v1';
  var LOCAL_MSG_KEY = 'opentrafic.messages.local.v1';
  var MSGH_KEY = 'opentrafic.messages.hidden.v1';
  var MSG_URL = 'https://opentrafic-apk-sejnqq.freebuff.site/api/messages';
  var MSG_REPORT_URL = MSG_URL + '/report';
  var RELAY_URL = 'https://opentrafic-apk-sejnqq.freebuff.site/api/relay';
  var RELAY_TTL = 6, RELAY_MAX_OUT = 30, MSG_RADIUS = 15000, MSG_TTL_MS = 24 * 3600000, TTL_REPORT_MS = 2 * 3600000;
  var posSource = 'none';     // 'gps' | 'manual' | 'last'
  var lastGpsAt = 0;          // heure de la dernière position GPS réelle
  var gpsLost = false;
  var pickMode = false;
  var outbox = [], seenIds = {}, relayCursor = 0;
  var meshReports = [], meshMsgs = [], msgsNear = [], localMsgs = [], msgHidden = {};
  var msgSheetOpen = false, relayOn = false, relayPeers = 0, relayBusy = false, meshDirty = false, msgDirty = false;
  var nodeId = deviceId.replace(/[^A-Za-z0-9]/g, '').slice(0, 10) || 'node';

  function loadJSON(key, def) {
    try { var v = JSON.parse(localStorage.getItem(key) || 'null'); return v == null ? def : v; } catch (e) { return def; }
  }
  function saveJSON(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) {} }

  function fmtShort(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + ' s';
    if (s < 3600) return Math.round(s / 60) + ' min';
    return Math.round(s / 3600) + ' h';
  }

  // ----- position de secours -----
  function saveLastPos(src) {
    if (!user.latlng) return;
    saveJSON(LAST_POS_KEY, { lat: user.latlng.lat, lng: user.latlng.lng, acc: user.accuracy || 0, ts: Date.now(), src: src });
  }
  function ensureUserMarker() {
    if (!userMarker) {
      userMarker = L.marker(user.latlng, { icon: userIcon, zIndexOffset: 1000 }).addTo(map);
      userWrap = userMarker.getElement().querySelector('.user-wrap');
      userArrow = userWrap.querySelector('.user-arrow');
      accuracyCircle = L.circle(user.latlng, {
        radius: user.accuracy, color: '#1e6bff', weight: 1,
        fillColor: '#1e6bff', fillOpacity: 0.08, interactive: false
      }).addTo(map);
    } else {
      userMarker.setLatLng(user.latlng);
      accuracyCircle.setLatLng(user.latlng).setRadius(user.accuracy);
    }
    updateUserIcon();
  }
  // au démarrage sans GPS : on repart de la dernière position connue (24 h max)
  function restoreLastPos() {
    var lp = loadJSON(LAST_POS_KEY, null);
    if (!lp || !isFinite(lp.lat) || !isFinite(lp.lng) || user.latlng) return;
    if (Date.now() - (lp.ts || 0) > 24 * 3600000) return;
    user.latlng = L.latLng(lp.lat, lp.lng);
    user.accuracy = Math.min(lp.acc || 0, 5000);
    posSource = lp.src === 'manual' ? 'manual' : 'last';
    gpsLost = true;
    ensureUserMarker();
    if (follow) map.setView(user.latlng, 16);
    refreshGpsStatus();
  }
  function refreshGpsStatus() {
    if (posSource === 'manual' && user.latlng) { setStatus('Position manuelle', 'est'); return; }
    if (posSource === 'last' && user.latlng) { setStatus('Dernière position connue', 'est'); return; }
    if (gpsLost && user.latlng) {
      if (lastGpsAt) setStatus('GPS perdu · il y a ' + fmtShort(Date.now() - lastGpsAt), 'err');
      else setStatus('Dernière position connue', 'est');
      return;
    }
    if (gpsLost) { setStatus('GPS indisponible · 📍 position manuelle', 'err'); }
  }
  // surveillance : le fournisseur GPS peut cesser d'envoyer des positions sans prévenir
  function gpsWatchdog() {
    if (posSource === 'gps' && lastGpsAt && Date.now() - lastGpsAt > 15000 && !gpsLost && !tunnelMode) {
      gpsLost = true;
      user.speed = null;
      pushOutboxToBle();
    }
    if (gpsLost && !tunnelMode) refreshGpsStatus();
    else if (posSource === 'manual' && !tunnelMode) refreshGpsStatus();
  }
  // position manuelle : touchez 📍 puis la carte (utile sans GPS ou pour corriger)
  function togglePickMode() {
    pickMode = !pickMode;
    $('posBtn').classList.toggle('active', pickMode);
    if (pickMode) toast('Touchez la carte pour placer votre position');
  }
  map.on('click', function (e) {
    if (!pickMode) return;
    pickMode = false;
    $('posBtn').classList.remove('active');
    user.latlng = e.latlng;
    user.accuracy = 0;
    user.speed = null;
    user.moving = false;
    posSource = 'manual';
    gpsLost = true;
    ensureUserMarker();
    saveLastPos('manual');
    refreshGpsStatus();
    if (navActive) updateNavigation(); else checkRadarsFree();
    toast('Position placée à la main');
  });

  // ----- file de relais (store-and-forward) -----
  function saveOutbox() { saveJSON(OUTBOX_KEY, outbox); }
  function saveSeen() { saveJSON(SEEN_KEY, seenIds); }
  function inOutbox(id) { return outbox.some(function (p) { return p.id === id; }); }
  function readdPacket(p) {
    if (!p || !p.id || inOutbox(p.id)) return;
    outbox.push(p);
    while (outbox.length > RELAY_MAX_OUT) outbox.shift();
    saveOutbox();
    pushOutboxToBle();
  }
  // paquet émis par ce téléphone : ajouté à la file et marqué comme vu
  function pushPacket(p) {
    if (!p || !p.id || seenIds[p.id]) return false;
    seenIds[p.id] = Date.now();
    readdPacket(p);
    saveSeen();
    pruneSeen();
    return true;
  }
  function clearPacket(id) {
    var before = outbox.length;
    outbox = outbox.filter(function (p) { return p.id !== id; });
    if (outbox.length !== before) { saveOutbox(); pushOutboxToBle(); refreshNetStatus(); }
  }
  function pruneSeen() {
    var keys = Object.keys(seenIds);
    if (keys.length <= 600) return;
    keys.sort(function (a, b) { return seenIds[a] - seenIds[b]; });
    keys.slice(0, keys.length - 400).forEach(function (k) { delete seenIds[k]; });
    saveSeen();
  }
  // format texte compact échangé entre téléphones (une ligne = un paquet)
  function packetLine(p) {
    var b = p.b || {};
    var o = b.o || '';
    if (p.k === 'report') return 'R;' + p.id + ';' + b.type + ';' + (+b.lat).toFixed(5) + ';' + (+b.lng).toFixed(5) + ';' + b.ts + ';' + b.ttl + ';' + o;
    if (p.k === 'msg') return 'M;' + p.id + ';' + (+b.lat).toFixed(5) + ';' + (+b.lng).toFixed(5) + ';' + b.ts + ';' + b.ttl + ';' + o + ';' + String(b.t).replace(/[;\r\n]/g, ',');
    return 'P;' + p.id + ';' + b.m + ';' + b.ts + ';' + b.ttl + ';' + o;
  }
  function parsePacketLine(line) {
    var f = String(line || '').split(';');
    var k = ({ R: 'report', M: 'msg', P: 'mrep' })[f[0]];
    if (!k) return null;
    if (k === 'report' && f.length >= 8) {
      var r = { id: f[1], k: k, b: { type: f[2], lat: +f[3], lng: +f[4], ts: +f[5], ttl: +f[6], o: f[7] } };
      if (!r.id || !TYPES[r.b.type] || !validLatLng(r.b.lat, r.b.lng) || !isFinite(r.b.ts)) return null;
      return r;
    }
    if (k === 'msg' && f.length >= 8) {
      var m = { id: f[1], k: k, b: { lat: +f[2], lng: +f[3], ts: +f[4], ttl: +f[5], o: f[6], t: f.slice(7).join(';') } };
      if (!m.id || !validLatLng(m.b.lat, m.b.lng) || !isFinite(m.b.ts)) return null;
      return m;
    }
    if (k === 'mrep' && f.length >= 6 && f[2]) return { id: f[1], k: k, b: { m: f[2], ts: +f[3], ttl: +f[4], o: f[5] } };
    return null;
  }
  function pushOutboxToBle() {
    try {
      if (!window.Android || typeof Android.relaySetOutbox !== 'function') return;
      Android.relaySetOutbox(outbox.slice(0, 12).map(packetLine).join('\n'));
    } catch (e) {}
  }
  function updateRelayBtn() {
    var b = $('relayBtn');
    if (!b) return;
    b.classList.toggle('active', relayOn);
    b.textContent = relayOn ? '📡' : '🔗';
    b.title = relayOn ? 'Relais entre téléphones actif' + (relayPeers ? ' · ' + relayPeers + ' à proximité' : '') : 'Relais entre téléphones (Bluetooth)';
    b.setAttribute('aria-label', b.title);
  }
  var netDown = false, netKind = '';   // '' | 'offline' | 'net' | 'server'
  // une erreur HTTP prouve que le réseau du téléphone fonctionne : ce n'est pas « hors ligne »
  function httpError(status, msg) {
    var e = new Error(msg || ('HTTP ' + status));
    e.http = true;
    return e;
  }
  var netRetryTimer = null;
  // hors ligne ou serveur indisponible : nouvel essai toutes les 8 s (en plus du cycle de 20 s et de « online »)
  function scheduleNetRetry() {
    if (netRetryTimer) return;
    netRetryTimer = setTimeout(function () {
      netRetryTimer = null;
      if (!netDown && navigator.onLine !== false) return;
      pingServer(true);
      relaySync();
      syncReports();
      refreshMessages();
    }, 8000);
  }
  function netFail(kind) {
    if (netDown && netKind === kind) return;
    netDown = true;
    netKind = kind;
    refreshNetStatus();
    scheduleNetRetry();
  }
  // seul un échec réseau (pas une réponse HTTP du serveur) est une coupure du téléphone
  function markFail(err) {
    if (err && err.http) netFail('server');
    else if (navigator.onLine === false) netFail('offline');
    else netFail('net');
  }
  function markNet(ok) {
    if (ok) { if (netDown) { netDown = false; netKind = ''; refreshNetStatus(); } }
    else netFail(navigator.onLine === false ? 'offline' : 'net');
  }
  function refreshNetStatus() {
    var el = $('netStatus');
    if (!el) return;
    if (navigator.onLine !== false && !netDown) { el.classList.add('hidden'); return; }
    var kind = netKind || (navigator.onLine === false ? 'offline' : 'net');
    var head = kind === 'server' ? 'Serveur OpenTrafic indisponible — nouvel essai automatique'
      : (kind === 'offline' ? 'Mode résilient — hors ligne' : 'Mode résilient — réseau injoignable');
    el.textContent = head + (relayOn ? ' · relais actif' : '') +
      (outbox.length ? ' · ' + outbox.length + ' élément(s) en attente' : ' : signalements et messages gardés');
    el.classList.remove('hidden');
  }
  function toggleRelay() {
    var bridge = window.Android;
    if (!bridge || typeof bridge.relayStart !== 'function') {
      toast('Relais entre téléphones : dans l’appli Android. Ici, tout part vers le serveur dès que le réseau revient.');
      return;
    }
    try {
      if (!relayOn) bridge.relayStart(); else bridge.relayStop();
    } catch (e) { toast('Relais indisponible sur ce téléphone'); }
  }
  window.otRelayStatus = function (json) {
    try {
      var st = typeof json === 'string' ? JSON.parse(json) : json;
      if (!st) return;
      if (typeof st.on === 'boolean') relayOn = st.on;
      if (typeof st.peers === 'number') relayPeers = st.peers;
      updateRelayBtn();
      refreshNetStatus();
      if (typeof st.msg === 'string' && st.msg) toast(st.msg);
    } catch (e) {}
  };
  // paquets reçus d'un téléphone voisin (pont Android BLE) : une ligne = un paquet
  window.otRelayIn = function (text) {
    if (!text) return;
    var list = String(text).split('\n').map(parsePacketLine).filter(Boolean);
    if (list.length) { applyRelayPackets(list); refreshNetStatus(); }
  };
  function applyRelayPackets(list) {
    if (!Array.isArray(list) || !list.length) return 0;
    var applied = 0;
    list.forEach(function (p) {
      if (!p || !p.id || !p.k || !p.b || seenIds[p.id]) return;
      seenIds[p.id] = Date.now();
      var ttl = Math.max(0, Math.min(RELAY_TTL, parseInt(p.b.ttl, 10) || 0));
      var b = p.b;
      if (p.k === 'report') {
        if (!TYPES[b.type] || !validLatLng(+b.lat, +b.lng) || !isFinite(+b.ts) || Date.now() - b.ts > TTL_REPORT_MS + 600000) return;
        meshReports.push({ id: p.id, type: b.type, lat: +b.lat, lng: +b.lng, ts: +b.ts, remote: true, mesh: true });
        saveJSON(MESH_KEY, meshReports);
        applied++; meshDirty = true;
      } else if (p.k === 'msg') {
        var text = String(b.t || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160);
        if (text.length < 2 || !validLatLng(+b.lat, +b.lng) || !isFinite(+b.ts) || Date.now() - b.ts > MSG_TTL_MS + 600000) return;
        meshMsgs.push({ id: p.id, t: text, lat: +b.lat, lng: +b.lng, ts: +b.ts, mesh: true });
        saveJSON(MSG_KEY, meshMsgs);
        applied++; msgDirty = true;
      } else if (p.k === 'mrep') {
        msgHidden[b.m] = 1; saveJSON(MSGH_KEY, msgHidden);
        meshMsgs = meshMsgs.filter(function (m) { return m.id !== b.m; });
        localMsgs = localMsgs.filter(function (m) { return m.id !== b.m; });
        saveJSON(MSG_KEY, meshMsgs); saveJSON(LOCAL_MSG_KEY, localMsgs);
        applied++; msgDirty = true;
      }
      // le paquet continue son voyage (relais) s'il peut encore avancer (jamais nos propres paquets)
      if (ttl > 0 && !inOutbox(p.id) && b.o !== nodeId) {
        outbox.push({ id: p.id, k: p.k, b: Object.assign({}, b, { ttl: ttl - 1 }) });
      }
    });
    while (outbox.length > RELAY_MAX_OUT) outbox.shift();
    saveOutbox(); saveSeen(); pushOutboxToBle();
    if (meshDirty) { meshDirty = false; renderReports(); }
    if (msgDirty) { msgDirty = false; if (msgSheetOpen) renderChat(); updateMsgBadge(); }
    pruneSeen();
    refreshNetStatus();
    return applied;
  }
  // dépôt des paquets au serveur (relais par Internet) et récupération des nouveaux
  function relaySync() {
    if (relayBusy || navigator.onLine === false) return;
    relayBusy = true;
    var sent = outbox.slice(0, 20).map(function (p) { return { id: p.id, k: p.k, b: p.b }; });
    fetch(RELAY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-opentrafic': '1' },
      body: JSON.stringify({ cursor: relayCursor, packets: sent, deviceId: deviceId })
    }).then(function (r) { if (!r.ok) throw httpError(r.status); return r.json(); })
      .then(function (j) {
        relayBusy = false;
        if (!j) return;
        var sentIds = {};
        sent.forEach(function (p) { sentIds[p.id] = 1; });
        var before = outbox.length;
        outbox = outbox.filter(function (p) { return !sentIds[p.id]; });
        if (outbox.length !== before) { saveOutbox(); pushOutboxToBle(); }
        if (j.cursor) { relayCursor = j.cursor; saveJSON(CURSOR_KEY, relayCursor); }
        if (j.packets && j.packets.length) applyRelayPackets(j.packets);
        markNet(true);
        refreshNetStatus();
      })
      .catch(function (err) { relayBusy = false; markFail(err); });
  }

  // ----- messages entre utilisateurs à proximité -----
  function msgVisible(m) { return !!(validMsg(m) && !msgHidden[m.id] && Date.now() - m.ts < MSG_TTL_MS + 600000); }
  function allMessages() {
    var out = [], have = {};
    localMsgs.concat(meshMsgs, msgsNear).forEach(function (m) {
      if (!msgVisible(m) || have[m.id]) return;
      out.push(m); have[m.id] = 1;
    });
    out.sort(function (a, b) { return b.ts - a.ts; });
    return out.slice(0, 40);
  }
  function updateMsgBadge() {
    var el = $('msgCount');
    if (el) el.textContent = String(allMessages().length);
  }
  function refreshMessages() {
    if (!user.latlng || navigator.onLine === false || document.hidden) return;
    fetch(MSG_URL + '?lat=' + user.latlng.lat.toFixed(5) + '&lng=' + user.latlng.lng.toFixed(5) + '&r=' + MSG_RADIUS, { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw httpError(r.status); return r.json(); })
      .then(function (j) {
        msgsNear = ((j && j.messages) || []).filter(validMsg);
        // un message local déjà arrivé au serveur (envoi différé ou relais) n'est plus « en attente »
        var have = {};
        msgsNear.forEach(function (m) { have[m.id] = 1; });
        var before = localMsgs.length;
        localMsgs = localMsgs.filter(function (m) { return !have[m.id]; });
        if (localMsgs.length !== before) saveJSON(LOCAL_MSG_KEY, localMsgs);
        if (msgSheetOpen) renderChat();
        updateMsgBadge();
        markNet(true);
      }).catch(function (err) { markFail(err); });
  }
  function renderChat() {
    var ul = $('chatList');
    if (!ul) return;
    var list = allMessages();
    if (!list.length) {
      ul.innerHTML = '<li class="nempty">' + (navigator.onLine === false
        ? 'Hors ligne : les messages déjà reçus restent visibles.'
        : 'Aucun message à proximité. Soyez le premier à écrire.') + '</li>';
      return;
    }
    ul.innerHTML = '';
    list.forEach(function (m) {
      var li = document.createElement('li');
      if (m.pending) li.className = 'pending';
      var txt = document.createElement('div'); txt.className = 'mtxt'; txt.textContent = m.t;
      var meta = document.createElement('div'); meta.className = 'nmeta';
      var dist = (user.latlng && isFinite(m.lat)) ? ' · ' + fmtDist(distM(user.latlng, { lat: m.lat, lng: m.lng })) : '';
      var srcTxt = m.pending ? 'en attente d’envoi' : (m.mesh ? 'reçu par relais' : '');
      meta.textContent = fmtAgo(m.ts) + dist + (srcTxt ? ' · ' + srcTxt : '');
      var rep = document.createElement('button');
      rep.className = 'mrep';
      if (m.pending && m.mine) {
        // message pas encore parti : on peut le supprimer au lieu de le signaler
        rep.textContent = '✕';
        rep.title = 'Supprimer ce message (pas encore envoyé)';
        rep.setAttribute('aria-label', 'Supprimer ce message');
        rep.addEventListener('click', function () { cancelMessage(m.id); });
      } else {
        rep.textContent = '🚩'; rep.title = 'Signaler ce message';
        rep.setAttribute('aria-label', 'Signaler ce message');
        rep.addEventListener('click', function () { reportMessage(m.id); });
      }
      li.appendChild(txt); li.appendChild(meta); li.appendChild(rep);
      ul.appendChild(li);
    });
  }
  function openChat() {
    msgSheetOpen = true;
    renderChat();
    $('chatSheet').classList.remove('hidden');
    refreshMessages();
  }
  function closeChat() {
    msgSheetOpen = false;
    var s = $('chatSheet');
    if (s) s.classList.add('hidden');
  }
  function sendMessage() {
    var inp = $('chatInput');
    var text = inp.value.replace(/\s+/g, ' ').trim();
    if (text.length < 2) { toast('Écrivez un message'); return; }
    if (!user.latlng) { toast('Position indisponible — touchez 📍 pour placer votre position'); return; }
    text = text.slice(0, 160);
    inp.value = '';
    var id = 'ml' + deviceId.replace(/[^A-Za-z0-9]/g, '').slice(0, 6) + Date.now().toString(36);
    var lat = user.latlng.lat, lng = user.latlng.lng, ts = Date.now();
    var pkt = { id: id, k: 'msg', b: { t: text, lat: lat, lng: lng, ts: ts, ttl: RELAY_TTL, o: nodeId } };
    localMsgs.unshift({ id: id, t: text, lat: lat, lng: lng, ts: ts, pending: true, mine: true });
    saveJSON(LOCAL_MSG_KEY, localMsgs);
    renderChat(); updateMsgBadge();
    if (navigator.onLine === false) {
      pushPacket(pkt);
      toast('Hors ligne — message gardé, envoi au retour du réseau ou par relais');
      return;
    }
    fetch(MSG_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-opentrafic': '1' },
      body: JSON.stringify({ text: text, lat: lat, lng: lng, deviceId: deviceId })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw httpError(r.status, (j && j.error) || ('HTTP ' + r.status));
        return j;
      });
    }).then(function (j) {
      localMsgs = localMsgs.filter(function (m) { return m.id !== id; });
      if (j && j.message) msgsNear.unshift(j.message);
      saveJSON(LOCAL_MSG_KEY, localMsgs);
      renderChat(); updateMsgBadge();
      toast('Message envoyé');
    }).catch(function (err) {
      var msg = (err && err.message) || '';
      if (msg.indexOf('trop') >= 0 || msg.indexOf('court') >= 0) {
        localMsgs = localMsgs.filter(function (m) { return m.id !== id; });
        saveJSON(LOCAL_MSG_KEY, localMsgs);
        renderChat(); updateMsgBadge();
        toast('Message refusé : ' + msg);
        return;
      }
      pushPacket(pkt);
      toast('Message gardé — envoi différé');
    });
  }
  // supprime un message encore en attente d'envoi (jamais parti au serveur, ni par relais)
  function cancelMessage(id) {
    localMsgs = localMsgs.filter(function (m) { return !(m.id === id && m.pending); });
    saveJSON(LOCAL_MSG_KEY, localMsgs);
    outbox = outbox.filter(function (p) { return !(p.k === 'msg' && p.id === id); });
    saveOutbox(); pushOutboxToBle();
    renderChat(); updateMsgBadge(); refreshNetStatus();
    toast('Message supprimé — il n’a pas été envoyé');
  }
  // signaler un message : masqué tout de suite ici, puis envoyé (réseau, sinon file de relais)
  function reportMessage(id) {
    if (!id) return;
    msgHidden[id] = 1; saveJSON(MSGH_KEY, msgHidden);
    msgsNear = msgsNear.filter(function (m) { return m.id !== id; });
    meshMsgs = meshMsgs.filter(function (m) { return m.id !== id; });
    localMsgs = localMsgs.filter(function (m) { return m.id !== id; });
    saveJSON(MSG_KEY, meshMsgs); saveJSON(LOCAL_MSG_KEY, localMsgs);
    outbox = outbox.filter(function (p) { return !(p.k === 'msg' && p.id === id); }); saveOutbox(); pushOutboxToBle();
    renderChat(); updateMsgBadge(); refreshNetStatus();
    var pkt = { id: 'mr' + deviceId.replace(/[^A-Za-z0-9]/g, '').slice(0, 6) + Date.now().toString(36), k: 'mrep', b: { m: id, ts: Date.now(), ttl: RELAY_TTL, o: nodeId } };
    if (navigator.onLine === false) {
      pushPacket(pkt);
      toast('Message signalé et masqué — envoi différé (réseau ou relais)');
      return;
    }
    fetch(MSG_REPORT_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-opentrafic': '1' },
      body: JSON.stringify({ id: id, reason: 'utilisateur' })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw httpError(r.status, (j && j.error) || ('HTTP ' + r.status));
        return j;
      });
    }).then(function (j) {
      toast(j && j.hidden ? 'Message signalé et masqué' : 'Message signalé');
      pushPacket(pkt);
    }).catch(function () {
      pushPacket(pkt);
      toast('Message signalé et masqué — envoi différé');
    });
  }

  function loadResilient() {
    outbox = loadJSON(OUTBOX_KEY, []); if (!Array.isArray(outbox)) outbox = [];
    seenIds = loadJSON(SEEN_KEY, {}) || {};
    relayCursor = loadJSON(CURSOR_KEY, 0) || 0;
    meshReports = (loadJSON(MESH_KEY, []) || []).filter(function (r) { return validReport(r) && Date.now() - r.ts < TTL_REPORT_MS + 600000; });
    meshMsgs = (loadJSON(MSG_KEY, []) || []).filter(msgVisible);
    localMsgs = loadJSON(LOCAL_MSG_KEY, []) || [];
    if (!Array.isArray(localMsgs)) localMsgs = [];
    localMsgs = localMsgs.filter(msgVisible);
    msgHidden = loadJSON(MSGH_KEY, {}) || {};
    // un signalement encore en attente doit aussi voyager par le relais
    reports.forEach(function (r) {
      if (r.pending && r.pid && !inOutbox(r.pid)) readdPacket({ id: r.pid, k: 'report', b: { type: r.type, lat: r.lat, lng: r.lng, ts: r.ts, ttl: RELAY_TTL, o: nodeId } });
    });
  }
  // signalements visibles = reçus du serveur + reçus par relais
  function mergedReports() {
    var out = reports.slice(), have = {};
    out.forEach(function (r) { have[r.id] = 1; if (r.pid) have[r.pid] = 1; });
    meshReports.forEach(function (r) {
      if (have[r.id] || hiddenRemote[r.id] || !validReport(r)) return;
      if (Date.now() - r.ts > TTL_REPORT_MS + 600000) return;
      out.push(r); have[r.id] = 1;
    });
    return out;
  }

  // ---------- géolocalisation réelle ----------
  function onPosition(pos) {
    var c = pos.coords;
    var now = Date.now();
    // position périmée (cache du fournisseur GPS) : ignorée
    if (typeof pos.timestamp === 'number' && pos.timestamp > 0 && now - pos.timestamp > TUNNEL_STALE_MS) return;
    var cur = L.latLng(c.latitude, c.longitude);
    // en mode tunnel, une position identique à celle d'entrée est un cache figé : on reste en mode tunnel
    if (tunnelMode && tunnelEntry && distM(tunnelEntry, cur) < TUNNEL_SAME_M) return;
    if (tunnelMode) {
      // vrai retour du GPS : recalage sur la position réelle, puis courte grâce avant tout recalcul
      tunnelMode = false;
      tunnelInfo = null;
      rerouteGraceUntil = now + TUNNEL_GRACE_MS;
      offSince = 0;
    }
    lastFixAt = now;
    user.latlng = cur;
    user.accuracy = c.accuracy || 0;

    // direction : cap GPS seulement en roulant (>= ~3 km/h), sinon point simple
    var speed = (typeof c.speed === 'number' && isFinite(c.speed) && c.speed >= 0) ? c.speed : null;
    var hd = (typeof c.heading === 'number' && isFinite(c.heading)) ? c.heading : null;
    var moved = lastFix ? distM(lastFix.latlng, cur) : 0;
    var dt = lastFix ? (now - lastFix.t) / 1000 : 0;
    var calcSpeed = (lastFix && dt > 0.5 && dt < 30) ? moved / dt : null;
    var moving = false;
    if (speed !== null) {
      moving = speed >= MOVE_SPEED;
    } else if (calcSpeed !== null) {
      moving = calcSpeed >= MOVE_SPEED;
    }
    user.speed = speed !== null ? speed : calcSpeed;
    pushSpeed(user.speed);
    if (moving) {
      // cap GPS fiable seulement à partir de ~5 km/h ; en dessous, cap calculé depuis le déplacement
      var hdOk = (hd !== null && speed !== null && speed >= 1.4) ? hd : null;
      if (hdOk === null && lastFix && moved >= 3) hdOk = bearingDeg(lastFix.latlng, cur);
      if (hdOk !== null) {
        // lissage léger : la flèche ne saute pas sur un cap GPS bruité
        user.heading = (user.heading === null) ? hdOk : (user.heading + angleDelta(user.heading, hdOk) * 0.75 + 360) % 360;
      }
    }
    user.moving = moving && user.heading !== null;
    // immobile avec une variation GPS minuscule : on ne bouge pas la flèche (elle tremblote sinon)
    var tinyMove = !!lastFix && !moving && moved < 1.5 && user.accuracy >= 3;
    lastFix = { latlng: cur, t: now };

    if (!userMarker) {
      userMarker = L.marker(user.latlng, { icon: userIcon, zIndexOffset: 1000 }).addTo(map);
      userWrap = userMarker.getElement().querySelector('.user-wrap');
      userArrow = userWrap.querySelector('.user-arrow');
      accuracyCircle = L.circle(user.latlng, {
        radius: user.accuracy, color: '#1e6bff', weight: 1,
        fillColor: '#1e6bff', fillOpacity: 0.08, interactive: false
      }).addTo(map);
    } else if (!tinyMove) {
      userMarker.setLatLng(user.latlng);
      accuracyCircle.setLatLng(user.latlng).setRadius(user.accuracy);
    }
    updateUserIcon();
    if (follow) {
      if ((user.moving || navActive) && user.heading !== null) headingUp = true;
      if (headingUp && user.heading !== null) setMapHeading(user.heading);
    }
    statusAction = '';
    setStatus('GPS actif · ±' + Math.round(user.accuracy) + ' m', 'ok');
    gpsLost = false;
    posSource = 'gps';
    lastGpsAt = now;
    saveLastPos('gps');

    if (!firstFix) {
      firstFix = true;
      if (follow && !navActive) map.setView(user.latlng, 16);
    }
    // carte tournée (cap en haut) : la flèche reste pile au centre de l'écran, sans glissement
    if (follow && !tinyMove && (navActive || user.accuracy < 250)) map.panTo(user.latlng, { animate: !headingUp });
    if (follow) autoZoom();
    if (navActive) updateNavigation();
    else checkRadarsFree();
    pingServer(false);
  }

  function onPositionError(err) {
    if (err && err.code === 1) {
      tunnelMode = false;
      statusAction = 'permission';
      setStatus('Localisation refusée — touchez pour autoriser', 'err');
    } else if (tunnelMode) {
      // perte de signal ou erreur transitoire du fournisseur GPS (fréquente en tunnel) : on garde l'estimation
      statusAction = '';
      setStatus(tunnelStatusText(), 'tunnel');
    } else if (err && err.code === 2) {
      statusAction = 'gps';
      gpsLost = true;
      if (user.latlng) refreshGpsStatus();
      else setStatus('GPS désactivé — touchez pour activer', 'err');
    } else {
      statusAction = '';
      gpsLost = true;
      if (user.latlng) refreshGpsStatus();
      else setStatus('Recherche GPS…', '');
    }
  }

  var watchId = null;
  var statusAction = '';

  function startLocationWatch() {
    if (!navigator.geolocation) {
      setStatus('Géolocalisation non supportée', 'err');
      return;
    }
    if (watchId !== null) {
      try { navigator.geolocation.clearWatch(watchId); } catch (e) {}
    }
    watchId = navigator.geolocation.watchPosition(onPosition, onPositionError, {
      enableHighAccuracy: true, maximumAge: 2000, timeout: 20000
    });
  }
  restoreLastPos();
  startLocationWatch();

  map.on('dragstart', function () {
    if (follow) {
      follow = false;
      headingUp = false;
      updateMapRotation();
      updateFollowBtn();
    }
  });
  $('followBtn').addEventListener('click', function () {
    follow = !follow;
    updateFollowBtn();
    if (!follow) {
      headingUp = false;
      updateMapRotation();
    } else {
      if (user.heading !== null && (user.moving || navActive)) headingUp = true;
      updateMapRotation();
      if (user.latlng) map.setView(user.latlng, Math.max(map.getZoom(), 16));
    }
  });
  function updateFollowBtn() {
    $('followBtn').classList.toggle('active', follow);
  }
  updateFollowBtn();

  // toucher l'état GPS ouvre les réglages Android (pont "Android" fourni par l'appli)
  $('gpsStatus').addEventListener('click', function () {
    if (!statusAction) return;
    var bridge = window.Android;
    if (bridge && statusAction === 'gps' && typeof bridge.openLocationSettings === 'function') {
      bridge.openLocationSettings();
    } else if (bridge && statusAction === 'permission' && typeof bridge.requestLocationPermission === 'function') {
      bridge.requestLocationPermission();
    } else { toast(statusAction === 'gps' ? 'Activez la localisation dans les réglages du téléphone' : 'Autorisez la localisation pour cette application'); }
  });

  // état du réseau : hors ligne, on continue avec les données locales (file résiliente + relais)
  function updateNetworkUI() { refreshNetStatus(); }
  window.addEventListener('online', function () {
    markNet(true);
    updateNetworkUI();
    toast('Réseau revenu — envoi des éléments en attente');
    pingServer(true);
    syncReports();
    relaySync();
    refreshMessages();
  });
  window.addEventListener('offline', function () {
    markNet(false);
    updateNetworkUI();
    toast('Mode résilient — hors ligne : signalements et messages gardés');
  });
  updateNetworkUI();

  // ---------- signalements ----------
  var reports = [];
  var reportMarkers = {};
  var hiddenRemote = {};
  var syncing = false;

  try { hiddenRemote = JSON.parse(localStorage.getItem(HIDDEN_KEY) || '{}') || {}; } catch (e) { hiddenRemote = {}; }
  function saveHidden() {
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(hiddenRemote)); } catch (e) {}
  }

  function loadReports() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      reports = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(reports)) reports = [];
    } catch (e) { reports = []; }
  }
  function saveReports() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(reports)); } catch (e) {}
  }

  // provenance de la position d'un signalement : 'gps' | 'last' | 'manual' | 'tunnel'
  function posSourceForReport() {
    if (tunnelMode) return 'tunnel';
    if (posSource === 'gps') return 'gps';
    if (posSource === 'manual') return 'manual';
    return 'last';
  }

  function apiPost(rep) {
    return fetch(API, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-opentrafic': '1' },
      body: JSON.stringify({
        type: rep.type, lat: rep.lat, lng: rep.lng, id: rep.pid || undefined,
        posSrc: rep.src || posSourceForReport(),
        deviceId: deviceId, sessionId: sessionId, version: APP_VERSION, platform: PLATFORM
      })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw httpError(r.status, (j && j.error) || ('HTTP ' + r.status));
        return j;
      });
    });
  }

  function apiGet() {
    return fetch(API, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw httpError(r.status);
      return r.json();
    });
  }

  // envoie les signalements en attente, un par un
  function flushPending() {
    var pending = reports.filter(function (r) { return r.pending; });
    return pending.reduce(function (chain, rep) {
              return chain.then(function () {
          // si l'utilisateur a annulé entre-temps, on n'envoie pas
          var stillPending = reports.some(function (r) { return r.id === rep.id && r.pending; });
          if (!stillPending) return;
          return apiPost(rep).then(function (res) {
          if (rep.pid) clearPacket(rep.pid);
          reports = reports.filter(function (r) { return r.id !== rep.id; });
          if (res && res.report) {
            reports.push({ id: res.report.id, type: res.report.type, lat: res.report.lat, lng: res.report.lng, ts: res.report.ts, remote: true });
          }
          saveReports();
          renderReports();
        }).catch(function () {
          // réseau indisponible ou serveur en erreur : le signalement reste en attente
          // et sera réessayé au prochain passage du réseau (même longtemps après),
          // et voyage aussi par le relais (autre téléphone ou file serveur).
          if (rep.pid) readdPacket({ id: rep.pid, k: 'report', b: { type: rep.type, lat: rep.lat, lng: rep.lng, ts: rep.ts, ttl: RELAY_TTL, o: nodeId } });
        });
      });
    }, Promise.resolve());
  }

  function syncReports() {
    if (syncing || document.hidden) return;
    if (navigator.onLine === false) return;
    syncing = true;
    flushPending()
      .then(apiGet)
      .then(function (data) {
        var list = (data && data.reports) || [];
        var pending = reports.filter(function (r) { return r.pending; });
        var remote = list.filter(function (r) { return !hiddenRemote[r.id] && validReport(r); }).map(function (r) {
          return { id: r.id, type: r.type, lat: r.lat, lng: r.lng, ts: r.ts, remote: true };
        });
        reports = pending.concat(remote);
        saveReports();
        renderReports();
        markNet(true);
      })
      .catch(function (err) { /* hors ligne : on garde le cache local */ markFail(err); })
      .then(function () { syncing = false; });
  }

  function renderReports() {
    reportLayer.clearLayers();
    reportMarkers = {};
    var view = mergedReports();
    view.forEach(function (r) {
      var t = TYPES[r.type] || TYPES.danger;
      var m = L.marker([r.lat, r.lng], {
        icon: L.divIcon({
          className: '',
          html: '<div class="pin" style="--c:' + t.color + '">' + t.icon + '</div>',
          iconSize: [36, 36], iconAnchor: [18, 18]
        })
      }).addTo(reportLayer);
      m.bindPopup(popupHtml(r, t));
      m.on('popupopen', function (ev) {
        var btn = ev.popup.getElement().querySelector('button.delPop');
        if (btn) btn.addEventListener('click', function () {
          if (r.pending) cancelReport(r.id); else deleteReport(r.id);
        });
      });
      reportMarkers[r.id] = m;
    });
    $('reportCount').textContent = String(view.length);
    renderReportList();
    var anyPending = view.some(function (r) { return r.pending; });
    $('cancelPending').classList.toggle('hidden', !anyPending);
  }

  function popupHtml(r, t) {
    return '<b>' + t.icon + ' ' + t.label + '</b><br>' +
      new Date(r.ts).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) +
      '<br>' + r.lat.toFixed(5) + ', ' + r.lng.toFixed(5) + (r.est ? ' <i>(position estimée)</i>' : '') + (r.mesh ? ' <i>(reçu par relais)</i>' : '') +
      '<br><button class="delPop" data-id="' + r.id + '">' + (r.pending ? 'Annuler l’envoi' : 'Masquer sur ce téléphone') + '</button>';
  }

  function renderReportList() {
    var ul = $('reportList');
    ul.innerHTML = '';
    var view = mergedReports();
    if (!view.length) {
      var li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'Aucun signalement.';
      ul.appendChild(li);
      return;
    }
    view.slice().sort(function (a, b) { return b.ts - a.ts; }).forEach(function (r) {
      var t = TYPES[r.type] || TYPES.danger;
      var li = document.createElement('li');
      var ico = document.createElement('span'); ico.className = 'ico'; ico.textContent = t.icon;
      var meta = document.createElement('div'); meta.className = 'meta';
      var b = document.createElement('b'); b.textContent = t.label;
      meta.appendChild(b);
      meta.appendChild(document.createTextNode(
        new Date(r.ts).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) +
        ' · ' + r.lat.toFixed(4) + ', ' + r.lng.toFixed(4) +
        (r.pending ? ' · en attente d’envoi' : (r.mesh ? ' · reçu par relais' : ' · partagé')) + (r.est ? ' · position estimée' : '')));
      var del = document.createElement('button'); del.className = 'del';
      del.textContent = r.pending ? 'Annuler l’envoi' : 'Masquer sur ce téléphone';
      del.addEventListener('click', function () {
        if (r.pending) cancelReport(r.id); else deleteReport(r.id);
      });
      li.appendChild(ico); li.appendChild(meta); li.appendChild(del);
      ul.appendChild(li);
    });
  }

  function addReport(type) {
    if (!TYPES[type]) return;
    if (!user.latlng) { toast('Position indisponible — touchez 📍 pour placer votre position'); return; }
    var last = reports[reports.length - 1];
    if (last && last.type === type && Date.now() - last.ts < 15000 &&
        haversine(L.latLng(last.lat, last.lng), user.latlng) < 30) {
      toast('Signalement déjà envoyé');
      return;
    }
    var local = {
      id: 'l:' + Date.now() + Math.random().toString(36).slice(2, 6),
      pid: 'rp' + deviceId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) + Date.now().toString(36),
      type: type,
      lat: user.latlng.lat,
      lng: user.latlng.lng,
      ts: Date.now(),
      pending: true,
      src: posSourceForReport(),
      est: posSource !== 'gps' || gpsLost || tunnelMode
    };
    reports.push(local);
    saveReports();
    pushPacket({ id: local.pid, k: 'report', b: { type: type, lat: local.lat, lng: local.lng, ts: local.ts, ttl: RELAY_TTL, o: nodeId } });
    renderReports();
    toast(TYPES[type].icon + ' ' + TYPES[type].label + ' envoyé…');

    if (navigator.onLine === false) {
      toast(TYPES[type].icon + ' ' + TYPES[type].label + ' gardé (hors ligne) — envoi par le réseau ou le relais');
      return;
    }
    apiPost(local).then(function (res) {
      clearPacket(local.pid);
      reports = reports.filter(function (r) { return r.id !== local.id; });
      if (res && res.report) {
        reports.push({ id: res.report.id, type: res.report.type, lat: res.report.lat, lng: res.report.lng, ts: res.report.ts, remote: true });
      }
      saveReports();
      renderReports();
      toast(TYPES[type].icon + ' ' + TYPES[type].label + ' partagé');
    }).catch(function (err) {
      toast(navigator.onLine === false
        ? 'Hors ligne — signalement gardé, envoi par le réseau ou le relais'
        : 'Gardé sur ce téléphone — envoi différé');
    });
  }

  function deleteReport(id) {
    var shared = id.indexOf('l:') !== 0;
    if (shared) { hiddenRemote[id] = 1; saveHidden(); }
    reports = reports.filter(function (r) { return r.id !== id; });
    meshReports = meshReports.filter(function (r) { return r.id !== id; });
    saveJSON(MESH_KEY, meshReports);
    saveReports();
    renderReports();
    if (shared) toast('Signalement masqué sur ce téléphone — il reste visible pour les autres');
  }

  // supprime un signalement encore en attente d'envoi (jamais parti au serveur, ni par relais)
  function cancelReport(id) {
    var pids = [];
    reports.forEach(function (r) { if (r.id === id && r.pending && r.pid) pids.push(r.pid); });
    reports = reports.filter(function (r) { return !(r.id === id && r.pending); });
    saveReports();
    pids.forEach(function (pid) { clearPacket(pid); });
    renderReports();
    toast('Signalement supprimé — il n’a pas été envoyé');
  }

  function cancelAllPending() {
    var before = reports.length;
    var pids = [];
    reports.forEach(function (r) { if (r.pending && r.pid) pids.push(r.pid); });
    reports = reports.filter(function (r) { return !r.pending; });
    saveReports();
    pids.forEach(function (pid) { clearPacket(pid); });
    renderReports();
    if (reports.length < before) toast('Signalements en attente supprimés');
  }

  function hasPending() {
    return reports.some(function (r) { return r.pending; });
  }

  Array.prototype.forEach.call(document.querySelectorAll('.reportBtn'), function (btn) {
    btn.addEventListener('click', function () { addReport(btn.getAttribute('data-type')); });
  });
  $('listBtn').addEventListener('click', function () {
    $('sheet').classList.toggle('hidden');
  });
  $('closeSheet').addEventListener('click', function () { $('sheet').classList.add('hidden'); });
  $('cancelPending').addEventListener('click', function () {
    if (!hasPending()) return;
    if (window.confirm('Annuler tous les signalements en attente d’envoi ?')) cancelAllPending();
  });
  $('clearAll').addEventListener('click', function () {
    if (!reports.length) return;
    if (window.confirm('Effacer tous les signalements ?')) {
      reports = [];
      saveReports();
      renderReports();
    }
  });

  // ---------- recherche d'adresse (Nominatim) ----------
  var suggestions = $('suggestions');
  var searchTimer = null;

  function hideSuggestions() { suggestions.classList.add('hidden'); suggestions.innerHTML = ''; }

  // nom lisible d'un résultat Nominatim : un numéro seul (« 6 ») est remplacé par « 6 Rue Jane Goodall »
  function placeLabel(item) {
    var parts = String(item.display_name || '').split(',').map(function (p) { return p.trim(); }).filter(Boolean);
    var name = String(item.name || '').trim();
    if (!name || /^\d+[a-z]?$/i.test(name)) {
      if (parts.length >= 2) name = parts[0] + ' ' + parts[1];
      else name = name || parts[0] || '';
    }
    return name;
  }

  function doSearch() {
    var q = $('search').value.trim();
    if (q.length < 3) { toast('Saisissez au moins 3 caractères'); return; }
    suggestions.classList.remove('hidden');
    suggestions.innerHTML = '<li class="empty">Recherche…</li>';
    fetch(NOMINATIM + '/search?format=jsonv2&limit=5&accept-language=fr&q=' + encodeURIComponent(q))
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (list) {
        suggestions.innerHTML = '';
        if (!list.length) {
          suggestions.innerHTML = '<li class="empty">Aucun résultat</li>';
          return;
        }
        list.forEach(function (item) {
          var li = document.createElement('li');
          var name = placeLabel(item);
          li.appendChild(document.createTextNode(name));
          var small = document.createElement('small');
          small.textContent = item.display_name;
          li.appendChild(small);
          li.addEventListener('click', function () {
            chooseDestination(parseFloat(item.lat), parseFloat(item.lon), name);
            hideSuggestions();
          });
          suggestions.appendChild(li);
        });
      })
      .catch(function () {
        suggestions.innerHTML = '<li class="empty">Recherche indisponible (connexion ?)</li>';
      });
  }

  $('searchBtn').addEventListener('click', doSearch);
  $('search').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); doSearch(); }
  });
  $('search').addEventListener('input', function () {
    clearTimeout(searchTimer);
    var q = $('search').value.trim();
    if (q.length >= 3) searchTimer = setTimeout(doSearch, 600);
    else hideSuggestions();
  });

  // ---------- itinéraire (OSRM) ----------
  var dest = null;          // { latlng, label }
  var destMarker = null;
  var route = null;         // { latlngs, cum, total, dur, steps, cumSteps }
  var navActive = false;
  var arrived = false;
  var offSince = 0;
  var lastSpokenStep = -1;
  var routeSeq = 0;

  // mode tunnel : GPS perdu plus de 15 s pendant un trajet actif
  var TUNNEL_AFTER_MS = 15000;   // délai sans position avant de passer en mode tunnel
  var TUNNEL_STALE_MS = 5000;    // une position plus vieille que ça est périmée et ignorée
  var TUNNEL_SAME_M = 15;        // écart minimal avec l'entrée du tunnel pour accepter un vrai retour GPS
  var TUNNEL_GRACE_MS = 10000;   // après une sortie de tunnel : pas de recalcul pendant ce délai
  var REROUTE_OFF_M = 50;        // écart au tracé au-delà duquel on est hors itinéraire
  // mode tunnel toujours actif, comme Waze : pas de réglage utilisateur
  var tunnelMode = false;
  var lastFixAt = 0;
  var tunnelProgress = 0;        // distance parcourue sur l'itinéraire (m), estimée en mode tunnel
  var tunnelFactor = 1;          // calibrage du profil OSRM (ou vitesse fixe de secours)
  var tunnelEntry = null;        // position réelle à l'entrée du tunnel
  var tunnelLastTick = 0;
  var rerouteGraceUntil = 0;
  var recentSpeeds = [];         // dernières vitesses GPS valides (m/s)

  // tunnels OSM (Overpass) : longueur et sortie connues sur l'itinéraire
  var OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  var TUNNEL_QUERY_AHEAD = 12000; // fenêtre de recherche des tunnels devant la position (m)
  var TUNNEL_INSIDE_M = 35;       // écart au tracé d'une route OSM pour être « dans le tunnel » (m)
  var tunnelInfo = null;          // { exit, length } en mètres le long de l'itinéraire
  var tunnelQueryAt = 0;          // début de la dernière interrogation d'Overpass (0 = pas encore)

  // accéléromètre Android (pont « Android ») : voiture à l'arrêt pendant le mode tunnel
  var carStopped = false;         // dernier état reçu du capteur
  var carMotionAt = 0;            // heure du dernier état reçu
  function motionWatch(on) {
    try {
      if (!window.Android) return;
      if (on && Android.startMotionWatch) Android.startMotionWatch();
      else if (!on && Android.stopMotionWatch) Android.stopMotionWatch();
    } catch (e) {}
    if (!on) { carStopped = false; carMotionAt = 0; }
  }
  function carIsStopped() {
    // sans nouvelles du capteur depuis 6 s (version web, capteur absent) : on ne gèle pas
    return carStopped && Date.now() - carMotionAt < 6000;
  }
  function tunnelStatusText() {
    return carIsStopped() ? 'GPS perdu — arrêt détecté' : 'GPS perdu — position estimée';
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  window.otMotion = function (stopped) {
    carStopped = !!stopped;
    carMotionAt = Date.now();
    if (navActive && tunnelMode) updateNavigation();
  };
  function pushSpeed(s) {
    if (s === null || s === undefined || !isFinite(s) || s < 0.2 || s > 50) return;
    recentSpeeds.push(s);
    if (recentSpeeds.length > 5) recentSpeeds.shift();
  }
  function medianSpeed() {
    if (!recentSpeeds.length) return null;
    var a = recentSpeeds.slice().sort(function (x, y) { return x - y; });
    var m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  // projette une position sur le tracé : distance parcourue, point projeté, écart et cap
  function projectOnRoute(latlng) {
    var lats = route.latlngs, cum = route.cum;
    var best = { dist: 0, latlng: lats[0], off: Infinity, heading: null };
    var cosLat = Math.cos(latlng.lat * Math.PI / 180);
    for (var i = 0; i + 1 < lats.length; i++) {
      var a = lats[i], b = lats[i + 1];
      var ax = (a.lng - latlng.lng) * cosLat * 111320, ay = (a.lat - latlng.lat) * 110540;
      var bx = (b.lng - latlng.lng) * cosLat * 111320, by = (b.lat - latlng.lat) * 110540;
      var dx = bx - ax, dy = by - ay;
      var len2 = dx * dx + dy * dy;
      var t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      var px = ax + dx * t, py = ay + dy * t;
      var off = Math.sqrt(px * px + py * py);
      if (off < best.off) {
        best.off = off;
        best.dist = cum[i] + (cum[i + 1] - cum[i]) * t;
        best.latlng = L.latLng(a.lat + (b.lat - a.lat) * t, a.lng + (b.lng - a.lng) * t);
        best.heading = bearingDeg(a, b);
      }
    }
    return best;
  }

  // vitesse (m/s) du profil OSRM (distance/durée de chaque étape) à une distance donnée du trajet
  function profileSpeedAt(dist) {
    if (!route || !route.steps || !route.steps.length || route.total <= 0) return null;
    var lastCum = route.cumSteps[route.cumSteps.length - 1];
    if (!(lastCum > 0)) return null;
    var d = dist * route.total / lastCum; // nos mètres -> mètres OSRM
    var k = 0;
    while (k < route.cumSteps.length - 1 && d >= route.cumSteps[k]) k++;
    var s = route.steps[k];
    if (!s || !(s.duration > 0.2) || !(s.distance > 1)) return null;
    var v = s.distance / s.duration;
    return isFinite(v) ? clamp(v, 2.5, 33) : null;
  }

  // vitesse moyenne prévue sur les prochains mètres (anticipe les ralentissements : virages, sorties)
  function profileSpeedAhead(dist, ahead) {
    var v0 = profileSpeedAt(dist);
    if (v0 === null) return null;
    var horizon = Math.min(ahead || 200, Math.max(20, route.total - dist));
    var step = 10, t = 0, covered = 0;
    for (var x = 0; x < horizon; x += step) {
      var v = profileSpeedAt(dist + x);
      if (v === null) v = v0;
      var part = Math.min(step, horizon - x);
      t += part / v;
      covered += part;
    }
    return t > 0 ? covered / t : v0;
  }

  // point et cap à une distance donnée le long du tracé
  function locateOnRoute(dist) {
    var lats = route.latlngs, cum = route.cum;
    dist = Math.max(0, Math.min(dist, route.total));
    var lo = 0, hi = lats.length - 1;
    while (lo + 1 < hi) {
      var mid = (lo + hi) >> 1;
      if (cum[mid] <= dist) lo = mid; else hi = mid;
    }
    if (hi === lo) return { latlng: lats[lo], heading: null };
    var segLen = cum[hi] - cum[lo];
    var t = segLen > 0 ? (dist - cum[lo]) / segLen : 0;
    var a = lats[lo], b = lats[hi];
    return {
      latlng: L.latLng(a.lat + (b.lat - a.lat) * t, a.lng + (b.lng - a.lng) * t),
      heading: bearingDeg(a, b)
    };
  }

  // ---------- tunnels OSM (Overpass) ----------
  // cherche les tunnels (routes taguées tunnel) qui longent l'itinéraire devant la position
  function queryTunnelInfo(startProgress) {
    if (!route) return;
    // échantillons du tracé tous les 400 m, de startProgress - 200 m à startProgress + 12 km
    var from = Math.max(0, startProgress - 200);
    var to = Math.min(route.total, startProgress + TUNNEL_QUERY_AHEAD);
    var pts = '';
    for (var d = from; d <= to; d += 400) {
      var p = locateOnRoute(d).latlng;
      pts += ',' + p.lat.toFixed(5) + ',' + p.lng.toFixed(5);
    }
    if (!pts) return;
    tunnelQueryAt = Date.now();
    var q = '[out:json][timeout:8];way["highway"]["tunnel"]["tunnel"!="no"](around:350' + pts + ');out geom;';
    var seq = routeSeq;
    function tryFetch(i) {
      if (i >= OVERPASS.length) return;
      var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 12000) : null;
      fetch(OVERPASS[i], {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(q),
        signal: ctrl ? ctrl.signal : undefined
      })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (data) {
          if (timer) clearTimeout(timer);
          if (seq !== routeSeq || !route || !tunnelMode) return;
          var info = tunnelSpanFromOverpass(data, tunnelProgress);
          if (!info) return;
          tunnelInfo = info;
          // l'estimation ne dépasse jamais la sortie réelle du tunnel
          tunnelProgress = Math.min(tunnelProgress, info.exit);
          if (navActive) updateNavigation();
        })
        .catch(function () { if (timer) clearTimeout(timer); tryFetch(i + 1); });
    }
    tryFetch(0);
  }

  // distance (m) d'un point à une polyligne [{lat, lon}], projection locale plane
  function distToPolylineM(p, g, cosRef) {
    var best = Infinity;
    var px = p.lng * cosRef * 111320, py = p.lat * 110540;
    for (var k = 0; k + 1 < g.length; k++) {
      var ax = g[k].lon * cosRef * 111320, ay = g[k].lat * 110540;
      var bx = g[k + 1].lon * cosRef * 111320, by = g[k + 1].lat * 110540;
      var dx = bx - ax, dy = by - ay;
      var len2 = dx * dx + dy * dy;
      var t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
      var ex = ax + dx * t - px, ey = ay + dy * t - py;
      var d = Math.sqrt(ex * ex + ey * ey);
      if (d < best) best = d;
    }
    return best;
  }

  // partie de l'itinéraire couverte par un tunnel OSM : entrée, sortie et longueur (m le long du tracé)
  function tunnelSpanFromOverpass(data, atProgress) {
    if (!route || !data || !data.elements || !data.elements.length) return null;
    var lats = route.latlngs, cum = route.cum, n = lats.length;
    var inside = {};
    var cosRef = Math.cos(lats[n >> 1].lat * Math.PI / 180);
    for (var w = 0; w < data.elements.length; w++) {
      var el = data.elements[w];
      if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) continue;
      var g = el.geometry, minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
      for (var k = 0; k < g.length; k++) {
        if (g[k].lat < minLat) minLat = g[k].lat;
        if (g[k].lat > maxLat) maxLat = g[k].lat;
        if (g[k].lon < minLng) minLng = g[k].lon;
        if (g[k].lon > maxLng) maxLng = g[k].lon;
      }
      var mLat = 80 / 110540, mLng = 80 / (111320 * cosRef);
      minLat -= mLat; maxLat += mLat; minLng -= mLng; maxLng += mLng;
      for (var i = 0; i < n; i++) {
        if (inside[i]) continue;
        var p = lats[i];
        if (p.lat < minLat || p.lat > maxLat || p.lng < minLng || p.lng > maxLng) continue;
        if (distToPolylineM(p, g, cosRef) < TUNNEL_INSIDE_M) inside[i] = true;
      }
    }
    // blocs de sommets dans le tunnel, fusionnés si séparés par moins de 150 m (pont ou échangeur au-dessus)
    var merged = [];
    for (var a = 0; a < n; a++) {
      if (!inside[a]) continue;
      var last = merged[merged.length - 1];
      if (last && (a === last[last.length - 1] + 1 || cum[a] - cum[last[last.length - 1]] <= 150)) last.push(a);
      else merged.push([a]);
    }
    // bloc qui contient la position estimée, sinon le prochain devant (300 m max) ; un bloc derrière est ignoré
    var pick = null, near = Infinity;
    for (var m = 0; m < merged.length; m++) {
      var blk = merged[m], c0 = cum[blk[0]], c1 = cum[blk[blk.length - 1]];
      if (c1 < atProgress - 20) continue;
      var dd = atProgress < c0 ? c0 - atProgress : 0;
      if (dd < near) { near = dd; pick = blk; }
    }
    if (!pick || near > 300) return null;
    var first = pick[0], lastIdx = pick[pick.length - 1];
    var entry = first > 0 ? (cum[first - 1] + cum[first]) / 2 : 0;
    var exit = lastIdx < n - 1 ? (cum[lastIdx] + cum[lastIdx + 1]) / 2 : route.total;
    return { exit: exit, length: Math.max(0, exit - entry) };
  }

  // au retour au premier plan, le GPS a pu être suspendu : on remet le compteur à zéro
  // pour ne pas passer en mode tunnel à cause de l'arrière-plan
  function freshTunnelTimer() {
    if (lastFixAt) lastFixAt = Date.now();
  }

  function tunnelTick() {
    if (!navActive || !route || !user.latlng) {
      if (tunnelMode) {
        tunnelMode = false;
        tunnelInfo = null;
        setStatus('Recherche GPS…', '');
      }
      return;
    }
    var now = Date.now();
    // pas de mode tunnel sans un vrai GPS reçu pendant cette session : une position restaurée
    // (dernière position connue) ou placée à la main n'est jamais prolongée par estimation
    if (!lastFixAt || !lastGpsAt || posSource !== 'gps') return;
    if (now - lastFixAt < TUNNEL_AFTER_MS) return;
    if (!tunnelMode) {
      tunnelMode = true;
      tunnelEntry = user.latlng;
      tunnelProgress = projectOnRoute(user.latlng).dist;
      tunnelInfo = null;
      tunnelQueryAt = 0;
      // calibrage : vitesse réellement mesurée (médiane des 5 dernières) / vitesse du profil OSRM à l'entrée
      var med = medianSpeed();
      var vp = profileSpeedAt(tunnelProgress);
      if (vp !== null) {
        tunnelFactor = (med !== null && med >= 1.5) ? clamp(med / vp, 0.5, 1.5) : 1;
      } else {
        // pas de profil OSRM : vitesse fixe = médiane mesurée, sinon dernière vitesse, sinon moyenne du trajet
        var sp = med !== null ? med : ((user.speed !== null && user.speed >= 1) ? user.speed : (route.dur > 0 ? route.total / route.dur : 10));
        tunnelFactor = clamp(sp, 3, 33);
      }
      tunnelLastTick = now;
      // longueur et point de sortie du tunnel d'après OpenStreetMap
      queryTunnelInfo(tunnelProgress);
    }
    var dt = clamp((now - tunnelLastTick) / 1000, 0, 2);
    tunnelLastTick = now;
    var stopped = carIsStopped();
    if ($('gpsStatus').textContent !== tunnelStatusText()) setStatus(tunnelStatusText(), 'tunnel');
    if (!stopped) {
      var v = profileSpeedAhead(tunnelProgress, 200);
      v = clamp(v === null ? tunnelFactor : v * tunnelFactor, 2, 35);
      // estimation bornée à la sortie du tunnel quand elle est connue (OSM), sinon à la fin de l'itinéraire
      var cap = tunnelInfo ? tunnelInfo.exit : Math.max(0, route.total - 3);
      tunnelProgress = Math.min(tunnelProgress + v * dt, cap);
    }
    var loc = locateOnRoute(tunnelProgress);
    user.latlng = loc.latlng;
    user.moving = true;
    if (loc.heading !== null) user.heading = loc.heading;
    if (userMarker) {
      userMarker.setLatLng(loc.latlng);
      accuracyCircle.setLatLng(loc.latlng).setRadius(0);
    }
    updateUserIcon();
    if (follow) {
      map.panTo(loc.latlng, { animate: false });
      if (headingUp && loc.heading !== null) setMapHeading(loc.heading);
    }
    // tunnel pas encore identifié (Overpass indisponible ou lent) : nouvel essai toutes les 20 s
    if (!tunnelInfo && now - tunnelQueryAt > 20000) queryTunnelInfo(tunnelProgress);
    updateNavigation();
  }
  setInterval(tunnelTick, 1000);
  // navigation : distances et consignes mises à jour chaque seconde entre deux positions GPS
  setInterval(function () {
    if (navActive && !tunnelMode && route && user.latlng && document.visibilityState !== 'hidden') updateNavigation();
  }, 1000);

  // ---------- trafic estimé, itinéraires alternatifs et recalcul en direct ----------
  var TRAFFIC_URL = 'https://opentrafic-apk-sejnqq.freebuff.site/api/traffic';
  var METEO_URL = 'https://api.open-meteo.com/v1/forecast';
  var CRITERION_KEY = 'opentrafic.criterion.v1';
  var ROUTE_CRITERIA = { fast: { icon: '⏱', label: 'Rapide' }, short: { icon: '📏', label: 'Court' }, eco: { icon: '🌿', label: 'Éco' } };
  var criterion = 'fast';
  try { var savedCrit = localStorage.getItem(CRITERION_KEY); if (ROUTE_CRITERIA[savedCrit]) criterion = savedCrit; } catch (e) {}
  var REPORT_DELAY_S = { bouchon: 180, accident: 120, travaux: 60, danger: 45, police: 0 };
  var routeOptions = [];          // itinéraires évalués (calculés depuis le départ ou la position actuelle)
  var routeOpt = null;            // option de l'itinéraire en cours
  var weatherInfo = { key: '', at: 0, factor: 1, label: '' };
  var fleetCells = [];            // vitesses des autres téléphones + capteurs routiers DIR (heure actuelle)
  var fleetFuture = [];           // mêmes mesures pour l'heure d'arrivée prévue (prévision)
  var navDrive = { from: -1, t0: 0, factor: 1, samples: 0 };   // écart temps réel / temps prévu OSRM
  var altCheckAt = 0, altBusy = false, altRoute = null;

  function distToRouteM(latlngs, lat, lng, bb) {
    if (bb && (lat < bb.s - 0.003 || lat > bb.n + 0.003 || lng < bb.w - 0.004 || lng > bb.e + 0.004)) return Infinity;
    var best = Infinity, cosRef = Math.cos(lat * Math.PI / 180);
    var px = lng * cosRef * 111320, py = lat * 110540;
    for (var k = 0; k + 1 < latlngs.length; k++) {
      var a = latlngs[k], b = latlngs[k + 1];
      var ax = a.lng * cosRef * 111320, ay = a.lat * 110540;
      var dx = (b.lng - a.lng) * cosRef * 111320, dy = (b.lat - a.lat) * 110540;
      var len2 = dx * dx + dy * dy;
      var t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
      var ex = ax + dx * t - px, ey = ay + dy * t - py;
      var d = Math.sqrt(ex * ex + ey * ey);
      if (d < best) best = d;
    }
    return best;
  }
  function optionBbox(latlngs) {
    var s = 90, n = -90, w = 180, e = -180;
    latlngs.forEach(function (p) {
      if (p.lat < s) s = p.lat;
      if (p.lat > n) n = p.lat;
      if (p.lng < w) w = p.lng;
      if (p.lng > e) e = p.lng;
    });
    return { s: s, n: n, w: w, e: e };
  }
  function optionFromOsrm(r) {
    var latlngs = (r.geometry && r.geometry.coordinates ? r.geometry.coordinates : []).map(function (c) { return L.latLng(c[1], c[0]); });
    return { raw: r, latlngs: latlngs, bbox: optionBbox(latlngs), base: r.duration || 0, dist: r.distance || 0 };
  }
  // retard dû aux signalements posés sur le trajet (bouchon, accident, travaux…)
  function reportsDelayOn(o) {
    var d = 0;
    mergedReports().forEach(function (r) {
      if (!TYPES[r.type] || Date.now() - r.ts > TTL_REPORT_MS) return;
      var dl = REPORT_DELAY_S[r.type] || 0;
      if (!dl) return;
      if (distToRouteM(o.latlngs, r.lat, r.lng, o.bbox) <= 60) d += dl;
    });
    return d;
  }
  // ralentissement observé sur ce trajet : vitesses des autres téléphones, capteurs routiers DIR (d:1)
  // et écart temps réel partagé par les véhicules en navigation (p)
  function fleetFactorFor(o, cells) {
    cells = cells || fleetCells;
    if (!cells.length || !o.latlngs || o.latlngs.length < 2 || !(o.base > 0) || !(o.dist > 0)) return 1;
    var avg = o.dist / o.base;
    var vs = [], ps = [], hasDir = false;
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i];
      if (!(c.v > 0) || c.n < 3) continue;
      if (distToRouteM(o.latlngs, c.lat, c.lng, o.bbox) > 250) continue;
      vs.push(c.v / 3.6);
      if (c.p >= 1.15) ps.push(c.p);
      if (c.d && c.v < 70) hasDir = true;
    }
    if (cells === fleetCells) o.dir = hasDir;
    var f = 1;
    if (vs.length) {
      vs.sort(function (a, b) { return a - b; });
      var ratio = vs[vs.length >> 1] / avg;
      if (ratio < 0.7) f = clamp(1 / Math.max(0.25, ratio), 1, 1.6);
    }
    if (ps.length) {
      ps.sort(function (a, b) { return a - b; });
      f = Math.max(f, clamp(ps[ps.length >> 1], 1, 1.6));
    }
    return f;
  }
  function computeOptionMetrics(o) {
    o.reports = reportsDelayOn(o);
    o.fleet = fleetFactorFor(o);
    // prévision : ralentissement attendu à l'heure d'arrivée d'après les mesures des autres véhicules à cette heure
    o.fleetFc = fleetFuture.length ? fleetFactorFor(o, fleetFuture) : 1;
    o.weather = weatherInfo.factor || 1;
    var eff = Math.max(o.fleet, o.fleetFc > 1.05 ? 1 + 0.5 * (o.fleetFc - 1) : 1);
    o.dur = Math.round(o.base * eff * o.weather + o.reports);
    o.dist = Math.round(o.dist);
    o.avgKmh = (o.dist > 0 && o.base > 0) ? (o.dist / o.base) * 3.6 : 40;
    o.delay = Math.max(0, o.dur - Math.round(o.base));
    return o;
  }
  function optionScore(o) {
    if (criterion === 'short') return o.dist;
    if (criterion === 'eco') return o.dist * (0.85 + 0.15 * Math.min(1.3, o.avgKmh / 90));
    return o.dur;
  }
  function sortedOptions() {
    return routeOptions.slice().sort(function (a, b) { return optionScore(a) - optionScore(b); });
  }
  // météo prévue à l'heure d'arrivée (Open-Meteo, sans clé) : ralentit le temps estimé
  function fetchWeather(lat, lng, etaHour) {
    var key = lat.toFixed(2) + ',' + lng.toFixed(2);
    if (weatherInfo.key === key && Date.now() - weatherInfo.at < 30 * 60000) return Promise.resolve(weatherInfo);
    var url = METEO_URL + '?latitude=' + lat.toFixed(3) + '&longitude=' + lng.toFixed(3) + '&hourly=precipitation,weather_code&forecast_days=1&timezone=auto';
    return fetch(url)
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (j) {
        var h = (j && j.hourly) || {};
        var times = h.time || [];
        var idx = Math.max(0, Math.min(times.length - 1, etaHour | 0));
        var code = Number((h.weather_code || [])[idx]) || 0;
        var prec = Number((h.precipitation || [])[idx]) || 0;
        var factor = 1, label = '';
        if ((code >= 71 && code <= 77) || code === 85 || code === 86) { factor = 1.35; label = 'Neige prévue'; }
        else if (code >= 95) { factor = 1.2; label = 'Orages prévus'; }
        else if (prec >= 2 || (code >= 63 && code <= 65)) { factor = 1.18; label = 'Forte pluie prévue'; }
        else if (prec >= 0.2 || (code >= 51 && code <= 67) || (code >= 80 && code <= 82)) { factor = 1.07; label = 'Pluie prévue'; }
        else if (code === 45 || code === 48) { factor = 1.12; label = 'Brouillard prévu'; }
        weatherInfo = { key: key, at: Date.now(), factor: factor, label: label };
        return weatherInfo;
      })
      .catch(function () { weatherInfo = { key: key, at: Date.now(), factor: 1, label: '' }; return weatherInfo; });
  }
  // vitesses observées autour du trajet : autres téléphones + capteurs routiers DIR, à l'heure actuelle
  // et à l'heure d'arrivée prévue (prévision du trafic)
  function fetchTrafficHour(lat, lng, radius, hour) {
    return fetch(TRAFFIC_URL + '?lat=' + lat.toFixed(4) + '&lng=' + lng.toFixed(4) + '&r=' + Math.min(50000, Math.max(2000, Math.round(radius))) + '&hours=' + hour)
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (j) { return (j && j.cells) || []; })
      .catch(function () { return []; });
  }
  function fetchFleet(lat, lng, radius, etaHour) {
    var hNow = new Date().getHours();
    var hEta = (typeof etaHour === 'number') ? etaHour : (hNow + 1) % 24;
    return Promise.all([
      fetchTrafficHour(lat, lng, radius, hNow),
      hEta === hNow ? Promise.resolve(null) : fetchTrafficHour(lat, lng, radius, hEta)
    ]).then(function (a) { fleetCells = a[0]; fleetFuture = a[1] || []; });
  }

  function renderRouteSheet() {
    var ul = $('routeList');
    if (!ul) return;
    Array.prototype.forEach.call(document.querySelectorAll('#routeCriteria button'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-c') === criterion);
    });
    var opts = sortedOptions();
    if (!opts.length) { ul.innerHTML = '<li class="nempty">Aucun itinéraire.</li>'; return; }
    ul.innerHTML = '';
    opts.forEach(function (o) {
      var li = document.createElement('li');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ropt' + (routeOpt === o && navActive ? ' current' : '');
      var head = document.createElement('div'); head.className = 'rmain';
      var dur = document.createElement('b'); dur.textContent = fmtDur(Math.round(o.dur));
      var dist = document.createElement('span'); dist.textContent = fmtDist(o.dist);
      head.appendChild(dur); head.appendChild(dist);
      btn.appendChild(head);
      var badges = document.createElement('div'); badges.className = 'nmeta';
      var parts = [];
      if (o === opts[0]) parts.push('★ Recommandé (' + ROUTE_CRITERIA[criterion].label.toLowerCase() + ')');
      if (o.delay >= 60) parts.push('+' + fmtDur(o.delay) + ' trafic');
      if (o.reports > 0) parts.push('signalements sur le trajet');
      if (o.fleet > 1.05) parts.push(o.dir ? 'capteurs routiers' : 'ralentissements observés');
      if (o.fleetFc > 1.05 && o.fleetFc > o.fleet + 0.05) parts.push('trafic prévu à l\'heure d\'arrivée');
      if (o.weather > 1.01 && weatherInfo.label) parts.push(weatherInfo.label);
      parts.push('sans trafic : ' + fmtDur(Math.round(o.base)));
      badges.textContent = parts.join(' · ');
      btn.appendChild(badges);
      btn.addEventListener('click', function () {
        applyRouteOption(o, navActive);
        toast((navActive ? 'Itinéraire choisi : ' : 'Départ : ') + fmtDur(Math.round(o.dur)) + ' · ' + fmtDist(o.dist));
      });
      li.appendChild(btn);
      ul.appendChild(li);
    });
  }
  function showRouteSheet() {
    renderRouteSheet();
    $('routeSheet').classList.remove('hidden');
  }
  function closeRouteSheet() { var s = $('routeSheet'); if (s) s.classList.add('hidden'); }
  function setCriterion(c) {
    if (!ROUTE_CRITERIA[c]) return;
    criterion = c;
    try { localStorage.setItem(CRITERION_KEY, c); } catch (e) {}
    renderRouteSheet();
    if (routeOptions.length && !navActive && !$('routeSheet').classList.contains('hidden')) setRoute(sortedOptions()[0].raw);
  }
  function openRouteSheetDuringNav() {
    if (!routeOptions.length) return;
    renderRouteSheet();
    $('routeSheet').classList.remove('hidden');
    recalcAlternatives(true);
  }

  // mesure du trafic réel : écart entre le temps roulé et le temps prévu par OSRM
  function resetDriveMeasure(traveled) { navDrive = { from: traveled, t0: Date.now(), factor: 1, samples: 0 }; }
  function trackDrive(traveled) {
    if (tunnelMode || !route) return;
    var now = Date.now();
    if (navDrive.from < 0 || traveled < navDrive.from - 50) { resetDriveMeasure(traveled); return; }
    var dd = traveled - navDrive.from;
    if (dd < 300) return;
    var dt = (now - navDrive.t0) / 1000;
    if (dt < 10) return;
    var base = (routeOpt && routeOpt.base > 0) ? routeOpt.base : route.dur;
    var freeFlow = (route.total > 0 && base > 0) ? route.total / base : 12;
    var f = clamp(freeFlow / Math.max(1.5, dd / dt), 0.4, 2.2);
    navDrive.factor = navDrive.samples ? (navDrive.factor * 0.6 + f * 0.4) : f;
    navDrive.samples++;
    navDrive.from = traveled;
    navDrive.t0 = now;
  }
  // facteur de temps restant : trafic mesuré sur ce trajet, sinon trafic des autres téléphones, + météo
  function remainFactor() {
    var f = 1;
    if (navDrive.samples >= 1) f = navDrive.factor;
    else if (routeOpt && routeOpt.fleet > 1) f = routeOpt.fleet;
    return clamp(f * (weatherInfo.factor || 1), 0.4, 2.4);
  }
  function showAltBanner(text) {
    var el = $('altBanner');
    if (!el) return;
    el.textContent = text;
    el.classList.remove('hidden');
  }
  function hideAltBanner() { var el = $('altBanner'); if (el) el.classList.add('hidden'); }
  // recalcul en direct : alternatives depuis la position actuelle, comparées au temps restant estimé
  function recalcAlternatives(fromSheet) {
    if (!dest || !user.latlng || altBusy || !route) return;
    altBusy = true;
    var seq = routeSeq;
    var from = user.latlng;
    var url = OSRM + '/route/v1/driving/' + from.lng.toFixed(6) + ',' + from.lat.toFixed(6) + ';' +
      dest.latlng.lng.toFixed(6) + ',' + dest.latlng.lat.toFixed(6) +
      '?overview=full&geometries=geojson&steps=true&alternatives=2';
    fetch(url)
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) {
        altBusy = false;
        if (seq !== routeSeq || !navActive || !route || !data || data.code !== 'Ok' || !data.routes || !data.routes.length) return;
        var traveled = projectOnRoute(user.latlng).dist;
        var remaining = Math.max(0, route.total - traveled);
        var base = (routeOpt && routeOpt.base > 0) ? routeOpt.base : route.dur;
        var curDur = (route.total > 0 ? base * remaining / route.total : 0) * remainFactor();
        var opts = data.routes.slice(0, 3).map(function (r) { return computeOptionMetrics(optionFromOsrm(r)); });
        opts.sort(function (a, b) { return optionScore(a) - optionScore(b); });
        var best = opts[0];
        var gain = curDur - best.dur;
        routeOptions = opts;
        if (fromSheet) { if (!$('routeSheet').classList.contains('hidden')) renderRouteSheet(); return; }
        if (gain >= 180) {
          applyRouteOption(best, true);
          toast('Meilleur itinéraire trouvé : −' + fmtDur(Math.round(gain)));
          speak('Meilleur itinéraire trouvé, ' + Math.max(1, Math.round(gain / 60)) + ' minutes de moins.');
        } else if (gain >= 90 && !altRoute) {
          altRoute = best;
          showAltBanner('🔀 Alternative plus rapide : −' + fmtDur(Math.round(gain)) + ' · Touchez pour changer');
        }
      })
      .catch(function () { altBusy = false; });
  }
  function navTrafficTick() {
    if (!navActive || !route || !dest) return;
    var now = Date.now();
    if (weatherInfo.at && now - weatherInfo.at > 300000) {
      fetchWeather(dest.latlng.lat, dest.latlng.lng, (new Date().getHours() + 1) % 24).then(function () {
        if (routeOpt) computeOptionMetrics(routeOpt);
      });
    }
    if (!altBusy && now - altCheckAt >= 60000 && user.latlng) {
      altCheckAt = now;
      recalcAlternatives(false);
    }
  }

  // ---------- trajet en cours : barre de recherche masquée, trajet conservé entre deux ouvertures ----------
  var TRIP_KEY = 'opentrafic.trip.v1';

  function setSearchVisible(v) {
    var el = $('searchRow');
    if (el) el.classList.toggle('hidden', !v);
    if (!v) hideSuggestions();
  }
  function saveTrip() {
    if (!dest || !navActive) return;
    saveJSON(TRIP_KEY, { lat: dest.latlng.lat, lng: dest.latlng.lng, label: dest.label, at: Date.now() });
  }
  function clearTrip() { try { localStorage.removeItem(TRIP_KEY); } catch (e) {} }
  // au démarrage : reprend le trajet laissé en cours (moins de 6 h), sans retaper l'adresse
  function restoreTrip() {
    var t = loadJSON(TRIP_KEY, null);
    if (!t || !isFinite(t.lat) || !isFinite(t.lng) || !t.label) return;
    if (Date.now() - (t.at || 0) > 6 * 3600000) { clearTrip(); return; }
    var tries = 0;
    (function waitPos() {
      if (!user.latlng && tries++ < 40) { setTimeout(waitPos, 500); return; }
      if (!user.latlng) return;
      toast('Reprise du trajet vers ' + t.label);
      chooseDestination(Number(t.lat), Number(t.lng), t.label, true);
    })();
  }

  function chooseDestination(lat, lng, label, auto) {
    dest = { latlng: L.latLng(lat, lng), label: label };
    $('search').value = label;
    setSearchVisible(false);
    if (destMarker) map.removeLayer(destMarker);
    destMarker = L.marker(dest.latlng, {
      icon: L.divIcon({ className: '', html: '<div class="pin dest"><span>🏁</span></div>', iconSize: [36, 36], iconAnchor: [18, 34] })
    }).addTo(map);
    computeRoute(!!auto);
  }

  // applique un itinéraire choisi (départ ou changement d'itinéraire en cours de route)
  function applyRouteOption(o, isReroute) {
    routeSeq++;
    setRoute(o.raw);
    routeOpt = o;
    navActive = true;
    saveTrip();
    motionWatch(true);
    arrived = false;
    offSince = 0;
    tunnelMode = false;
    tunnelInfo = null;
    rerouteGraceUntil = 0;
    lastSpokenStep = -1;
    navDrive = { from: -1, t0: 0, factor: 1, samples: 0 };
    altRoute = null;
    hideAltBanner();
    closeRouteSheet();
    altCheckAt = Date.now();
    if (!isReroute && !follow) map.fitBounds(L.latLngBounds(route.latlngs), { padding: [70, 50] });
    if (follow) {
      if (user.heading !== null) { headingUp = true; setMapHeading(user.heading); updateMapRotation(); }
    } else {
      headingUp = false;
      updateMapRotation();
    }
    updateNavigation();
    loadRouteNews(false);
  }

  // calcule jusqu'à 3 itinéraires (alternatives OSRM), les note (trafic, signalements, météo)
  function computeRoute(isReroute) {
    if (!dest) return;
    var from = user.latlng || map.getCenter();
    if (user.latlng && posSource !== 'gps') {
      toast(posSource === 'manual' ? 'Itinéraire depuis votre position manuelle — activez la localisation pour partir de votre vraie position' : 'Itinéraire depuis la dernière position connue — activez la localisation pour partir de votre vraie position');
    }
    var seq = ++routeSeq;
    closeRouteSheet();
    setSearchVisible(false);
    setNavPanel('⏳', 'Calcul de l’itinéraire…', 'Recherche du meilleur trajet');
    $('navPanel').classList.remove('hidden');
    var url = OSRM + '/route/v1/driving/' +
      from.lng.toFixed(6) + ',' + from.lat.toFixed(6) + ';' +
      dest.latlng.lng.toFixed(6) + ',' + dest.latlng.lat.toFixed(6) +
      '?overview=full&geometries=geojson&steps=true&alternatives=2';
    fetch(url)
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) {
        if (seq !== routeSeq) return;
        if (data.code !== 'Ok' || !data.routes || !data.routes.length) throw new Error('no route');
        var options = data.routes.slice(0, 3).map(function (r) { return optionFromOsrm(r); });
        var main = options[0];
        var mid = main.latlngs[main.latlngs.length >> 1] || dest.latlng;
        var etaHour = (new Date().getHours() + Math.round(main.base / 3600)) % 24;
        return Promise.all([
          fetchWeather(dest.latlng.lat, dest.latlng.lng, etaHour),
          fetchFleet(mid.lat, mid.lng, Math.min(50000, main.dist / 2 + 8000), etaHour)
        ]).then(function () {
          if (seq !== routeSeq) return;
          options.forEach(computeOptionMetrics);
          routeOptions = options;
          var best = sortedOptions()[0];
          if (options.length === 1) {
            applyRouteOption(options[0], isReroute);
            return;
          }
          // recalcul en cours de route : on prend directement le meilleur itinéraire
          if (isReroute) {
            applyRouteOption(best, true);
            return;
          }
          // nouveau trajet : on montre les itinéraires et on laisse choisir
          navActive = false;
          routeOpt = null;
          setRoute(best.raw);
          if (!follow) map.fitBounds(L.latLngBounds(best.latlngs), { padding: [70, 50] });
          setNavPanel('🧭', 'Choisissez votre itinéraire', fmtDur(Math.round(best.dur)) + ' · ' + fmtDist(best.dist) + ' · le plus rapide');
          showRouteSheet();
        });
      })
      .catch(function () {
        if (seq !== routeSeq) return;
        // recalcul en cours de route : on garde l'ancien itinéraire et on réessaie
        if (isReroute && route && navActive) { toast('Recalcul impossible — nouvel essai'); offSince = 0; return; }
        setNavPanel('⚠️', 'Itinéraire introuvable', 'Vérifiez la connexion ou la destination');
        navActive = false;
        motionWatch(false);
        closeRouteSheet();
        setSearchVisible(true);
      });
  }

  function setRoute(r) {
    var latlngs = r.geometry.coordinates.map(function (c) { return L.latLng(c[1], c[0]); });
    var cum = [0];
    for (var i = 1; i < latlngs.length; i++) cum[i] = cum[i - 1] + haversine(latlngs[i - 1], latlngs[i]);
    var steps = [];
    (r.legs || []).forEach(function (leg) { (leg.steps || []).forEach(function (s) { steps.push(s); }); });
    var acc = 0, cumSteps = [];
    steps.forEach(function (s) { acc += s.distance; cumSteps.push(acc); });

    route = {
      latlngs: latlngs,
      cum: cum,
      total: cum[cum.length - 1] || r.distance || 0,
      dur: r.duration || 0,
      steps: steps,
      cumSteps: cumSteps
    };

    routeLayer.clearLayers();
    L.polyline(latlngs, { color: '#ffffff', weight: 9, opacity: 0.9 }).addTo(routeLayer);
    L.polyline(latlngs, { color: '#1e6bff', weight: 5, opacity: 1 }).addTo(routeLayer);
  }

  function setNavPanel(icon, instruction, meta) {
    $('navIcon').textContent = icon;
    $('navInstruction').textContent = instruction;
    $('navMeta').textContent = meta || '';
  }

  function ordFr(n) {
    n = parseInt(n, 10);
    if (!(n >= 1)) return '';
    return n === 1 ? '1re' : n + 'e';
  }

  function arrowFor(step) {
    var m = (step && step.maneuver) || {};
    if (m.type === 'arrive') return '🏁';
    if (m.type === 'roundabout' || m.type === 'rotary') return '🔄';
    if (m.type === 'depart') return '⬆';
    switch (m.modifier) {
      case 'left': return '⬅';
      case 'slight left': return '↖';
      case 'sharp left': return '↰';
      case 'right': return '➡';
      case 'slight right': return '↗';
      case 'sharp right': return '↱';
      case 'uturn': return '↩';
      default: return '⬆';
    }
  }

  var DIRS = {
    left: 'à gauche', right: 'à droite',
    'slight left': 'légèrement à gauche', 'slight right': 'légèrement à droite',
    'sharp left': 'franchement à gauche', 'sharp right': 'franchement à droite',
    straight: 'tout droit', uturn: 'demi-tour'
  };

  function instructionFor(step) {
    if (!step) return 'Continuez';
    var m = step.maneuver || {};
    var name = (step.name || '').trim();
    var dir = DIRS[m.modifier] || '';
    var text;
    switch (m.type) {
      case 'depart': text = 'Départ'; break;
      case 'arrive': return 'Vous êtes arrivé';
      case 'turn': text = 'Tournez ' + dir; break;
      case 'continue': case 'new name': case 'notification': text = 'Continuez ' + dir; break;
      case 'merge': text = 'Insérez-vous ' + dir; break;
      case 'on ramp': text = 'Prenez la bretelle ' + dir; break;
      case 'off ramp': text = 'Prenez la sortie ' + dir; break;
      case 'fork': text = 'Restez ' + dir; break;
      case 'roundabout': case 'rotary': text = m.exit >= 1 ? 'Au rond-point, prenez la ' + ordFr(m.exit) + ' sortie' : 'Au rond-point, prenez la sortie'; break;
      case 'end of road': text = 'Au bout de la route, ' + (dir || 'continuez'); break;
      case 'exit roundabout': case 'exit rotary': text = 'Sortez du rond-point'; break;
      default: text = 'Continuez ' + dir;
    }
    text = text.replace(/\s+/g, ' ').trim();
    if (name && m.type !== 'depart' && m.type !== 'roundabout' && m.type !== 'rotary' && m.type !== 'exit roundabout' && m.type !== 'exit rotary') text += ' sur ' + name;
    return text;
  }

  // coupe la voix en cours (moteur vocal Android natif ou voix du navigateur)
  function stopSpeak() {
    try { if (window.Android && typeof Android.stopSpeak === 'function') Android.stopSpeak(); } catch (e) {}
    try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch (e) {}
  }

  // kind : 'alert' pour les radars (seuls sons gardés en mode « alertes uniquement »)
  function speak(text, kind) {
    if (soundMode === 'mute') return;
    if (soundMode === 'alerts' && kind !== 'alert') return;
    // APK Android : le WebView n'a pas de voix web, on passe par le moteur vocal du téléphone
    try {
      if (window.Android && typeof Android.speak === 'function') { Android.speak(String(text)); return; }
    } catch (e) {}
    try {
      if (!('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      u.lang = 'fr-FR';
      u.rate = 1.05;
      window.speechSynthesis.speak(u);
    } catch (e) {}
  }

  function updateNavigation() {
    if (!navActive || !route || !user.latlng) return;

    var proj = projectOnRoute(user.latlng);
    var offRoute = proj.off;   // écart à l'itinéraire (projection sur le tracé)
    var traveled = proj.dist;
    // entre deux positions GPS, avance la distance à la vitesse mesurée : les distances
    // défilent en continu comme sur Waze, au lieu de rester bloquées entre deux positions
    if (!tunnelMode && posSource === 'gps' && lastFixAt && user.moving && user.speed !== null && user.speed >= 1) {
      var sinceFix = (Date.now() - lastFixAt) / 1000;
      if (sinceFix > 0) traveled = Math.min(route.total, traveled + user.speed * Math.min(sinceFix, 3));
    }
    var remaining = Math.max(0, route.total - traveled);
    var baseDur = (routeOpt && routeOpt.base > 0) ? routeOpt.base : route.dur;
    var baseRemain = route.total > 0 ? baseDur * remaining / route.total : 0;
    var remainDur = baseRemain * remainFactor();

    if (remaining < 25) {
      if (!arrived) {
        arrived = true;
        setNavPanel('🏁', 'Vous êtes arrivé', dest ? dest.label : '');
        var sp = $('navSpeed');
        if (sp) sp.classList.add('hidden');
        speak('Vous êtes arrivé à destination.');
      }
      navActive = false;
      motionWatch(false);
      clearTrip();
      setSearchVisible(true);
      if (tunnelMode) {
        // arrivée estimée pendant le mode tunnel : on rend la main au GPS réel
        tunnelMode = false;
        tunnelInfo = null;
        setStatus('GPS actif · ±' + Math.round(user.accuracy) + ' m', 'ok');
      }
      return;
    }

    checkRadarsNav(traveled);
    trackDrive(traveled);

    // étape suivante (distances OSRM ramenées aux mètres du tracé)
    var stepTotal = route.cumSteps.length ? route.cumSteps[route.cumSteps.length - 1] : 0;
    var stepScale = (stepTotal > 0 && route.total > 0) ? route.total / stepTotal : 1;
    var k = 0;
    while (k < route.steps.length - 1 && traveled >= route.cumSteps[k] * stepScale) k++;
    var nextIdx = Math.min(k + 1, route.steps.length - 1);
    var nextStep = route.steps[nextIdx];
    var distToManeuver = Math.max(0, route.cumSteps[k] * stepScale - traveled);

    var instr = instructionFor(nextStep);
    var eta = new Date(Date.now() + remainDur * 1000);
    var etaStr = eta.getHours().toString().padStart(2, '0') + ':' + eta.getMinutes().toString().padStart(2, '0');
    var tunnelNote = '';
    if (tunnelMode) {
      tunnelNote = 'Position estimée · ' + (carIsStopped() ? 'Arrêt détecté · ' : '');
      if (tunnelInfo) {
        var toExit = Math.max(0, tunnelInfo.exit - traveled);
        var tl = 'tunnel ' + fmtDist(tunnelInfo.length);
        tunnelNote += toExit > 5
          ? 'Sortie du tunnel dans ' + fmtDist(toExit) + ' (' + tl + ') · '
          : 'Sortie du tunnel atteinte (' + tl + ') · ';
      }
    }
    var trafficNote = '';
    if (!tunnelMode) {
      var delayS = Math.round(remainDur - baseRemain);
      if (delayS >= 60) trafficNote = '🚗 Trafic ralenti · +' + fmtDur(delayS) + ' · ';
      else if (navDrive.samples >= 1 && navDrive.factor < 0.92) trafficNote = '🚗 Trafic fluide · ';
    }
    setNavPanel(arrowFor(nextStep), instr,
      tunnelNote + trafficNote +
      'Dans ' + fmtDist(distToManeuver) + ' · ' + fmtDist(remaining) + ' · ' + fmtDur(remainDur) + ' · arrivée ' + etaStr);
    updateRadarHud(traveled);

    if (nextIdx !== lastSpokenStep) {
      lastSpokenStep = nextIdx;
      speak(instr + (distToManeuver > 40 ? ', dans ' + fmtDist(distToManeuver) : ''));
    }

    // hors itinéraire -> recalcul (jamais en mode tunnel ; petite grâce après une sortie de tunnel)
    if (tunnelMode) {
      offSince = 0;
    } else if (offRoute > REROUTE_OFF_M && Date.now() >= rerouteGraceUntil) {
      if (!offSince) offSince = Date.now();
      else if (Date.now() - offSince > 3500) { offSince = 0; computeRoute(true); }
    } else if (offRoute <= REROUTE_OFF_M) {
      offSince = 0;
    }
  }

  $('stopNav').addEventListener('click', function () {
    navActive = false;
    motionWatch(false);
    arrived = false;
    tunnelMode = false;
    tunnelInfo = null;
    rerouteGraceUntil = 0;
    offSince = 0;
    routeSeq++;
    routeLayer.clearLayers();
    route = null;
    dest = null;
    if (destMarker) { map.removeLayer(destMarker); destMarker = null; }
    var spd = $('navSpeed');
    if (spd) spd.classList.add('hidden');
    routeOptions = []; routeOpt = null; altRoute = null;
    navDrive = { from: -1, t0: 0, factor: 1, samples: 0 };
    hideAltBanner();
    closeRouteSheet();
    newsItems = []; newsCities = []; newsAt = 0; newsKey = '';
    closeNewsSheet();
    updateNewsBtn();
    $('navPanel').classList.add('hidden');
    $('search').value = '';
    clearTrip();
    setSearchVisible(true);
    stopSpeak();
  });

  // appelé par Android au retour au premier plan
  window.otOnResume = function () {
    if (navActive) motionWatch(true);
    startLocationWatch();
    updateNetworkUI();
    pingServer(true);
    syncReports();
    relaySync();
    pushOutboxToBle();
    refreshMessages();
  };

  // ---------- démarrage ----------
  var verEl = $('appVersion');
  if (verEl) {
    verEl.textContent = 'v' + APP_VERSION;
    verEl.addEventListener('click', function () {
      toast('OpenTrafic ' + APP_VERSION);
    });
  }
  loadReports();
  loadResilient();
  renderReports();
  updateMsgBadge();
  updateRelayBtn();
  loadRadars();
  updateRadarBtn();
  updateSoundBtn();
  if (radarOn) radarLayer.addTo(map);
  $('radarBtn').addEventListener('click', function () { setRadarsOn(!radarOn); });
  $('soundBtn').addEventListener('click', function () {
    setSoundMode(SOUND_MODES[(SOUND_MODES.indexOf(soundMode) + 1) % SOUND_MODES.length]);
  });
  $('newsBtn').addEventListener('mousedown', function (e) { e.preventDefault(); });
  $('newsBtn').addEventListener('click', openNewsSheet);
  $('closeNews').addEventListener('click', closeNewsSheet);
  $('posBtn').addEventListener('click', togglePickMode);
  $('relayBtn').addEventListener('click', toggleRelay);
  $('msgBtn').addEventListener('click', openChat);
  $('closeChat').addEventListener('click', closeChat);
  $('chatSend').addEventListener('click', sendMessage);
  $('chatInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); sendMessage(); } });
  $('routesBtn').addEventListener('click', function () {
    if (navActive) openRouteSheetDuringNav();
    else if (routeOptions.length) showRouteSheet();
  });
  $('closeRoute').addEventListener('click', closeRouteSheet);
  Array.prototype.forEach.call(document.querySelectorAll('#routeCriteria button'), function (b) {
    b.addEventListener('click', function () { setCriterion(b.getAttribute('data-c')); });
  });
  $('altBanner').addEventListener('click', function () {
    if (!altRoute) return;
    var o = altRoute;
    altRoute = null;
    applyRouteOption(o, true);
    toast('Nouvel itinéraire appliqué : ' + fmtDur(Math.round(o.dur)));
    speak('Nouvel itinéraire appliqué.');
  });
  updateNewsBtn();
  setInterval(function () { if (navActive && newsAt) loadRouteNews(false); }, 60000);
  restoreTrip();
  pingServer(true);
  syncReports();
  setInterval(syncReports, 10000);
  setInterval(function () { pingServer(false); gpsWatchdog(); relaySync(); navTrafficTick(); }, 20000);
  setInterval(function () { if (msgSheetOpen) refreshMessages(); }, 30000);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) { freshTunnelTimer(); pingServer(false); keepScreenAwake(); syncReports(); }
  });
  window.addEventListener('focus', freshTunnelTimer);
  window.addEventListener('pageshow', freshTunnelTimer);

  // ---------- écran toujours allumé tant que l'appli est affichée (version web / iPhone) ----------
  // Dans l'appli Android, l'écran est maintenu allumé par le code natif (FLAG_KEEP_SCREEN_ON).
  var wakeLock = null, wakeVideo = null, wakeGesture = false;
  function isAppleMobile() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function isStandaloneApp() {
    return navigator.standalone === true ||
      !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  }
  // iOS / iPadOS : version majeure et mineure dans l'agent utilisateur
  function iosVersion() {
    var m = /OS (\d+)[_.](\d+)/.exec(navigator.userAgent || '');
    return m ? { maj: parseInt(m[1], 10), min: parseInt(m[2], 10) } : null;
  }
  // le verrou d'écran ne tient pas dans une web app d'écran d'accueil avant iOS 18.4 (WebKit 254545) :
  // on utilise alors une petite vidéo silencieuse qui joue en boucle (méthode NoSleep.js)
  function wakeLockWorks() {
    if (!('wakeLock' in navigator)) return false;
    if (isAppleMobile() && isStandaloneApp()) {
      var v = iosVersion();
      if (!v || v.maj < 18 || (v.maj === 18 && v.min < 4)) return false;
    }
    return true;
  }
  function playWakeVideo() {
    if (!wakeVideo) return;
    try {
      var p = wakeVideo.play();
      if (p && p.catch) p.catch(function () {});
    } catch (e) {}
  }
  function startWakeVideo() {
    if (window.Android || !isAppleMobile()) return;
    if (!wakeVideo) {
      wakeVideo = document.createElement('video');
      wakeVideo.setAttribute('playsinline', '');
      wakeVideo.setAttribute('webkit-playsinline', '');
      wakeVideo.setAttribute('preload', 'auto');
      wakeVideo.setAttribute('aria-hidden', 'true');
      wakeVideo.playsInline = true;
      // petite vidéo invisible mais bien dans la page : sans cela, Safari ne la lit pas
      wakeVideo.style.cssText = 'position:fixed;left:-10px;top:-10px;width:1px;height:1px;opacity:0.01;pointer-events:none;';
      wakeVideo.src = 'pwa/veille.mp4';
      // piste audio silencieuse : c'est elle qui empêche la veille sur iPhone
      wakeVideo.addEventListener('timeupdate', function () {
        if (wakeVideo.duration && wakeVideo.currentTime > wakeVideo.duration * 0.5) wakeVideo.currentTime = 0;
      });
      wakeVideo.addEventListener('ended', function () { wakeVideo.currentTime = 0; playWakeVideo(); });
      if (document.body) document.body.appendChild(wakeVideo);
    }
    playWakeVideo();
  }
  function stopWakeVideo() {
    if (!wakeVideo) return;
    try { wakeVideo.pause(); } catch (e) {}
  }
  function requestWakeLock() {
    if (!wakeLockWorks() || wakeLock) return;
    if (document.visibilityState !== 'visible') return;
    try {
      navigator.wakeLock.request('screen').then(function (lock) {
        wakeLock = lock;
        lock.addEventListener('release', function () {
          wakeLock = null;
          // le système peut libérer le verrou (batterie faible, retour d'arrière-plan) : on redemande
          if (document.visibilityState === 'visible') setTimeout(keepScreenAwake, 1000);
        });
      }).catch(function () { startWakeVideo(); });
    } catch (e) { startWakeVideo(); }
  }
  function keepScreenAwake() {
    if (window.Android) return;                       // Android natif : déjà géré
    if (document.visibilityState !== 'visible') return;
    if (isAppleMobile() && !wakeLockWorks()) {
      if (wakeGesture) startWakeVideo();
    } else {
      requestWakeLock();
    }
  }
  function wakeOnGesture() {
    wakeGesture = true;
    keepScreenAwake();
    if (isAppleMobile() && !wakeLockWorks()) startWakeVideo();
  }
  if (!window.Android) {
    keepScreenAwake();
    document.addEventListener('pointerdown', wakeOnGesture);
    document.addEventListener('touchstart', wakeOnGesture, { passive: true });
    document.addEventListener('click', wakeOnGesture);
    document.addEventListener('keydown', wakeOnGesture);
    window.addEventListener('focus', keepScreenAwake);
    window.addEventListener('pageshow', keepScreenAwake);
    document.addEventListener('visibilitychange', function () {
      if (window.Android) return;
      if (document.hidden) { stopWakeVideo(); return; }
      keepScreenAwake();
      if (isAppleMobile() && !wakeLockWorks() && wakeGesture && (!wakeVideo || wakeVideo.paused)) startWakeVideo();
    });
    // surveillance : Safari peut refuser le verrou sans toucher, ou mettre la vidéo en pause
    setInterval(function () {
      if (document.visibilityState !== 'visible') return;
      if (isAppleMobile() && !wakeLockWorks()) {
        if (wakeGesture && (!wakeVideo || wakeVideo.paused)) playWakeVideo();
      } else if (!wakeLock) {
        requestWakeLock();
      }
    }, 4000);
  }

  // PWA (version web / iPhone) : cache hors-ligne. Sans effet dans l'appli Android (fichiers locaux).
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
        // vérifie une nouvelle version à chaque retour au premier plan (iPhone garde la PWA ouverte)
        reg.update().catch(function () {});
        document.addEventListener('visibilitychange', function () {
          if (!document.hidden) reg.update().catch(function () {});
        });
      }).catch(function () {});
    });
  }
})();
