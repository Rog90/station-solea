'use strict';
// Station Soléa — serveur : horaires officiels + temps réel Soléa et TER, infos trafic, météo, page compatible.
// Aucun horaire n'est inventé : sans donnée officielle, le tableau n'affiche rien.
process.env.TZ = 'Europe/Paris'; // heures du calendrier sans fuseau et journées entières
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const ICAL = require('ical.js');
const AdmZip = require('adm-zip');
const { transit_realtime: RT } = require('gtfs-realtime-bindings');

const PORT = process.env.PORT || 3000;
const CITY = process.env.CITY || 'Mulhouse';
// Adresses des données ouvertes : modifiables par variables d'environnement si elles changent.
const URLS = {
  sncfGtfs: process.env.SNCF_GTFS_URL || 'https://eu.ftp.opendatasoft.com/sncf/plandata/Export_OpenData_SNCF_GTFS_NewTripId.zip',
  soleaGtfs: process.env.SOLEA_GTFS_URL || 'https://transport.data.gouv.fr/resources/80787/download',
  soleaRt: process.env.SOLEA_RT_URL || 'https://proxy.transport.data.gouv.fr/resource/solea-mulhouse-gtfs-rt',
  soleaAlerts: process.env.SOLEA_ALERTS_URL || 'https://proxy.transport.data.gouv.fr/resource/solea-mulhouse-gtfs-rt-service-alert',
  sncfAlerts: process.env.SNCF_ALERTS_URL || 'https://proxy.transport.data.gouv.fr/resource/sncf-gtfs-rt-service-alerts',
  sncfRt: process.env.SNCF_RT_URL || 'https://proxy.transport.data.gouv.fr/resource/sncf-gtfs-rt-trip-updates'
};

// Les identifiants (t1, c7...) sont ceux de la page. stop = nom d'arrêt Soléa, route = ligne.
const WATCH = {
  t1: { stop: 'Porte Jeune', route: '1' }, t2: { stop: 'Porte Jeune', route: '2' }, t3: { stop: 'Porte Jeune', route: '3' },
  t1r: { stop: 'République', route: '1' },
  c6: { stop: 'Anvers', route: 'C6' }, c7: { stop: 'Anvers', route: 'C7' }, b16: { stop: 'Anvers', route: '16' },
  g5: { stop: 'Gare Centrale', route: 'C5' }, g7: { stop: 'Gare Centrale', route: 'C7' },
  g10: { stop: 'Gare Centrale', route: '10' }, g11: { stop: 'Gare Centrale', route: '11' }
};
// TER au départ de Mulhouse-Ville (code UIC 87182063). Un train est rangé selon les gares qu'il dessert ensuite,
// reconnues par leur nom dans les horaires officiels.
const MULHOUSE = '87182063';
const TER = [
  { id: 'ter-st', name: 'Strasbourg', match: /^strasbourg/ },
  { id: 'ter-ba', name: 'Bâle · Saint-Louis', match: /^(bale|basel|saintlouis)/ },
  { id: 'ter-be', name: 'Belfort', match: /^belfort/ }
];
const COMPAT = [['ter-st', 'TER Strasbourg'], ['ter-ba', 'TER Bâle / St-Louis'], ['ter-be', 'TER Belfort'],
  ['t1', 'Tram 1 - Porte Jeune'], ['t2', 'Tram 2 - Porte Jeune'], ['t3', 'Tram 3 - Porte Jeune'], ['t1r', 'Tram 1 - République'],
  ['c6', 'Bus C6 - Anvers'], ['c7', 'Bus C7 - Anvers'], ['b16', 'Bus 16 - Anvers'],
  ['g5', 'Bus C5 - Gare'], ['g7', 'Bus C7 - Gare'], ['g10', 'Bus 10 - Gare'], ['g11', 'Bus 11 - Gare']];

const state = { status: {}, routes: {}, trips: {}, stopIdx: {}, terDebug: [], soleaRaw: [], soleaSample: [],
  alerts: { solea: [], sncf: [] }, terTrips: new Map(), rt: { solea: [], sncf: [] },
  plan: { solea: null, sncf: null }, terStops: {} };
for (const k of ['solea_horaires', 'sncf_horaires', 'solea', 'sncf', 'solea_alertes', 'sncf_alertes']) state.status[k] = { ok: false, err: 'pas encore chargé' };
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
const num = x => x == null ? 0 : typeof x === 'number' ? x : x.toNumber ? x.toNumber() : Number(x);
async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(25000), redirect: 'follow', headers: { 'user-agent': 'station-solea/1.0' } });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' sur ' + url);
  return Buffer.from(await r.arrayBuffer());
}

