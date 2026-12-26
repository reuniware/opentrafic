(function () {
  'use strict';

  var API = '/api/admin';
  var KEY_STORE = 'ot-admin-key';
  var key = '';
  try { key = sessionStorage.getItem(KEY_STORE) || ''; } catch (e) { key = ''; }

  var TYPES = {
    police:   { label: 'Police',   icon: '👮', color: '#1e6bff' },
    accident: { label: 'Accident', icon: '💥', color: '#e53935' },
    danger:   { label: 'Danger',   icon: '⚠️', color: '#f9a825' },
    bouchon:  { label: 'Bouchon',  icon: '🚗', color: '#8e24aa' },
    travaux:  { label: 'Travaux',  icon: '🚧', color: '#fb8c00' }
  };

  var state = { overview: null, reports: [], sessions: [], devices: [], selectedSession: null, confirmDelete: null };
  var paused = false;
  var map = null, reportLayer = null, sessionLayer = null, detailLayer = null;
  var fitDone = false;

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = { 'x-admin-key': key };
    if (opts.body) headers['content-type'] = 'application/json';
    return fetch(API + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store'
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) {
          var err = new Error((j && j.error) || ('HTTP ' + r.status));
          err.status = r.status;
          throw err;
        }
        return j;
      });
    });
  }

  function fmtTime(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) + ' ' +
      d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  function fmtClock(ts) {
    if (!ts) return '—';
    return new Date(ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  function ago(ts) {
    var s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 60) return 'il y a ' + s + ' s';
    var m = Math.floor(s / 60);
    if (m < 60) return 'il y a ' + m + ' min';
    var h = Math.floor(m / 60);
    if (h < 48) return 'il y a ' + h + ' h';
    return 'il y a ' + Math.floor(h / 24) + ' j';
  }
  function fmtDur(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + ' s';
    var m = Math.floor(s / 60), r = s % 60;
    if (m < 60) return m + ' min ' + r + ' s';
    return Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
  }
  function coords(lat, lng) {
    if (lat == null || lng == null) return '—';
    return Number(lat).toFixed(5) + ', ' + Number(lng).toFixed(5);
  }
  function mapsUrl(lat, lng) {
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(Number(lat) + ',' + Number(lng));
  }
  // position cliquable : ouvre Google Maps dans un nouvel onglet (ou l'appli sur téléphone)
  function gmapsLink(lat, lng) {
    if (lat == null || lng == null) return '—';
    return '<a class="mapLink" href="' + esc(mapsUrl(lat, lng)) + '" target="_blank" rel="noopener" ' +
      'title="Ouvrir cette position dans Google Maps">' + esc(coords(lat, lng)) + ' <span class="ext">↗</span></a>';
  }
  function shortId(id) {
    return id ? String(id).slice(0, 8) + '…' : '—';
  }
  function typeOf(t) { return TYPES[t] || { label: t || '?', icon: '❔', color: '#78849a' }; }

  // origine de la position envoyée par l'appli : réelle (GPS) ou récupérée (dernière position connue, manuelle, tunnel)
  var POS_SRC = {
    gps: { label: 'GPS réel', cls: 'posGps' },
    last: { label: 'Dernière position connue', cls: 'posLast' },
    manual: { label: 'Position manuelle', cls: 'posManual' },
    tunnel: { label: 'Estimation tunnel', cls: 'posTunnel' }
  };
  function posBadge(src) {
    var p = POS_SRC[src];
    if (!p) return '<span class="chip posUnknown" title="Position envoyée par une version sans information d\'origine">origine inconnue</span>';
    return '<span class="chip ' + p.cls + '" title="' +
      (src === 'gps' ? 'Position reçue directement du GPS' : 'Position non GPS : ' + p.label.toLowerCase()) +
      '">' + esc(p.label) + '</span>';
  }

  // ---------- vues ----------
  function showView(name) {
    ['setupView', 'loginView', 'dashView'].forEach(function (id) {
      $(id).classList.toggle('hidden', id !== name);
    });
    $('headActions').classList.toggle('hidden', name !== 'dashView');
    if (name === 'dashView') {
      initMap();
      setTimeout(function () { map.invalidateSize(); }, 60);
    }
  }

  // ---------- carte ----------
  function initMap() {
    if (map) return;
    map = L.map('adminMap').setView([46.6, 2.4], 6);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; contributeurs OpenStreetMap'
    }).addTo(map);
    sessionLayer = L.layerGroup().addTo(map);
    detailLayer = L.layerGroup().addTo(map);
    reportLayer = L.layerGroup().addTo(map);
  }

  function fitMap() {
    if (!map) return;
    var pts = [];
    state.sessions.forEach(function (s) { if (s.lastLat != null && s.lastLng != null) pts.push([s.lastLat, s.lastLng]); });
    state.reports.forEach(function (r) { pts.push([r.lat, r.lng]); });
    if (pts.length) map.fitBounds(L.latLngBounds(pts).pad(0.25), { maxZoom: 15 });
  }

  function renderMap() {
    if (!map) return;
    reportLayer.clearLayers();
    sessionLayer.clearLayers();

    state.sessions.forEach(function (s) {
      if (s.lastLat == null || s.lastLng == null) return;
      var hasHead = s.active && s.heading != null && isFinite(Number(s.heading));
      var icon = L.divIcon({
        className: '',
        html: hasHead
          ? '<div class="sarrow" style="transform:rotate(' + Number(s.heading).toFixed(0) + 'deg)"><svg viewBox="0 0 32 32" width="24" height="24" aria-hidden="true"><path d="M16 2.5 L28.5 29 L16 22.5 L3.5 29 Z" fill="#1e6bff" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/></svg></div>'
          : '<div class="sdot' + (s.active ? '' : ' past') + '"></div>',
        iconSize: hasHead ? [24, 24] : [14, 14],
        iconAnchor: hasHead ? [12, 12] : [7, 7]
      });
      L.marker([s.lastLat, s.lastLng], { icon: icon, zIndexOffset: s.active ? 500 : 100 })
        .bindPopup(
          '<b>' + (s.active ? '🟢 Session live' : 'Session terminée') + '</b><br>' +
          'Session : ' + esc(shortId(s.id)) + '<br>' +
          'Appareil : ' + esc(shortId(s.deviceId)) + '<br>' +
          'Dernière activité : ' + esc(ago(s.lastSeen)) + '<br>' +
          'Position : ' + gmapsLink(s.lastLat, s.lastLng) +
          (s.accuracy != null ? ' (±' + Math.round(s.accuracy) + ' m)' : '') + ' ' + posBadge(s.posSrc) + '<br>' +
          (hasHead ? 'Cap : ' + Math.round(s.heading) + '°<br>' : '') +
          'Signalements : ' + esc(s.reportCount) +
          ' · ' + esc(s.version || 'version ?') + ' · ' + esc(s.platform || '?')
        )
        .addTo(sessionLayer);
    });

    state.reports.forEach(function (r) {
      var t = typeOf(r.type);
      var icon = L.divIcon({
        className: '',
        html: '<div class="rpin' + (r.active ? '' : ' past') + '" style="--c:' + t.color + '">' + t.icon + '</div>',
        iconSize: [28, 28], iconAnchor: [14, 14]
      });
      L.marker([r.lat, r.lng], { icon: icon })
        .bindPopup(
          '<b>' + t.icon + ' ' + esc(t.label) + '</b>' +
          (r.active ? ' <span class="chip active">actif</span>' : ' <span class="chip expired">expiré</span>') + '<br>' +
          'Signalé : ' + esc(fmtTime(r.ts)) + ' (' + esc(ago(r.ts)) + ')<br>' +
          'Position : ' + gmapsLink(r.lat, r.lng) + ' ' + posBadge(r.posSrc) + '<br>' +
          'Session : ' + esc(shortId(r.sessionId)) + ' · Appareil : ' + esc(shortId(r.deviceId)) + '<br>' +
          '<small>' + esc(r.id) + '</small>'
        )
        .addTo(reportLayer);
    });

    if (!fitDone && (state.reports.length || state.sessions.length)) {
      fitDone = true;
      fitMap();
    }
  }

  // ---------- statistiques ----------
  function renderStats() {
    var st = (state.overview && state.overview.stats) || {};
    var cards = [
      { v: st.liveSessions, l: 'Sessions en direct', cls: 'live' },
      { v: st.liveDevices, l: 'Appareils en direct', cls: 'live' },
      { v: st.activeReports, l: 'Signalements actifs (2 h)', cls: 'hi' },
      { v: st.reports, l: 'Signalements au total' },
      { v: st.reports24h, l: 'Signalements sur 24 h' },
      { v: st.sessions, l: 'Sessions au total' },
      { v: st.sessions24h, l: 'Sessions sur 24 h' },
      { v: st.devices, l: 'Appareils connus' },
      { v: st.activeDevices24h, l: 'Appareils actifs sur 24 h' },
      { v: st.newDevices24h, l: 'Nouveaux appareils sur 24 h' }
    ];
    $('stats').innerHTML = cards.map(function (c) {
      return '<div class="stat ' + (c.cls || '') + '"><div class="v">' + esc(c.v == null ? '—' : c.v) +
        '</div><div class="l">' + esc(c.l) + '</div></div>';
    }).join('');
    $('countReports').textContent = state.reports.length;
    $('countSessions').textContent = state.sessions.length;
    $('countDevices').textContent = state.devices.length;
  }

  // ---------- tableau des signalements ----------
  function renderReportsTable() {
    if (!state.reports.length) {
      $('reportsTable').innerHTML = '<div class="tableEmpty">Aucun signalement enregistré pour le moment.</div>';
      return;
    }
    var rows = state.reports.map(function (r) {
      var t = typeOf(r.type);
      return '<tr data-lat="' + r.lat + '" data-lng="' + r.lng + '" class="clickRow">' +
        '<td class="num">' + esc(fmtTime(r.ts)) + '<br><span class="chip ' + (r.active ? 'active' : 'expired') + '">' +
        (r.active ? 'actif' : 'expiré') + '</span></td>' +
        '<td class="typeCell">' + t.icon + ' <b>' + esc(t.label) + '</b></td>' +
        '<td class="num">' + gmapsLink(r.lat, r.lng) + '<br>' + posBadge(r.posSrc) + '</td>' +
        '<td>' + esc(shortId(r.sessionId)) + '</td>' +
        '<td>' + esc(shortId(r.deviceId)) + '</td>' +
        '<td><button class="miniBtn" data-lat="' + r.lat + '" data-lng="' + r.lng + '">Voir sur la carte</button></td>' +
        '</tr>';
    }).join('');
    $('reportsTable').innerHTML = '<table><thead><tr>' +
      '<th>Date</th><th>Type</th><th>Position</th><th>Session</th><th>Appareil</th><th></th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table>';
  }

  // ---------- tableau des sessions ----------
  function renderSessionsTable() {
    if (!state.sessions.length) {
      $('sessionsTable').innerHTML = '<div class="tableEmpty">Aucune session enregistrée. Les sessions apparaissent dès que l\'application 1.6 ou plus récente envoie son premier ping.</div>';
      return;
    }
    var rows = state.sessions.map(function (s) {
      return '<tr>' +
        '<td class="num">' + esc(fmtTime(s.startedAt)) + '</td>' +
        '<td class="num">' + esc(fmtTime(s.lastSeen)) + '<br><small>' + esc(ago(s.lastSeen)) + '</small></td>' +
        '<td class="num">' + esc(fmtDur(s.durationMs)) + '</td>' +
        '<td><span class="chip ' + (s.active ? 'live' : 'ended') + '">' + (s.active ? '● live' : 'terminée') + '</span></td>' +
        '<td>' + esc(shortId(s.deviceId)) + '</td>' +
        '<td>' + esc(s.version || '—') + '<br><small>' + esc(s.platform || '') + '</small></td>' +
        '<td class="num">' + gmapsLink(s.lastLat, s.lastLng) +
        (s.accuracy != null ? '<br><small>±' + Math.round(s.accuracy) + ' m</small>' : '') +
        '<br>' + posBadge(s.posSrc) + '</td>' +
        '<td class="num">' + esc(s.reportCount) + '</td>' +
        '<td><button class="miniBtn openSession" data-id="' + esc(s.id) + '">Détails</button></td>' +
        '</tr>';
    }).join('');
    $('sessionsTable').innerHTML = '<table><thead><tr>' +
      '<th>Début</th><th>Dernière activité</th><th>Durée</th><th>Statut</th><th>Appareil</th>' +
      '<th>Version</th><th>Dernière position</th><th>Signalements</th><th></th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table>';
  }

  // ---------- tableau des appareils ----------
  function renderDevicesTable() {
    if (!state.devices.length) {
      $('devicesTable').innerHTML = '<div class="tableEmpty">Aucun appareil enregistré pour le moment.</div>';
      return;
    }
    var rows = state.devices.map(function (d) {
      var online = (Date.now() - d.lastSeen) < 90000;
      return '<tr>' +
        '<td>' + esc(shortId(d.id)) + '<br><small>' + esc(d.id) + '</small></td>' +
        '<td class="num">' + esc(fmtTime(d.firstSeen)) + '</td>' +
        '<td class="num">' + esc(fmtTime(d.lastSeen)) + '<br><small>' + esc(ago(d.lastSeen)) + '</small></td>' +
        '<td><span class="chip ' + (online ? 'live' : 'ended') + '">' + (online ? '● live' : 'vu') + '</span></td>' +
        '<td class="num">' + gmapsLink(d.lastLat, d.lastLng) +
        (d.posAt ? '<br><small>' + esc(ago(d.posAt)) + '</small>' : '') +
        '<br>' + posBadge(d.posSrc) + '</td>' +
        '<td class="num">' + esc(d.sessionCount) + '</td>' +
        '<td class="num">' + esc(d.reportCount) + '</td>' +
        '<td>' + esc(d.version || '—') + '</td>' +
        '<td>' + esc(d.platform || '—') + '</td>' +
        '</tr>';
    }).join('');
    $('devicesTable').innerHTML = '<table><thead><tr>' +
      '<th>Appareil</th><th>Première vue</th><th>Dernière vue</th><th>Statut</th>' +
      '<th>Dernière position</th><th>Sessions</th><th>Signalements</th><th>Version</th><th>Plateforme</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table>';
  }

  // ---------- détail d'une session ----------
  function openSession(id) {
    api('/session?id=' + encodeURIComponent(id)).then(function (d) {
      state.selectedSession = d;
      renderSessionDetail();
      if (d.points.length) {
        detailLayer.clearLayers();
        var trail = d.points.filter(function (p) { return p.lat != null && p.lng != null; })
          .map(function (p) { return [p.lat, p.lng]; });
        if (trail.length > 1) L.polyline(trail, { color: '#1e6bff', weight: 3, opacity: 0.65 }).addTo(detailLayer);
        if (trail.length) {
          L.marker(trail[trail.length - 1], {
            icon: L.divIcon({ className: '', html: '<div class="sdot"></div>', iconSize: [14, 14], iconAnchor: [7, 7] }),
            zIndexOffset: 900
          }).addTo(detailLayer);
          map.fitBounds(L.latLngBounds(trail).pad(0.3), { maxZoom: 16 });
        }
      }
      $('sessionDetail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }).catch(function (e) {
      if (e.status === 401) return authLost();
      alert('Erreur : ' + e.message);
    });
  }

  function closeSessionDetail() {
    state.selectedSession = null;
    state.confirmDelete = null;
    $('sessionDetail').classList.add('hidden');
    $('sessionDetail').innerHTML = '';
    detailLayer.clearLayers();
  }

  function doDeleteSession(btn) {
    var sel = state.selectedSession;
    if (!sel) return;
    var id = sel.session.id;
    btn.disabled = true;
    btn.textContent = 'Suppression…';
    api('/session/delete', { method: 'POST', body: { id: id, confirm: true } }).then(function (r) {
      var c = (r && r.deleted) || {};
      state.selectedSession = null;
      state.confirmDelete = null;
      detailLayer.clearLayers();
      $('sessionDetail').innerHTML = '<div class="detailHead"><b>Session supprimée</b>' +
        '<span><button id="closeDetail">Fermer</button></span></div>' +
        '<p class="footNote">Session ' + esc(id) + ' supprimée à ' + esc(fmtClock(Date.now())) + ' : ' +
        esc(c.reports || 0) + ' signalement(s), ' + esc(c.sessionPoints || 0) + ' point(s) de position' +
        (c.devices ? ' et l’appareil ' + esc(r.deviceId || '') : '') +
        ' retiré(s). Les autres données sont conservées.</p>';
      $('sessionDetail').classList.remove('hidden');
      refresh();
    }).catch(function (e) {
      if (e && e.status === 401) { authLost(); return; }
      btn.disabled = false;
      btn.textContent = 'Oui, supprimer';
      alert('Suppression impossible : ' + ((e && e.message) || 'erreur inconnue'));
    });
  }

  function renderSessionDetail() {
    var d = state.selectedSession;
    if (!d) return;
    var s = d.session;
    var active = (Date.now() - s.lastSeen) < 90000;
    var html = '<div class="detailHead"><b>Session ' + esc(shortId(s.id)) + '</b>' +
      '<span><span class="chip ' + (active ? 'live' : 'ended') + '">' + (active ? '● live' : 'terminée') + '</span> ' +
      '<button id="closeDetail">Fermer</button></span></div>' +
      '<div class="detailGrid">' +
        box('Identifiant session', s.id) +
        box('Appareil', s.deviceId) +
        box('Début', fmtTime(s.startedAt)) +
        box('Dernière activité', fmtTime(s.lastSeen) + ' (' + ago(s.lastSeen) + ')') +
        box('Durée', fmtDur(s.lastSeen - s.startedAt)) +
        box('Version / plateforme', (s.version || '—') + ' · ' + (s.platform || '—')) +
        box('Dernière position', gmapsLink(s.lastLat, s.lastLng) + (s.accuracy != null ? ' (±' + Math.round(s.accuracy) + ' m)' : '') +
          ' ' + posBadge(s.posSrc) + (active && s.heading != null ? ' · cap ' + Math.round(s.heading) + '°' : ''), true) +
        box('Signalements', String(s.reportCount)) +
        box('Points de trace (24 h)', String(d.points.length)) +
      '</div>';

    html += '<h4>Signalements envoyés par cette session (' + d.reports.length + ')</h4>';
    if (!d.reports.length) {
      html += '<p class="footNote">Aucun signalement.</p>';
    } else {
      html += '<ul class="repList">' + d.reports.map(function (r) {
        var t = typeOf(r.type);
        return '<li>' + t.icon + ' <b>' + esc(t.label) + '</b> · ' + esc(fmtTime(r.ts)) +
          ' · ' + esc(coords(r.lat, r.lng)) + ' ' + posBadge(r.posSrc) + '</li>';
      }).join('') + '</ul>';
    }

    html += '<h4>Derniers points de position</h4>';
    if (!d.points.length) {
      html += '<p class="footNote">Aucun point GPS (localisation désactivée ou refusée).</p>';
    } else {
      var pts = d.points.slice(-12).reverse();
      html += '<ul class="repList">' + pts.map(function (p) {
        return '<li>📍 ' + esc(fmtTime(p.ts)) + ' · ' + gmapsLink(p.lat, p.lng) +
          (p.accuracy != null ? ' · ±' + Math.round(p.accuracy) + ' m' : '') + ' ' + posBadge(p.posSrc) + '</li>';
      }).join('') + '</ul>';
    }

    if (state.confirmDelete === s.id) {
      html += '<div class="dangerRow" id="delSessionRow">' +
        '<div class="dangerTxt dangerOn"><b>Confirmer la suppression ?</b>' +
        '<span>Action définitive : la session ' + esc(s.id) + ', ses signalements, ses points de trace et son appareil ' +
        '(s’il n’a pas d’autre session) seront effacés. Les autres données sont conservées.</span></div>' +
        '<button id="delSessionYes" class="dangerBtn">Oui, supprimer</button>' +
        '<button id="delSessionNo" class="dangerBtn ghost">Annuler</button></div>';
    } else {
      html += '<div class="dangerRow" id="delSessionRow">' +
        '<div class="dangerTxt"><b>Supprimer cette session</b>' +
        '<span>Efface la session, ses signalements, ses points de trace et son appareil s’il n’a pas d’autre session. Les autres données sont conservées.</span></div>' +
        '<button id="delSessionBtn" class="dangerBtn">Supprimer…</button></div>';
    }

    $('sessionDetail').innerHTML = html;
    $('sessionDetail').classList.remove('hidden');
  }

  function box(k, v, raw) {
    return '<div class="box"><div class="k">' + esc(k) + '</div><div class="val">' + (raw ? v : esc(v)) + '</div></div>';
  }

  // ---------- état des serveurs ----------
  function renderServers(data) {
    var servers = (data && data.servers) || [];
    var down = servers.filter(function (s) { return !s.ok; }).length;
    $('srvTime').textContent = 'Vérifié à ' + fmtClock(data.checkedAt) + ' · ' +
      (down ? down + ' serveur' + (down > 1 ? 's' : '') + ' en difficulté' : 'tous les serveurs répondent');
    $('srvList').innerHTML = servers.map(function (s) {
      return '<div class="srv ' + (s.ok ? 'ok' : 'down') + '"><span class="srvDot"></span>' +
        '<div class="srvMain"><div class="srvName">' + esc(s.name) + '</div>' +
        '<div class="srvRole">' + esc(s.role) + '</div></div>' +
        '<div class="srvState">' + (s.ok ? 'En ligne · ' + s.ms + ' ms' : 'Indisponible' + (s.detail ? ' (' + esc(s.detail) + ')' : '')) + '</div></div>';
    }).join('');
  }

  function loadServers(fresh) {
    return fetch('/api/health' + (fresh ? '?fresh=1' : ''), { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(renderServers).catch(function (e) {
      $('srvTime').textContent = 'Contrôle impossible : ' + e.message;
      $('srvList').innerHTML = '<div class="srvEmpty">Impossible de joindre le contrôle d’état des serveurs.</div>';
    });
  }

  // ---------- état de la base de données ----------
  function fmtSize(b) {
    if (b == null) return 'non disponible';
    if (b < 1024 * 1024) return Math.max(1, Math.round(b / 1024)) + ' Ko';
    return (b / (1024 * 1024)).toFixed(2).replace('.', ',') + ' Mo';
  }

  function renderDb(d) {
    var ok = !!(d && d.ok);
    $('dbTime').textContent = (d && d.checkedAt) ? 'Vérifié à ' + fmtClock(d.checkedAt) : '—';
    var detail = ok ? 'Schéma complet · réponse en ' + d.ms + ' ms'
      : (d && d.error ? 'Injoignable : ' + esc(d.error)
        : (d && d.missingTables && d.missingTables.length ? 'Tables manquantes : ' + esc(d.missingTables.join(', ')) : 'Indisponible'));
    $('dbState').innerHTML = '<div class="srv ' + (ok ? 'ok' : 'down') + '"><span class="srvDot"></span>' +
      '<div class="srvMain"><div class="srvName">Base de données D1 (Cloudflare)</div>' +
      '<div class="srvRole">' + detail + '</div></div>' +
      '<div class="srvState">' + (ok ? 'En ligne' : 'Indisponible') + '</div></div>';
    if (!d || !d.checkedAt || !d.tables) { $('dbGrid').innerHTML = ''; $('dbBarFill').style.width = '0'; return; }
    var t = d.tables;
    var totalRows = ['reports', 'sessions', 'sessionPoints', 'devices'].reduce(function (s, k) {
      return s + (typeof t[k] === 'number' ? t[k] : 0);
    }, 0);
    var est = d.sizeSource === 'estimate' ? '≈ ' : '';
    var pct = (d.sizeBytes != null && d.limitBytes) ? Math.min(100, d.sizeBytes / d.limitBytes * 100) : null;
    $('dbBarFill').style.width = pct !== null ? Math.max(0.5, pct) + '%' : '0';
    $('dbBarFill').style.background = pct !== null && pct > 80 ? '#e53935' : '';
    var boxes = [
      ['Temps de réponse', d.ms + ' ms'],
      ['Stockage utilisé', d.sizeBytes != null ? est + fmtSize(d.sizeBytes) + (est ? ' (estimé)' : '') : 'non disponible'],
      ['Stockage restant', d.freeBytes != null ? (est ? '≈ ' : '') + fmtSize(d.freeBytes) + ' sur 500 Mo' : 'non disponible'],
      ['Part de l’offre gratuite D1', pct !== null ? (pct < 0.01 ? pct.toFixed(4) : pct.toFixed(2)).replace('.', ',') + ' % de 500 Mo' : '—'],
      ['Lignes au total', String(totalRows)],
      ['Signalements', String(t.reports != null ? t.reports : '—')],
      ['Sessions', String(t.sessions != null ? t.sessions : '—')],
      ['Points de position', String(t.sessionPoints != null ? t.sessionPoints : '—')],
      ['Appareils', String(t.devices != null ? t.devices : '—')],
      ['Dernier signalement', fmtTime(d.newestReportAt)],
      ['Dernière session', fmtTime(d.newestSessionAt)],
      ['Trace la plus ancienne', d.oldestPointAt ? fmtTime(d.oldestPointAt) + ' (' + ago(d.oldestPointAt) + ')' : '—']
    ];
    var w = d.writes;
    if (w) {
      var pctW = w.dailyLimit ? Math.round(w.today / w.dailyLimit * 1000) / 10 : null;
      var hist = (w.days || []).filter(function (x) { return x.day !== w.day; }).map(function (x) {
        return x.day.slice(8, 10) + '/' + x.day.slice(5, 7) + ' : ' + x.n;
      }).join(' · ');
      boxes.push(['Lignes D1 écrites aujourd’hui', w.today + ' / ' + w.dailyLimit + (pctW !== null ? ' (' + String(pctW).replace('.', ',') + ' %)' : '')]);
      boxes.push(['Lignes D1 écrites ce mois', w.monthUsed + ' / ' + w.monthlyLimit]);
      boxes.push(['Jours précédents', hist || '—']);
    }
    $('dbGrid').innerHTML = boxes.map(function (b) { return box(b[0], b[1]); }).join('');
  }

  function loadDb() {
    return api('/db').then(renderDb).catch(function (e) {
      if (e && e.status === 401) return;
      $('dbTime').textContent = 'Contrôle impossible';
      $('dbGrid').innerHTML = '';
    });
  }

  // ---------- remise à zéro de toutes les données ----------
  function renderResetIdle(msg) {
    $('resetRow').innerHTML = '<div class="dangerTxt"><b>Réinitialiser toutes les données</b><span>' +
      esc(msg || 'Efface signalements, sessions, traces de position, appareils et radars. La clé administrateur est conservée.') +
      '</span></div><button id="resetBtn" class="dangerBtn">Réinitialiser…</button>';
  }
  function showResetConfirm() {
    $('resetRow').innerHTML = '<div class="dangerTxt dangerOn"><b>Confirmer la suppression ?</b>' +
      '<span>Action définitive : tous les signalements, sessions, traces de position, appareils et radars sont effacés.</span></div>' +
      '<button id="resetYes" class="dangerBtn">Oui, tout effacer</button>' +
      '<button id="resetNo" class="dangerBtn ghost">Annuler</button>';
  }
  function doReset(btn) {
    btn.disabled = true;
    btn.textContent = 'Suppression…';
    api('/reset', { method: 'POST', body: { confirm: true } }).then(function (r) {
      var d = r.deleted || {};
      renderResetIdle('Données effacées à ' + fmtClock(Date.now()) + ' : ' +
        (d.reports || 0) + ' signalements, ' + (d.sessions || 0) + ' sessions, ' +
        (d.sessionPoints || 0) + ' points de position, ' + (d.devices || 0) + ' appareils, ' +
        (d.radars || 0) + ' radars retirés.');
      refresh();
    }).catch(function (e) {
      if (e && e.status === 401) { authLost(); return; }
      renderResetIdle('Échec de la remise à zéro : ' + ((e && e.message) || 'erreur inconnue'));
    });
  }
  $('resetRow').addEventListener('click', function (ev) {
    var t = ev.target;
    if (!t || !t.id) return;
    if (t.id === 'resetBtn') showResetConfirm();
    else if (t.id === 'resetNo') renderResetIdle();
    else if (t.id === 'resetYes') doReset(t);
  });

  // ---------- radars (data.gouv.fr) ----------
  function fmtDay(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }

  function renderRadars(d, justNow) {
    var meta = d && d.meta;
    var btn = $('radarsBtn');
    if (btn) {
      var busy = btn.getAttribute('data-busy') === '1';
      btn.disabled = busy;
      btn.textContent = busy ? 'Téléchargement…' : 'Télécharger depuis data.gouv.fr';
    }
    var st = $('radarsState'), grid = $('radarsGrid');
    if (!meta || !meta.count) {
      $('radarsTime').textContent = 'Aucune donnée en base';
      st.innerHTML = '<div class="srv down"><span class="srvDot"></span>' +
        '<div class="srvMain"><div class="srvName">Liste des radars fixes en France (ministère de l’Intérieur)</div>' +
        '<div class="srvRole">' + esc((d && d.error) || 'Aucune donnée en base. Un import automatique se fait au premier appel de l\'appli, ou cliquez sur « Télécharger depuis data.gouv.fr ».') + '</div></div>' +
        '<div class="srvState">' + (d && d.error ? 'Échec' : 'Absente') + '</div></div>';
      grid.innerHTML = '';
      return;
    }
    $('radarsTime').textContent = (justNow ? 'Téléchargé à ' : 'Dernier téléchargement à ') + fmtClock(meta.fetchedAt);
    st.innerHTML = '<div class="srv ok"><span class="srvDot"></span>' +
      '<div class="srvMain"><div class="srvName">' + esc(meta.datasetTitle || 'Liste des radars fixes en France') + '</div>' +
      '<div class="srvRole">' + esc(meta.source || 'data.gouv.fr') + ' · ' + meta.count + ' radars en base</div></div>' +
      '<div class="srvState">Installée</div></div>';
    var boxes = [
      ['Radars en base', String(meta.count)],
      ['Source mise à jour le', fmtDay(meta.datasetUpdatedAt)],
      ['Fichier CSV', (meta.resourceTitle || '—') + (meta.resourceUpdatedAt ? ' (' + fmtDay(meta.resourceUpdatedAt) + ')' : '')],
      ['Téléchargé le', fmtTime(meta.fetchedAt) + ' (' + ago(meta.fetchedAt) + ')'],
      ['Taille des données', fmtSize(meta.bytes)]
    ];
    (meta.types || []).forEach(function (t) {
      boxes.push([t.label + ' (' + t.code + ')', String(t.count)]);
    });
    grid.innerHTML = boxes.map(function (b) { return box(b[0], b[1]); }).join('');
  }

  function loadRadars() {
    return api('/radars').then(function (d) { renderRadars(d, false); }).catch(function (e) {
      if (e && e.status === 401) return;
      $('radarsTime').textContent = 'Contrôle impossible';
    });
  }

  function downloadRadars() {
    var btn = $('radarsBtn');
    if (btn && btn.getAttribute('data-busy') === '1') return;
    if (btn) { btn.setAttribute('data-busy', '1'); btn.disabled = true; btn.textContent = 'Téléchargement…'; }
    api('/radars/refresh', { method: 'POST' }).then(function (r) {
      if (btn) btn.removeAttribute('data-busy');
      renderRadars({ meta: r.meta }, true);
    }).catch(function (e) {
      if (btn) btn.removeAttribute('data-busy');
      if (e && e.status === 401) { authLost(); return; }
      loadRadars().then(function () {});
      var st = $('radarsState');
      st.innerHTML = '<div class="srv down"><span class="srvDot"></span>' +
        '<div class="srvMain"><div class="srvName">Téléchargement des radars</div>' +
        '<div class="srvRole">' + esc((e && e.message) || 'échec du téléchargement') + '</div></div>' +
        '<div class="srvState">Échec</div></div>';
    });
  }

  // ---------- rendu global ----------
  function renderAll() {
    renderStats();
    renderMap();
    renderReportsTable();
    renderSessionsTable();
    renderDevicesTable();
    if (state.selectedSession) {
      var still = state.sessions.filter(function (s) { return s.id === state.selectedSession.session.id; })[0];
      if (still) renderSessionDetail();
    }
  }

  function refresh() {
    return Promise.all([
      api('/overview'),
      api('/reports?limit=200'),
      api('/sessions?limit=100'),
      api('/devices?limit=100')
    ]).then(function (res) {
      state.overview = res[0];
      state.reports = res[1].reports || [];
      state.sessions = res[2].sessions || [];
      state.devices = res[3].devices || [];
      renderAll();
      $('lastUpdate').textContent = 'Mis à jour à ' + fmtClock(Date.now()) + (paused ? ' (pause)' : '');
      loadServers();
      loadDb();
      loadRadars();
    });
  }

  function authLost() {
    key = '';
    try { sessionStorage.removeItem(KEY_STORE); } catch (e) {}
    showView('loginView');
    $('loginMsg').textContent = 'Session administrateur expirée. Reconnectez-vous.';
  }

  function handleError(e) {
    if (e && e.status === 401) authLost();
    else $('lastUpdate').textContent = 'Erreur : ' + (e && e.message ? e.message : 'inconnue');
  }

  // ---------- événements ----------
  $('loginBtn').addEventListener('click', function () {
    var v = $('loginKey').value;
    if (!v) { $('loginMsg').textContent = 'Entrez la clé administrateur.'; return; }
    key = v;
    $('loginMsg').textContent = 'Connexion…';
    refresh().then(function () {
      try { sessionStorage.setItem(KEY_STORE, key); } catch (e) {}
      $('loginKey').value = '';
      $('loginMsg').textContent = '';
      showView('dashView');
    }).catch(function (e) {
      key = '';
      $('loginMsg').textContent = e.status === 401 ? 'Clé administrateur invalide.' : 'Erreur : ' + e.message;
    });
  });
  $('loginKey').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('loginBtn').click(); });

  $('setupBtn').addEventListener('click', function () {
    var k1 = $('setupKey').value, k2 = $('setupKey2').value;
    var msg = $('setupMsg');
    if (k1.length < 8) { msg.className = 'msg'; msg.textContent = 'La clé doit contenir au moins 8 caractères.'; return; }
    if (k1 !== k2) { msg.className = 'msg'; msg.textContent = 'Les deux clés ne sont pas identiques.'; return; }
    msg.className = 'msg ok';
    msg.textContent = 'Création de la clé…';
    api('/setup', { method: 'POST', body: { key: k1 } }).then(function () {
      key = k1;
      try { sessionStorage.setItem(KEY_STORE, key); } catch (e) {}
      $('setupKey').value = ''; $('setupKey2').value = '';
      return refresh();
    }).then(function () {
      showView('dashView');
    }).catch(function (e) {
      msg.className = 'msg';
      msg.textContent = 'Erreur : ' + e.message;
    });
  });

  $('logoutBtn').addEventListener('click', function () {
    authLost();
  });

  $('pauseBtn').addEventListener('click', function () {
    paused = !paused;
    $('pauseBtn').textContent = paused ? 'Reprendre' : 'Pause';
    if (!paused) refresh().catch(handleError);
  });

  $('fitBtn').addEventListener('click', fitMap);
  $('srvBtn').addEventListener('click', function () { loadServers(true); });
  $('dbBtn').addEventListener('click', loadDb);
  $('radarsBtn').addEventListener('click', downloadRadars);

  $('tabs').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-tab]');
    if (!btn) return;
    var tab = btn.getAttribute('data-tab');
    Array.prototype.forEach.call($('tabs').querySelectorAll('button'), function (b) {
      b.classList.toggle('active', b === btn);
    });
    ['reports', 'sessions', 'devices'].forEach(function (name) {
      $('tab-' + name).classList.toggle('hidden', name !== tab);
    });
  });

  $('reportsTable').addEventListener('click', function (e) {
    if (e.target.closest('a.mapLink')) return;
    var row = e.target.closest('tr.clickRow, button.miniBtn');
    if (!row) return;
    var lat = parseFloat(row.getAttribute('data-lat'));
    var lng = parseFloat(row.getAttribute('data-lng'));
    if (!isFinite(lat) || !isFinite(lng)) return;
    map.setView([lat, lng], 16);
    document.querySelector('.mapCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  $('sessionsTable').addEventListener('click', function (e) {
    var btn = e.target.closest('button.openSession');
    if (!btn) return;
    openSession(btn.getAttribute('data-id'));
  });

  $('sessionDetail').addEventListener('click', function (e) {
    var t = e.target.closest('button');
    if (!t) return;
    if (t.id === 'closeDetail') closeSessionDetail();
    else if (t.id === 'delSessionBtn') {
      if (!state.selectedSession) return;
      state.confirmDelete = state.selectedSession.session.id;
      renderSessionDetail();
    } else if (t.id === 'delSessionNo') {
      state.confirmDelete = null;
      renderSessionDetail();
    } else if (t.id === 'delSessionYes') {
      doDeleteSession(t);
    }
  });

  // ---------- démarrage ----------
  function boot() {
    api('/status').then(function (st) {
      if (!st.configured) { showView('setupView'); return; }
      if (!key) { showView('loginView'); return; }
      refresh().then(function () {
        showView('dashView');
      }).catch(function () {
        key = '';
        try { sessionStorage.removeItem(KEY_STORE); } catch (e) {}
        showView('loginView');
      });
    }).catch(function (e) {
      showView('loginView');
      $('loginMsg').textContent = 'Serveur indisponible : ' + e.message;
    });
  }

  setInterval(function () {
    if (!key || paused) return;
    if (document.hidden || $('dashView').classList.contains('hidden')) return;
    refresh().catch(handleError);
  }, 10000);

  boot();
})();
