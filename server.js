'use strict';
// Station Soléa — serveur : horaires réels Soléa + TER, météo multi-modèles, page compatible.
const http = require('http'), fs = require('fs'), path = require('path');
const AdmZip = require('adm-zip');
const { transit_realtime: RT } = require('gtfs-realtime-bindings');

const PORT = process.env.PORT || 3000;
const CITY = process.env.CITY || 'Mulhouse';
// Adresses des données ouvertes : modifiables par variables d'environnement si elles changent.
const URLS = {
  soleaGtfs: process.env.SOLEA_GTFS_URL || 'https://transport.data.gouv.fr/resources/80787/download',
  soleaRt: process.env.SOLEA_RT_URL || 'https://transport.data.gouv.fr/resources/80789/download',
  sncfRt: process.env.SNCF_RT_URL || 'https://proxy.transport.data.gouv.fr/resource/sncf-all-gtfs-rt-trip-updates'
};

// Les identifiants (t1, c7...) sont ceux de la page. stop = nom d'arrêt Soléa, route = ligne.
const WATCH = {
  t1: { stop: 'Porte Jeune', route: '1' }, t2: { stop: 'Porte Jeune', route: '2' }, t3: { stop: 'Porte Jeune', route: '3' },
  t1r: { stop: 'République', route: '1' },
  c6: { stop: 'Anvers', route: 'C6' }, c7: { stop: 'Anvers', route: 'C7' }, b16: { stop: 'Anvers', route: '16' },
  g5: { stop: 'Gare Centrale', route: 'C5' }, g7: { stop: 'Gare Centrale', route: 'C7' },
  g10: { stop: 'Gare Centrale', route: '10' }, g11: { stop: 'Gare Centrale', route: '11' }
};
// TER au départ de Mulhouse-Ville (code UIC 87182063). Un train est rangé selon les gares qu'il dessert ensuite.
const MULHOUSE = '87182063';
const TER = [
  { id: 'ter-st', name: 'Strasbourg', codes: ['87212027'] },
  { id: 'ter-ba', name: 'Bâle · Saint-Louis', codes: ['87182139'] },
  { id: 'ter-be', name: 'Belfort', codes: (process.env.BELFORT_CODES || '87184001').split(',') } // à vérifier avec /api/debug
];
const COMPAT = [['ter-st', 'TER Strasbourg'], ['ter-ba', 'TER Bâle / St-Louis'], ['ter-be', 'TER Belfort'],
  ['t1', 'Tram 1 - Porte Jeune'], ['t2', 'Tram 2 - Porte Jeune'], ['t3', 'Tram 3 - Porte Jeune'], ['t1r', 'Tram 1 - République'],
  ['c6', 'Bus C6 - Anvers'], ['c7', 'Bus C7 - Anvers'], ['b16', 'Bus 16 - Anvers'],
  ['g5', 'Bus C5 - Gare'], ['g7', 'Bus C7 - Gare'], ['g10', 'Bus 10 - Gare'], ['g11', 'Bus 11 - Gare']];