// ---------- Horaires officiels (GTFS) ----------
// Lit un fichier CSV ligne par ligne sans tout garder en mémoire (stop_times.txt est volumineux).
function each(zip, name, fn) {
  const e = zip.getEntry(name); if (!e) return;
  const txt = e.getData().toString('utf8'); let pos = 0, head = null;
  while (pos < txt.length) {
    let end = txt.indexOf('\n', pos); if (end < 0) end = txt.length;
    let line = txt.slice(pos, end); pos = end + 1;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (!line) continue;
    let v;
    if (line.includes('"')) { v = []; let f = '', q = false;
      for (let i = 0; i < line.length; i++) { const c = line[i];
        if (q) { if (c === '"') { if (line[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
        else if (c === '"') q = true; else if (c === ',') { v.push(f); f = ''; } else f += c; }
      v.push(f);
    } else v = line.split(',');
    if (!head) { head = {}; v.forEach((k, i) => { head[k.replace(/^\uFEFF/, '').trim()] = i; }); continue; }
    fn(k => v[head[k]] || '');
  }
}
const secs = t => { const [h, m, s] = t.split(':').map(Number); return h * 3600 + m * 60 + (s || 0); };
function calendar(zip) {
  const base = [], exc = new Map();
  each(zip, 'calendar.txt', g => base.push({ id: g('service_id'), from: g('start_date'), to: g('end_date'),
    days: ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].map(d => g(d) === '1') }));
  each(zip, 'calendar_dates.txt', g => { const d = g('date'); if (!exc.has(d)) exc.set(d, []); exc.get(d).push([g('service_id'), g('exception_type')]); });
  return { base, exc };
}
// Services qui circulent un jour donné (AAAAMMJJ) : les exceptions couvrent les jours fériés et les vacances.
function activeServices(cal, ymd) {
  const wd = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6))).getUTCDay();
  const on = new Set(cal.base.filter(c => c.days[wd] && c.from <= ymd && ymd <= c.to).map(c => c.id));
  for (const [id, type] of cal.exc.get(ymd) || []) type === '1' ? on.add(id) : on.delete(id);
  return on;
}
const paris = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' });
const parts = t => Object.fromEntries(paris.formatToParts(t).map(p => [p.type, p.value]));
// Les heures GTFS se comptent depuis « midi moins 12 h » (juste même lors des changements d'heure).
function dayStart(ymd) {
  const noon = Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6), 12);
  return noon - (+parts(noon).hour - 12) * 3600e3 - 12 * 3600e3;
}
function days(now) {
  const p = parts(now), noon = Date.UTC(+p.year, +p.month - 1, +p.day, 12);
  return [-1, 0, 1, 2].map(n => new Date(noon + n * 864e5).toISOString().slice(0, 10).replace(/-/g, ''));
}

async function loadSolea() {
  const zip = new AdmZip(await get(URLS.soleaGtfs));
  const routes = {}, trips = {}, stopIdx = {}, names = {};
  each(zip, 'routes.txt', g => { routes[g('route_id')] = g('route_short_name') || g('route_long_name'); });
  each(zip, 'trips.txt', g => { trips[g('trip_id')] = [g('route_id'), g('trip_headsign'), g('service_id')]; });
  each(zip, 'stops.txt', g => {
    names[g('stop_id')] = g('stop_name'); const n = norm(g('stop_name'));
    for (const id in WATCH) if (n.includes(norm(WATCH[id].stop))) (stopIdx[g('stop_id')] = stopIdx[g('stop_id')] || []).push(id);
  });
  const found = [], last = {};
  each(zip, 'stop_times.txt', g => {
    const trip = g('trip_id'), seq = +g('stop_sequence'), stop = g('stop_id');
    if (!last[trip] || seq > last[trip].seq) last[trip] = { seq, stop };
    const ids = stopIdx[stop]; if (!ids || g('pickup_type') === '1') return;
    const t = trips[trip], time = g('departure_time') || g('arrival_time'); if (!t || !time) return;
    for (const id of ids) if (routeOk(routes[t[0]] || '', WATCH[id].route)) found.push({ id, trip, seq, secs: secs(time), service: t[2], head: t[1] });
  });
  const items = found.filter(x => x.seq < last[x.trip].seq); // pas de départ depuis le terminus
  items.forEach(x => { if (!x.head) x.head = names[last[x.trip].stop] || ''; });
  Object.assign(state, { routes, trips, stopIdx });
  state.plan.solea = { cal: calendar(zip), items };
  state.status.solea_horaires = { ok: true, ts: Date.now(), passages: items.length,
    par_ligne: Object.fromEntries(Object.keys(WATCH).map(id => [id, items.filter(x => x.id === id).length])) };
}

async function loadSncf() {
  const zip = new AdmZip(await get(URLS.sncfGtfs));
  const terStops = {}, trips = {};
  each(zip, 'stops.txt', g => {
    const code = (g('stop_id').match(/(\d{8})$/) || [])[1]; if (!code) return;
    for (const t of TER) if (t.match.test(norm(g('stop_name')))) terStops[code] = t.id;
  });
  // Trains TER qui s'arrêtent à Mulhouse, puis première gare surveillée desservie ensuite.
  each(zip, 'stop_times.txt', g => {
    const stop = g('stop_id'); if (!stop.includes('TER-' + MULHOUSE) || g('pickup_type') === '1') return;
    const time = g('departure_time'); if (time) trips[g('trip_id')] = { seq: +g('stop_sequence'), secs: secs(time), id: null, at: Infinity };
  });
  each(zip, 'stop_times.txt', g => {
    const t = trips[g('trip_id')]; if (!t) return;
    const seq = +g('stop_sequence'), id = terStops[g('stop_id').slice(-8)];
    if (id && seq > t.seq && seq < t.at) { t.id = id; t.at = seq; }
  });
  const items = [];
  each(zip, 'trips.txt', g => {
    const t = trips[g('trip_id')]; if (!t || !t.id) return;
    items.push({ id: t.id, trip: g('trip_id'), secs: t.secs, service: g('service_id'), head: TER.find(x => x.id === t.id).name });
    state.terTrips.set(tripKey(g('trip_id')), { id: t.id });
  });
  state.terStops = terStops;
  state.plan.sncf = { cal: calendar(zip), items };
  state.status.sncf_horaires = { ok: true, ts: Date.now(), passages: items.length,
    par_direction: Object.fromEntries(TER.map(g => [g.id, items.filter(x => x.id === g.id).length])) };
}
async function loadPlan(net) {
  try { await (net === 'solea' ? loadSolea() : loadSncf()); }
  catch (e) { // on garde les horaires déjà chargés
    state.status[net + '_horaires'] = { ok: false, ts: Date.now(), err: String(e.message || e) };
    if (!state.plan[net]) setTimeout(() => loadPlan(net), 60000);
  }
}
const routeOk = (short, want) => { const a = norm(short), b = norm(want); return a === b || a === 't' + b || a === 'tram' + b || a === 'bus' + b || a === 'ligne' + b; };
// Le temps réel Soléa peut nommer les lignes « SITRAM:Line:C6 » et les arrêts « SITRAM:StopPoint:12 ».
const lineName = (...ids) => ids.map(i => state.routes[i]).find(Boolean) || (String(ids[0] || '').match(/^SITRAM:Line:(.+)$/) || [])[1] || '';
const stopIds = id => state.stopIdx[id] || state.stopIdx[String(id).replace(/^SITRAM:StopPoint:/, '')];