const state = { dep: {}, status: { solea: { ok: false, err: 'pas encore chargé' }, sncf: { ok: false, err: 'pas encore chargé' } },
  routes: {}, trips: {}, stopIdx: {}, staticOk: false, terDebug: [] };

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
const num = x => x == null ? 0 : typeof x === 'number' ? x : x.toNumber ? x.toNumber() : Number(x);
async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(25000), redirect: 'follow', headers: { 'user-agent': 'station-solea/1.0' } });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' sur ' + url);
  return Buffer.from(await r.arrayBuffer());
}
function csv(txt) {
  const rows = []; let r = [], f = '', q = false;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (q) { if (c === '"') { if (txt[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { r.push(f); f = ''; }
    else if (c === '\n') { r.push(f.replace(/\r$/, '')); rows.push(r); r = []; f = ''; }
    else f += c;
  }
  if (f || r.length) { r.push(f); rows.push(r); }
  const h = rows.shift().map(s => s.replace(/^\uFEFF/, ''));
  return rows.map(x => Object.fromEntries(h.map((k, j) => [k, x[j]])));
}

// ---------- Soléa ----------
async function loadSolea() {
  const zip = new AdmZip(await get(URLS.soleaGtfs));
  const rd = n => { const e = zip.getEntry(n); return e ? csv(e.getData().toString('utf8')) : []; };
  const stops = rd('stops.txt');
  state.routes = {}; rd('routes.txt').forEach(r => { state.routes[r.route_id] = r.route_short_name || r.route_long_name; });
  state.trips = {}; rd('trips.txt').forEach(t => { state.trips[t.trip_id] = [t.route_id, t.trip_headsign]; });
  state.stopIdx = {};
  for (const id in WATCH) {
    const n = norm(WATCH[id].stop);
    stops.forEach(s => { if (norm(s.stop_name).includes(n)) (state.stopIdx[s.stop_id] = state.stopIdx[s.stop_id] || []).push(id); });
  }
  state.staticOk = true;
}
const routeOk = (short, want) => { const a = norm(short), b = norm(want); return a === b || a === 't' + b || a === 'tram' + b || a === 'bus' + b || a === 'ligne' + b; };
function soleaDeps(feed) {
  const out = {}; for (const id in WATCH) out[id] = [];
  for (const e of feed.entity) {
    const tu = e.tripUpdate; if (!tu || !tu.trip) continue;
    const tr = state.trips[tu.trip.tripId] || [];
    const route = state.routes[tu.trip.routeId || tr[0]] || '', head = tr[1] || '';
    for (const u of tu.stopTimeUpdate || []) {
      if (u.scheduleRelationship === 1) continue; // arrêt supprimé
      const ids = state.stopIdx[u.stopId]; if (!ids) continue;
      const tm = u.departure || u.arrival; if (!tm || !tm.time) continue;
      for (const id of ids) if (routeOk(route, WATCH[id].route)) out[id].push({ t: num(tm.time) * 1000, h: head, d: num(tm.delay) });
    }
  }
  for (const id in out) out[id].sort((a, b) => a.t - b.t);
  return out;
}
async function pollSolea() {
  try {
    if (!state.staticOk) await loadSolea();
    const feed = RT.FeedMessage.decode(await get(URLS.soleaRt));
    Object.assign(state.dep, soleaDeps(feed));
    state.status.solea = { ok: true, ts: Date.now(), entities: feed.entity.length, stops: Object.keys(state.stopIdx).length };
  } catch (e) { state.status.solea = { ok: false, ts: Date.now(), err: String(e.message || e) }; }
}

// ---------- SNCF / TER ----------
function terDeps(feed) {
  const out = {}; TER.forEach(g => { out[g.id] = []; }); state.terDebug = [];
  for (const e of feed.entity) {
    const tu = e.tripUpdate; if (!tu || (tu.trip && tu.trip.scheduleRelationship === 3)) continue; // 3 = supprimé
    const ups = tu.stopTimeUpdate || [];
    const i = ups.findIndex(u => (u.stopId || '').includes(MULHOUSE)); if (i < 0) continue;
    const tm = ups[i].departure || ups[i].arrival; if (!tm || !tm.time) continue;
    const t = num(tm.time) * 1000, later = ups.slice(i + 1).map(x => x.stopId || '');
    if (state.terDebug.length < 25) state.terDebug.push({ trip: tu.trip && tu.trip.tripId, depart: new Date(t).toISOString(), prochains_arrets: later.slice(0, 8) });
    const joined = later.join('|');
    for (const g of TER) if (g.codes.some(c => joined.includes(c))) { out[g.id].push({ t, h: g.name, d: num(tm.delay) }); break; }
  }
  for (const id in out) out[id].sort((a, b) => a.t - b.t);
  return out;
}
async function pollSncf() {
  try {
    const feed = RT.FeedMessage.decode(await get(URLS.sncfRt));
    Object.assign(state.dep, terDeps(feed));
    state.status.sncf = { ok: true, ts: Date.now(), entities: feed.entity.length, trains_mulhouse: state.terDebug.length };
  } catch (e) { state.status.sncf = { ok: false, ts: Date.now(), err: String(e.message || e) }; }
}

// ---------- Météo (Open-Meteo : Météo-France + DWD ICON + ECMWF IFS) ----------
const WM = ['meteofrance_seamless', 'icon_seamless', 'ecmwf_ifs025'];
const wc = new Map();
async function jget(u) { const r = await fetch(u, { signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }
async function weather(city) {
  const k = norm(city), c = wc.get(k); if (c && Date.now() - c.ts < 6e5) return c.v;
  const g = ((await jget('https://geocoding-api.open-meteo.com/v1/search?count=1&language=fr&name=' + encodeURIComponent(city))).results || [])[0];
  if (!g) throw new Error('Ville introuvable');
  let j, models;
  for (const ms of [WM, WM.slice(0, 2)]) {
    try { models = ms; j = await jget(`https://api.open-meteo.com/v1/forecast?latitude=${g.latitude}&longitude=${g.longitude}&hourly=temperature_2m,precipitation,weather_code&models=${ms.join(',')}&timezone=auto&forecast_days=3`); break; } catch (e) { if (ms.length === 2) throw e; }
  }
  const H = j.hourly, hourly = [];
  H.time.forEach((t, i) => {
    const T = [], P = []; let code = null;
    for (const m of models) {
      const a = H['temperature_2m_' + m] && H['temperature_2m_' + m][i], b = H['precipitation_' + m] && H['precipitation_' + m][i], d = H['weather_code_' + m] && H['weather_code_' + m][i];
      if (a != null) T.push(a); if (b != null) P.push(b); if (code == null && d != null) code = d;
    }
    if (!T.length) return;
    const n = P.length, rain = P.filter(p => p >= 0.2).length, sp = T.length > 1 ? Math.max(...T) - Math.min(...T) : 0, minor = Math.min(rain, n - rain);
    const agree = T.length < 2 ? 'moyen' : (sp <= 2 && minor === 0) ? 'élevé' : (sp <= 4 && minor <= 1) ? 'moyen' : 'faible';
    hourly.push({ t, temp: T[0], rain, n, code: code == null ? 0 : code, spread: Math.round(sp * 10) / 10, agree });
  });
  const now = new Date(Date.now() + (j.utc_offset_seconds || 0) * 1000).toISOString().slice(0, 13) + ':00';
  const v = { query: city, city: g.name, country: g.country, now, hourly,
    source: models.length === 3 ? 'Météo-France (AROME/ARPEGE) · DWD ICON · ECMWF IFS, via Open-Meteo' : 'Météo-France · DWD ICON, via Open-Meteo' };
  wc.set(k, { ts: Date.now(), v }); return v;
}

// ---------- Page compatible vieux appareils (HTML simple, sans JavaScript) ----------
const WMO = c => c < 1 ? 'Degage' : c < 3 ? 'Nuageux' : c < 4 ? 'Couvert' : c < 49 ? 'Brouillard' : c < 68 ? 'Pluie' : c < 78 ? 'Neige' : c < 83 ? 'Averses' : 'Orage';
async function compat() {
  const now = Date.now(); let rows = '';
  for (const [id, label] of COMPAT) {
    const a = (state.dep[id] || []).filter(x => x.t > now - 20000).slice(0, 3);
    const txt = a.length ? a.map((x, i) => Math.max(0, Math.round((x.t - now) / 60000)) + ' min' + (x.d >= 120 ? ' (+' + Math.round(x.d / 60) + ')' : '') + (i === 0 && x.h ? ' <small>vers ' + x.h + '</small>' : '')).join(' &middot; ') : '--';
    rows += `<tr><td>${label}</td><td>${txt}</td></tr>`;
  }
  let w = '';
  try {
    const d = await weather(CITY), i = d.hourly.findIndex(x => x.t >= d.now), h = d.hourly[Math.max(i, 0)];
    w = `<p class="w">${d.city} : ${Math.round(h.temp)} &deg;C, ${WMO(h.code)} &middot; pluie ${h.rain}/${h.n} modeles &middot; fiabilite ${h.agree}</p>`;
  } catch (e) { w = '<p class="w">Meteo indisponible</p>'; }
  const hh = new Date(now).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
  const live = (state.status.solea.ok ? 'Soléa OK' : 'Soléa hors ligne') + ' / ' + (state.status.sncf.ok ? 'SNCF OK' : 'SNCF hors ligne');
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta http-equiv="refresh" content="30"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Station Soléa</title><style>body{background:#0e1a28;color:#e8f0f8;font-family:Arial,sans-serif;margin:0;padding:12px}h1{font-size:44px;margin:0}table{width:100%;border-collapse:collapse;margin-top:10px}td{font-size:22px;padding:8px 6px;border-top:1px solid #2a4560}td+td{text-align:right;font-weight:bold}small{font-weight:normal;color:#9fb4c8}.w{font-size:22px;color:#ffc857}.s{color:#9fb4c8;font-size:14px}</style></head><body><h1>${hh}</h1>${w}<table>${rows}</table><p class="s">${live} - mise a jour automatique toutes les 30 s</p></body></html>`;
}

// ---------- Serveur HTTP ----------
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (c, t, b) => { res.writeHead(c, { 'content-type': t + '; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'no-store' }); res.end(b); };
  try {
    if (u.pathname === '/api/departures') {
      const now = Date.now(), dep = {};
      for (const id in state.dep) dep[id] = state.dep[id].filter(x => x.t > now - 60000).slice(0, 6);
      return send(200, 'application/json', JSON.stringify({ now, status: state.status, departures: dep }));
    }
    if (u.pathname === '/api/weather') return send(200, 'application/json', JSON.stringify(await weather(u.searchParams.get('city') || CITY)));
    if (u.pathname === '/api/debug') return send(200, 'application/json', JSON.stringify({ status: state.status, urls: URLS, arrets_solea_reconnus: state.stopIdx, ter_mulhouse: state.terDebug }, null, 2));
    if (u.pathname === '/compat') return send(200, 'text/html', await compat());
    if (u.pathname === '/' || u.pathname === '/index.html') return send(200, 'text/html', fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
    send(404, 'text/plain', 'Introuvable');
  } catch (e) { send(502, 'application/json', JSON.stringify({ error: String(e.message || e) })); }
}).listen(PORT, () => console.log('Station Soléa sur le port ' + PORT));

pollSolea(); pollSncf();
setInterval(pollSolea, 30000); setInterval(pollSncf, 60000);
setInterval(() => { state.staticOk = false; }, 12 * 3600e3); // recharge les horaires théoriques deux fois par jour