// ---------- Temps réel ----------
function update(id, trip, u, cancelled, head) {
  const tm = u && (u.departure || u.arrival), t = tm && num(tm.time) ? num(tm.time) * 1000 : 0, d = tm ? num(tm.delay) : 0;
  if (!t && !d && !cancelled) return null;
  return { id, trip: tripKey(trip), h: head, t, d, s: t ? t - d * 1000 : 0, x: cancelled };
}
function soleaRt(feed) {
  const out = [];
  for (const e of feed.entity) {
    const tu = e.tripUpdate; if (!tu || !tu.trip) continue;
    const tr = state.trips[tu.trip.tripId] || [], route = lineName(tu.trip.routeId, tr[0]);
    const cancelled = tu.trip.scheduleRelationship === 3, ups = tu.stopTimeUpdate || [];
    for (const u of ups) for (const id of stopIds(u.stopId) || []) if (routeOk(route, WATCH[id].route)) {
      const x = update(id, tu.trip.tripId, u, cancelled || u.scheduleRelationship === 1, tr[1] || ''); if (x) out.push(x);
    }
    if (cancelled && !ups.length) for (const id in WATCH) out.push(update(id, tu.trip.tripId, null, true, ''));
  }
  return out;
}
function sncfRt(feed) {
  const out = []; state.terDebug = [];
  for (const e of feed.entity) {
    const tu = e.tripUpdate; if (!tu) continue;
    const trip = (tu.trip && tu.trip.tripId) || e.id, cancelled = !!tu.trip && tu.trip.scheduleRelationship === 3;
    const ups = tu.stopTimeUpdate || [], i = ups.findIndex(u => (u.stopId || '').includes('TER-' + MULHOUSE));
    let g = (state.terTrips.get(tripKey(trip)) || {}).id;
    if (i >= 0 && !g) for (const u of ups.slice(i + 1)) if ((g = state.terStops[(u.stopId || '').slice(-8)])) break;
    if (!g || (i < 0 && !(cancelled && !ups.length))) continue;
    state.terTrips.set(tripKey(trip), { id: g });
    const x = update(g, trip, ups[i], cancelled || (i >= 0 && ups[i].scheduleRelationship === 1), TER.find(t => t.id === g).name);
    if (x) out.push(x);
    if (state.terDebug.length < 25) state.terDebug.push({ trip, direction: g, supprime: !!(x && x.x), retard_s: x ? x.d : 0 });
  }
  return out;
}
async function pollRt(net) {
  try {
    const feed = RT.FeedMessage.decode(await get(URLS[net + 'Rt']));
    state.rt[net] = (net === 'solea' ? soleaRt : sncfRt)(feed);
    state.status[net] = { ok: true, ts: Date.now(), entities: feed.entity.length, passages: state.rt[net].length };
    if (net === 'solea') state.soleaSample = feed.entity.filter(e => e.tripUpdate).slice(0, 3).map(({ tripUpdate: u }) => ({
      trip_id: u.trip.tripId, route_id: u.trip.routeId, trajet_connu: !!state.trips[u.trip.tripId],
      stop_ids: (u.stopTimeUpdate || []).slice(0, 5).map(x => x.stopId) }));
  } catch (e) { state.status[net] = { ok: false, ts: Date.now(), err: String(e.message || e) }; }
}

// ---------- Tableau : horaires officiels corrigés par le temps réel ----------
function board(now = Date.now()) {
  const out = {}; [...Object.keys(WATCH), ...TER.map(g => g.id)].forEach(id => { out[id] = []; });
  for (const net of ['solea', 'sncf']) {
    const fresh = Date.now() - (state.status[net].ts || 0) < 300e3 && state.status[net].ok;
    const rt = fresh ? state.rt[net] : [], used = new Set(), plan = state.plan[net];
    const byId = {}; rt.forEach(r => (byId[r.id] = byId[r.id] || []).push(r));
    for (const day of plan ? days(now) : []) {
      const on = activeServices(plan.cal, day), start = dayStart(day);
      for (const p of plan.items) {
        if (!on.has(p.service)) continue;
        const s = start + p.secs * 1000; if (s < now - 3 * 3600e3 || s > now + 36 * 3600e3) continue;
        const key = tripKey(p.trip), list = byId[p.id] || [];
        const r = list.find(r => !used.has(r) && r.trip === key && (!r.s || Math.abs(r.s - s) < 3 * 3600e3))
          || list.find(r => !used.has(r) && r.s && Math.abs(r.s - s) <= 90e3 && (!r.h || norm(r.h) === norm(p.head)));
        if (!r) { out[p.id].push({ t: s, h: p.head, d: 0 }); continue; }
        used.add(r);
        const t = r.x ? s : r.t || s + r.d * 1000;
        out[p.id].push({ t, h: p.head, d: r.x ? 0 : Math.round((t - s) / 1000), x: r.x || undefined, rt: true });
      }
    }
    for (const r of rt) if (!used.has(r) && r.t) out[r.id].push({ t: r.x ? r.s : r.t, h: r.h, d: r.x ? 0 : r.d, x: r.x || undefined, rt: true });
  }
  for (const id in out) { // prochains départs, six au maximum par direction
    const n = {};
    out[id] = out[id].filter(x => x.t > now - 60000).sort((a, b) => a.t - b.t).filter(x => (n[x.h] = (n[x.h] || 0) + 1) <= 6);
  }
  return out;
}

// ---------- Infos trafic (GTFS-RT Service Alerts) ----------
const tripKey = id => (String(id || '').match(/^OCESN\d+[A-Z]?/) || [String(id || '')])[0];
function text(ts) {
  const l = (ts && ts.translation) || [];
  const x = l.find(y => String(y.language || '').startsWith('fr')) || l[0];
  return String((x && x.text) || '')
    .replace(/<(br|\/p|\/li)[^>]*>/gi, ' ').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (m, n) => n < 0x110000 ? String.fromCodePoint(+n) : m)
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}
// En cours, ou qui commence dans les 12 heures.
function period(a) {
  const l = a.activePeriod || [], now = Date.now();
  if (!l.length) return { from: 0, to: 0 };
  for (const p of l) {
    const from = num(p.start) * 1000, to = num(p.end) * 1000;
    if (from <= now + 12 * 3600e3 && (!to || to >= now)) return { from, to };
  }
  return null;
}
function soleaTargets(e) {
  const route = e.routeId || (e.trip && (e.trip.routeId || (state.trips[e.trip.tripId] || [])[0]));
  if (route) { // les codes d'arrêt de ce flux ne correspondent pas toujours : la ligne prime
    const short = lineName(route); if (!short) return [];
    return Object.keys(WATCH).filter(id => routeOk(short, WATCH[id].route));
  }
  if (e.stopId) return state.stopIdx[e.stopId] || [];
  return e.agencyId ? Object.keys(WATCH) : []; // tout le réseau
}
function sncfTargets(e) {
  const here = (e.stopId || '').includes(MULHOUSE);
  if (e.trip && e.trip.tripId) {
    const known = state.terTrips.get(tripKey(e.trip.tripId));
    return known ? [known.id] : here ? TER.map(g => g.id) : [];
  }
  return here ? TER.map(g => g.id) : [];
}
function readAlerts(feed, targets, network) {
  const out = new Map();
  for (const e of feed.entity) {
    const a = e.alert; if (!a) continue;
    const p = period(a); if (!p) continue;
    const all = !!network && !(a.informedEntity || []).length; // sans cible : message pour tout le réseau
    const ids = all ? network : [...new Set((a.informedEntity || []).flatMap(targets))]; if (!ids.length) continue;
    const title = text(a.headerText), desc = text(a.descriptionText); if (!title && !desc) continue;
    const k = title + '|' + desc, old = out.get(k); // même message répété : on le regroupe
    if (old) old.ids = [...new Set(old.ids.concat(ids))];
    else out.set(k, { title: title || desc.slice(0, 90), desc: desc.slice(0, 600), ids, all, from: p.from, to: p.to });
  }
  return [...out.values()];
}
async function pollAlerts(net, url, targets) {
  const key = net + '_alertes';
  try {
    const feed = RT.FeedMessage.decode(await get(url));
    state.alerts[net] = readAlerts(feed, targets, net === 'solea' ? Object.keys(WATCH) : null);
    if (net === 'solea') state.soleaRaw = feed.entity.filter(e => e.alert).slice(0, 10).map(({ alert: a }) => ({
      titre: text(a.headerText), en_cours: !!period(a),
      cibles: (a.informedEntity || []).slice(0, 5).map(e => {
        const route = e.routeId || (e.trip && e.trip.routeId) || '';
        return { route_id: route, ligne: lineName(route) || null, stop_id: e.stopId || '' };
      })
    }));
    state.status[key] = { ok: true, ts: Date.now(), entities: feed.entity.length, retenues: state.alerts[net].length };
  } catch (e) { state.status[key] = { ok: false, ts: Date.now(), err: String(e.message || e) }; }
}
// Une alerte terminée disparaît même si le flux ne répond plus.
const alerts = () => [...state.alerts.solea, ...state.alerts.sncf].filter(a => !a.to || a.to > Date.now());
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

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
  const now = Date.now(), dep = board(now); let rows = '';
  for (const [id, label] of COMPAT) {
    const a = dep[id].filter(x => x.t > now - 20000).slice(0, 3);
    const first = a.findIndex(x => !x.x), hm = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
    const txt = a.length ? a.map((x, i) => x.x ? '<span class="x"><s>' + hm(x.t) + '</s> supprimé</span>' : (x.t - now < 3600e3 ? Math.max(0, Math.round((x.t - now) / 60000)) + ' min' : hm(x.t)) + (x.d >= 60 ? ' <span class="x">(+' + Math.round(x.d / 60) + ')</span>' : '') + (i === first && x.h ? ' <small>vers ' + esc(x.h) + '</small>' : '')).join(' &middot; ') : '--';
    rows += `<tr><td>${label}</td><td>${txt}</td></tr>`;
  }
  const names = Object.fromEntries(COMPAT);
  const info = alerts().map(a => `<p class="x">&#9888; <b>${esc(a.all ? 'Réseau Soléa' : a.ids.map(i => names[i] || i).join(', '))}</b> : ${esc(a.title)}</p>`).join('');
  let w = '';
  try {
    const d = await weather(CITY), i = d.hourly.findIndex(x => x.t >= d.now), h = d.hourly[Math.max(i, 0)];
    w = `<p class="w">${d.city} : ${Math.round(h.temp)} &deg;C, ${WMO(h.code)} &middot; pluie ${h.rain}/${h.n} modeles &middot; fiabilite ${h.agree}</p>`;
  } catch (e) { w = '<p class="w">Meteo indisponible</p>'; }
  const hh = new Date(now).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
  const live = (state.status.solea.ok ? 'Soléa OK' : 'Soléa hors ligne') + ' / ' + (state.status.sncf.ok ? 'SNCF OK' : 'SNCF hors ligne');
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta http-equiv="refresh" content="30"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Station Soléa</title><style>body{background:#0e1a28;color:#e8f0f8;font-family:Arial,sans-serif;margin:0;padding:12px}h1{font-size:44px;margin:0}table{width:100%;border-collapse:collapse;margin-top:10px}td{font-size:22px;padding:8px 6px;border-top:1px solid #2a4560}td+td{text-align:right;font-weight:bold}small{font-weight:normal;color:#9fb4c8}.w{font-size:22px;color:#ffc857}.s{color:#9fb4c8;font-size:14px}.x{color:#ff8a70}</style></head><body><h1>${hh}</h1>${w}${info}<table>${rows}</table><p class="s">${live} - mise a jour automatique toutes les 30 s</p></body></html>`;
}

// ---------- Espace personnel : rendez-vous (calendrier iCal) et tâches (Todoist), protégés par un code ----------
const APP_CODE = process.env.APP_CODE || '', TODOIST = (process.env.TODOIST_TOKEN || '').trim();
const ICS_URLS = (process.env.ICS_URL || '').split(/\s+/).filter(Boolean).map(u => u.replace(/^webcal:/i, 'https:'));
const fails = [];
const hash = s => crypto.createHash('sha256').update(s).digest();
// Renvoie 200 si le code est bon. Après 10 erreurs en 15 minutes, tout essai est bloqué.
function access(req) {
  if (APP_CODE.length < 6) return 503;
  while (fails.length && fails[0] < Date.now() - 15 * 60e3) fails.shift();
  if (fails.length >= 10) return 429;
  let code = ''; try { code = decodeURIComponent(req.headers['x-code'] || ''); } catch (e) {}
  if (!code) return 401;
  if (crypto.timingSafeEqual(hash(code), hash(APP_CODE))) return 200;
  fails.push(Date.now()); return 401;
}
// Développe les événements (répétitions et exceptions comprises) entre deux dates.
function readIcs(text, from, to) {
  const root = new ICAL.Component(ICAL.parse(text)), out = [], main = new Map(), moved = [];
  for (const v of root.getAllSubcomponents('vevent')) {
    const e = new ICAL.Event(v);
    if (e.isRecurrenceException()) moved.push(e); else main.set(e.uid, e);
  }
  for (const x of moved) main.has(x.uid) ? main.get(x.uid).relateException(x) : main.set(x.uid + x.recurrenceId, x);
  const add = (item, start, end) => {
    if (String(item.component.getFirstPropertyValue('status')).toUpperCase() === 'CANCELLED') return;
    const a = start.toJSDate().getTime(), b = end ? end.toJSDate().getTime() : a;
    if (Math.max(b, a + 1) <= from || a >= to) return;
    out.push({ start: a, end: b, allDay: start.isDate, title: String(item.summary || '(sans titre)').slice(0, 200), place: String(item.location || '').slice(0, 200) });
  };
  for (const e of main.values()) {
    if (!e.isRecurring()) { add(e, e.startDate, e.endDate); continue; }
    const it = e.iterator();
    for (let i = 0, next; i < 20000 && (next = it.next()); i++) {
      if (next.toJSDate().getTime() >= to) break;
      const o = e.getOccurrenceDetails(next); add(o.item, o.startDate, o.endDate);
    }
  }
  return out;
}
let calCache = null;
async function calendarEvents() {
  if (calCache && Date.now() - calCache.ts < 3e5) return calCache.v;
  const now = Date.now(), all = [];
  for (const url of ICS_URLS) {
    let text;
    try { text = (await get(url)).toString('utf8'); }
    catch (e) { throw new Error('Calendrier injoignable : vérifiez ICS_URL'); } // ne jamais afficher l'adresse secrète
    all.push(...readIcs(text, now - 40 * 864e5, now + 100 * 864e5));
  }
  const v = all.sort((a, b) => a.start - b.start); calCache = { ts: Date.now(), v }; return v;
}
async function todoist(route, body, method) {
  const r = await fetch('https://api.todoist.com/api/v1' + route, { method: method || 'GET', signal: AbortSignal.timeout(15000),
    headers: { authorization: 'Bearer ' + TODOIST, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error('Todoist : erreur ' + r.status);
  return r.status === 204 ? null : r.json();
}
async function todayTasks() {
  const j = await todoist('/tasks/filter?limit=100&query=' + encodeURIComponent('today | overdue'));
  return (j.results || []).map(t => ({ id: t.id, content: t.content, due: t.due && t.due.date, priority: t.priority }));
}
function readBody(req) {
  return new Promise((ok, ko) => { let s = ''; req.on('data', c => { s += c; if (s.length > 4000) { ko(new Error('Trop long')); req.destroy(); } });
    req.on('end', () => { try { ok(JSON.parse(s || '{}')); } catch (e) { ko(new Error('Requête invalide')); } }); req.on('error', ko); });
}
async function perso(req, u, res) {
  const send = (c, v) => { res.writeHead(c, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(v)); };
  const code = access(req);
  if (code !== 200) return send(code, { error: code === 503 ? 'non configuré' : code === 429 ? 'trop d\'essais' : 'code' });
  if (req.method === 'POST') {
    const body = await readBody(req);
    if (!TODOIST) return send(400, { error: 'Todoist non configuré' });
    if (u.pathname === '/api/tasks/add' && String(body.content || '').trim()) await todoist('/tasks', { content: String(body.content).trim().slice(0, 400), due_string: 'today' }, 'POST');
    else if (u.pathname === '/api/tasks/close' && /^[\w-]{1,64}$/.test(body.id || '')) await todoist('/tasks/' + body.id + '/close', null, 'POST');
    else return send(400, { error: 'Requête invalide' });
    return send(200, { ok: true });
  }
  const out = { calendar: { configured: ICS_URLS.length > 0, events: [] }, tasks: { todoist: !!TODOIST, items: [] } };
  await Promise.all([
    calendarEvents().then(v => { out.calendar.events = v; }).catch(e => { out.calendar.error = /injoignable/.test(e.message) ? e.message : 'Calendrier illisible'; }),
    TODOIST ? todayTasks().then(v => { out.tasks.items = v; }).catch(e => { out.tasks.error = String(e.message); }) : null
  ]);
  send(200, out);
}
const ICON = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAMAAAADACAIAAADdvvtQAAAES0lEQVR4Xu3dQU7bUBRG4VB1AbCHMmALMOnSO2ENDFgEW6gqS1FUwDy/k8T3v5xviu3k2cfPCbbg5vbX40Ga9WN2RekfAxJiQEIMSIgBCTEgIQYkxICEGJAQAxJiQEIMSIgBCTEgIQYkxICEGJAQAxJiQEIMSIgBCTEgIQYkxICEGJAQAxJiQEIMSIgBCTEgIQYkxICEGJCQn2jtMt5en8u8lw3u7p82LF3STfSfuAvt5r3cklIDapPOqcSMIj8DtazncIgcV15AXetZxI0uLKC4/Tsha4xJAWXtWSJopDEBBe3Ts0gZb0ZAKXvzvCJGHRBQxH68kPpjDwhIlVUPqP4peGnF90D1gFScAQkpHVDx2ftqKu+H0gGpvvjngV4eftffy+seXv7kDsEZSIgBCTEgIQYkxICEGJAQAxJiQEIMSIgBCTEgIQYkxICEGJAQAxJiQEIMSIgBCTEgIQYkxICEGJAQAxJiQEIMSIgBCTEgIQYkxICEGJAQAxJiQEIMSIgBCTEgIQYkxICEGJAQAxJiQEIMSIgBCTEgIQYkJP6frUT/p5IGnIGEGJAQAxJiQEIMSIgBCTEgIQYkxICEGJAQAxJiQELib6auuLt/ev/Tt9dntMMG7PW6u+gZ0IeHcLH86EIZ7fW6O2p4CVs5ikcjy2w1ss2RZbJ0C2j8CI0vOWJ8a+NLRmgV0NZjs3X5z2zdztblK+sT0NxRmVvr1NwW5tYqqE9A2kWTgMgJnbhuHU0C0l4MSIgBCTEgIQYkxICENAmI3BxNXLeOJgFpL30CmptI5tY6NbeFubUK6hPQxFM+5zqKW7ezdfnKWgW0qaHzHsXxrY0vGaFbQIMNXeIojmxzZJksPR9pXY7T9Z9N3ut1d3Rz++txx5f/Ur9TdgJ5XuDSGl7CdE0GJKR6QJVn7+sovgeqB6TiAgIqfgpeVP2xBwT02Rfy9urXcziEBPQNG4qoJymgb9VQSj1hAX2ThoLqyQuofUNZ9UQG1LihuHoOh/L3wta1uVOWmM6i+s3UQaEl5XZz1CSgzx4DKnKEPuy7yHuDmgS0PgPteKjKvrFzyfhNNLFjPY0/7x91CCj0A9Dg07fFdQhoxb7Tz6LCe7ic+IBWpp86R27lneROn4vsgNL3/iJ6FNkBFb94naozHZ5XcEDRJ+5/cseSGlDi71fWJ6HQhlIDCrp49b6QRQYUerJ+KXFceQElXrzGJ6G4hvICCr14jTeUJSyguBN0QtYYwwJqMP0s2vxaKCmgiLsW43rc34gJKGti51LGGxNQm4tXs0/TGQGlnI7nFTHqpEdauz5ZHD2ujBnos28uPb7LvB9F0LjC/sjmsmcj5vY5Qekskmago2Uvx+3rL78HJI4o6TOQCoqcgVSHAQkxICEGJMSAhBiQEAMSYkBCDEiIAQkxICEGJMSAhBiQEAMSYkBCDEiIAQkxICEGJMSAhBiQEAMSYkBC/gIcKAC3Q1nGjQAAAABJRU5ErkJggg==', 'base64');
const MANIFEST = JSON.stringify({ name: 'Station Soléa', short_name: 'Soléa', start_url: '/', display: 'standalone', background_color: '#10243a', theme_color: '#10243a', icons: [{ src: '/icon.png', sizes: '192x192', type: 'image/png' }] });

// ---------- Serveur HTTP ----------
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (c, t, b) => { res.writeHead(c, { 'content-type': t + '; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'no-store' }); res.end(b); };
  try {
    if (u.pathname === '/api/perso' || u.pathname.startsWith('/api/tasks/')) return await perso(req, u, res);
    if (u.pathname === '/manifest.webmanifest') return send(200, 'application/manifest+json', MANIFEST);
    if (u.pathname === '/icon.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(ICON); }
    if (u.pathname === '/api/departures') {
      const now = Date.now();
      return send(200, 'application/json', JSON.stringify({ now, status: state.status, departures: board(now), alerts: alerts() }));
    }
    if (u.pathname === '/api/weather') return send(200, 'application/json', JSON.stringify(await weather(u.searchParams.get('city') || CITY)));
    if (u.pathname === '/api/debug') return send(200, 'application/json', JSON.stringify({ status: state.status, alertes_solea_brutes: state.soleaRaw, horaires_solea_echantillon: state.soleaSample, urls: URLS, arrets_solea_reconnus: state.stopIdx, ter_mulhouse: state.terDebug, alertes: alerts() }, null, 2));
    if (u.pathname === '/compat') return send(200, 'text/html', await compat());
    if (u.pathname === '/' || u.pathname === '/index.html') return send(200, 'text/html', fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
    send(404, 'text/plain', 'Introuvable');
  } catch (e) { send(502, 'application/json', JSON.stringify({ error: String(e.message || e) })); }
}).listen(PORT, () => console.log('Station Soléa sur le port ' + PORT));

// Horaires officiels d'abord, puis temps réel et alertes. Rechargés toutes les 12 h.
(async () => {
  await loadPlan('solea'); pollRt('solea');
  await loadPlan('sncf'); await pollRt('sncf'); sncfAlerts();
})();
setInterval(() => pollRt('solea'), 30000); setInterval(() => pollRt('sncf'), 60000);
setInterval(async () => { await loadPlan('solea'); await loadPlan('sncf'); }, 12 * 3600e3);
const soleaAlerts = () => pollAlerts('solea', URLS.soleaAlerts, soleaTargets), sncfAlerts = () => pollAlerts('sncf', URLS.sncfAlerts, sncfTargets);
soleaAlerts();
setInterval(soleaAlerts, 60000); setInterval(sncfAlerts, 120000);
