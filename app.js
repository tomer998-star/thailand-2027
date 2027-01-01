'use strict';
{
const API = ['localhost', '127.0.0.1'].includes(location.hostname) ? location.origin + '/api' : 'https://api.github.com';
const ROUNDS = 600000, LOCK_AFTER = 10 * 60e3, app = document.getElementById('app');
const enc = new TextEncoder(), dec = new TextDecoder();

// ---------- בניית דף. טקסט נכנס תמיד כטקסט, אף פעם לא כ-HTML
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') for (const [a, b] of Object.entries(v)) e.style.setProperty(a, b);
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids.flat(9).filter(x => x !== undefined && x !== null && x !== false && x !== '' && x !== 0));
  return e;
}
const ICON = { plan: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', book: 'M3 13l18-7-5 14-4-6z', see: 'M4 7h16v4a2 2 0 000 4v3H4v-3a2 2 0 000-4z', lists: 'M4 6l2 2 3-4M4 15l2 2 3-4M13 7h7M13 16h7', money: 'M3 6h18v12H3zM3 10h18M7 15h3', docs: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6' };
function icon(d) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', d); s.append(p); return s;
}
let toastTimer;
function toast(text) {
  document.getElementById('toast')?.remove();
  (document.querySelector('dialog[open]') || document.body).append(h('div', { id: 'toast', role: 'status' }, text));
  clearTimeout(toastTimer); toastTimer = setTimeout(() => document.getElementById('toast')?.remove(), 2600);
}
const copy = text => navigator.clipboard.writeText(text).then(() => toast('הועתק'), () => toast('ההעתקה נכשלה'));

// ---------- הצפנה. הקישור והעותק שבטלפון נפתחים רק עם קוד הכניסה
const b64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s); };
const un64 = s => Uint8Array.from(atob(s.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function deriveKey(code, salt) {
  const raw = await crypto.subtle.importKey('raw', enc.encode(code.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ROUNDS }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv, data: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes) };
}
const unseal = async x => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: x.iv }, key, x.data));

const dbReady = new Promise((ok, no) => {
  const r = indexedDB.open('thailand', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const kv = async (mode, run) => { const s = (await dbReady).transaction('kv', mode).objectStore('kv'), r = run(s); return new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); };
const put = async (k, bytes) => { const x = await seal(bytes); await kv('readwrite', s => s.put(x, k)); };
const get = async k => { const x = await kv('readonly', s => s.get(k)); return x && unseal(x).catch(() => undefined); };

// ---------- מצב
let key, auth, payload, tab = 'plan', day, hiddenAt = 0, syncing = false, again = false, status = '', rates, baht = '100';
let state = { rev: 0, base: null, trip: null, files: {} };   // files: נתיב -> sha
const persist = () => put('state', enc.encode(JSON.stringify(state)));

async function api(path, options = {}) {
  const r = await fetch(API + path, { cache: 'no-store', ...options, signal: AbortSignal.timeout(options.slow || 30000), headers: { Authorization: 'Bearer ' + auth.t, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
  if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { code: r.status });
  return r.json();
}
const repo = path => `/repos/${auth.r}${path}`;
const filePath = p => p.split('/').map(encodeURIComponent).join('/');

async function sync() {
  if (!key) return;
  if (syncing) { again = true; return; }
  const s = state; syncing = true; setStatus('מסנכרן…');
  const live = () => { if (!key || s !== state) throw Object.assign(new Error('locked'), { locked: true }); };
  try {
    for (let attempt = 0; ; attempt++) {
      const file = await api(repo('/contents/trip.json'));
      const remote = JSON.parse(dec.decode(un64(file.content)));
      live();
      if (remote.rev < s.rev) break;            // תשובה ישנה מהשרת
      const merged = s.trip ? merge(s.base ?? {}, s.trip, remote.trip) : remote.trip;
      const changed = !same(merged, s.trip);
      s.trip = structuredClone(merged);
      let rev = remote.rev;
      if (!same(merged, remote.trip)) {
        try {
          rev++;
          await api(repo('/contents/trip.json'), { method: 'PUT', body: JSON.stringify({ message: 'עדכון מהטלפון', sha: file.sha, content: b64(enc.encode(JSON.stringify({ rev, trip: merged }))) }) });
        } catch (e) { if ([409, 422].includes(e.code) && attempt < 4) continue; throw e; }
      }
      live();
      s.base = structuredClone(merged); s.rev = rev;
      await persist();
      if (changed) render();
      break;
    }
    await syncFiles(live);
    setStatus('מעודכן ' + new Date().toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }));
  } catch (e) {
    if (e.locked || !key) again ||= !!key;
    else setStatus(e.code === 401 ? 'החיבור פג. צריך קישור חדש מהמחשב' : e.code ? 'הסנכרון נכשל (' + e.code + ')' : 'בלי חיבור, השינויים נשמרו בטלפון');
  }
  syncing = false;
  if (again) { again = false; sync(); }
}
async function syncFiles(live) {
  const tree = (await api(repo('/git/trees/main?recursive=1'))).tree.filter(x => x.type === 'blob' && /^(docs|pages)\//.test(x.path));
  const files = Object.fromEntries(tree.map(x => [x.path, x.sha])), differ = !same(files, state.files);
  live();
  state.files = files;
  if (differ) { await persist(); if (tab === 'docs') render(); }
  const have = new Set(await kv('readonly', s => s.getAllKeys())), want = new Set(Object.values(files));
  const missing = [...want].filter(s => !have.has('b' + s));
  for (const [i, sha] of missing.entries()) { setStatus(`מוריד מסמכים ${i + 1}/${missing.length}`); await blob(sha); live(); }
  for (const k of have) if (k[0] === 'b' && !want.has(k.slice(1))) await kv('readwrite', s => s.delete(k));
}
async function blob(sha) {
  const saved = await get('b' + sha);
  if (saved) return saved;
  const bytes = un64((await api(repo('/git/blobs/' + sha), { slow: 120e3 })).content);
  await put('b' + sha, bytes); return bytes;
}
function setStatus(t) { status = t; const e = document.getElementById('sync'); if (e) e.textContent = t; }
let pushTimer;
async function change(edit) {
  edit(state.trip); render();
  try { await persist(); } catch { toast('השמירה בטלפון נכשלה'); }
  clearTimeout(pushTimer); pushTimer = setTimeout(sync, 800);
}

// ---------- כניסה
function gate(error) {
  key = auth = undefined; state = { rev: 0, base: null, trip: null, files: {} };
  document.querySelector('dialog')?.remove();
  const box = h('div', { class: 'gate' }), err = h('p', { class: 'err', role: 'alert' }, error);
  const head = [h('img', { src: 'icon.png', alt: '' }), h('h1', null, 'Thailand 2027')];
  if (!payload) {
    const area = h('textarea', { id: 'link', rows: 3, dir: 'ltr', 'aria-label': 'הקישור מהמחשב', placeholder: 'https://…' });
    box.append(...head, h('p', null, 'סרוק את הקוד שבמסך "טלפון" בתוכנה במחשב, או הדבק כאן את הקישור.'), area, err,
      h('button', { class: 'btn', onclick: () => { if (take(area.value)) gate(); else err.textContent = 'זה לא הקישור מהתוכנה.'; } }, 'המשך'));
  } else {
    const code = h('input', { id: 'code', type: 'password', autocomplete: 'current-password', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', 'aria-label': 'קוד כניסה' }), go = h('button', { class: 'btn' }, 'כניסה');
    box.append(...head, h('form', { style: { display: 'grid', gap: '14px' }, onsubmit: async e => {
      e.preventDefault(); go.disabled = true; go.textContent = 'פותח…'; err.textContent = '';
      try { await unlock(code.value); } catch (x) { err.textContent = x.name === 'OperationError' ? 'הקוד לא נכון.' : 'הפתיחה נכשלה. נסה שוב.'; go.disabled = false; go.textContent = 'כניסה'; code.select(); }
    } }, h('p', null, 'קוד כניסה'), code, h('label', { class: 'tick' }, h('input', { type: 'checkbox', onchange: e => { code.type = e.target.checked ? 'text' : 'password'; } }), 'הצגת הקוד'), err, go),
      h('button', { class: 'link', onclick: () => { payload = undefined; gate(); } }, 'יש לי קישור חדש'));
  }
  app.replaceChildren(box);
}
function take(text) {
  const m = text.trim().match(/(?:#|^)([A-Za-z0-9_-]{80,})$/);
  if (!m) return false;
  payload = m[1];
  try { localStorage.setItem('link', payload); } catch {}
  return true;
}
async function unlock(code) {
  const bytes = un64(payload), k = await deriveKey(code, bytes.slice(0, 16));
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(16, 28) }, k, bytes.slice(28));
  auth = JSON.parse(dec.decode(plain)); key = k;
  const saved = await get('state').catch(() => undefined);
  if (saved) state = JSON.parse(dec.decode(saved));
  else if (await kv('readonly', s => s.count())) await kv('readwrite', s => s.clear());  // נשמר עם קוד קודם
  render(); sync(); loadRates();
  navigator.storage?.persist?.().catch(() => {});   // שהדפדפן לא ימחק את העותק שבטלפון
}

// ---------- תאריכים. הכול נשמר ב-UTC ומוצג לפי שעון המקום
const TH = 'Asia/Bangkok';
const fmt = (d, o, zone = TH) => new Intl.DateTimeFormat('he-IL', { timeZone: zone, hourCycle: 'h23', ...o }).format(new Date(d));
const hm = (d, zone) => fmt(d, { hour: '2-digit', minute: '2-digit' }, zone);
const dayKey = (d, zone = TH) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
const nice = (d, zone) => fmt(d, { weekday: 'long', day: 'numeric', month: 'numeric' }, zone);
const iso = d => d.toISOString().replace(/\.\d+Z$/, 'Z');
const fromLocal = s => s ? iso(new Date((s.length === 10 ? s + 'T00:00' : s) + ':00+07:00')) : undefined;
const toLocal = d => d ? dayKey(d) + 'T' + hm(d) : '';
const mins = t => { const [a, b] = t.split(':').map(Number); return a * 60 + b; };
const addMin = (d, m) => new Date(new Date(d).getTime() + m * 60e3);
const CITY = { 'פוקט': '--phuket', 'קוסמוי': '--samui', 'בנגקוק': '--bangkok' };
const cityIn = s => Object.keys(CITY).find(c => (s || '').includes(c));
const tint = c => ({ '--c': `var(${CITY[c] || '--tint'})` });
const money = (n, c, digits = 2) => new Intl.NumberFormat('he-IL', { style: 'currency', currency: c || 'USD', minimumFractionDigits: Number.isInteger(n) ? 0 : digits, maximumFractionDigits: digits }).format(n);
const T = () => state.trip, list = k => T()[k] || [];
const flights = () => [...T().flights].sort((a, b) => a.departure < b.departure ? -1 : 1);
const items = k => T().items.filter(i => i.kind === k).sort((a, b) => (a.start || '9') < (b.start || '9') ? -1 : 1);
const domestic = f => f.from.timeZone === f.to.timeZone;
const arrive = f => addMin(f.departure, domestic(f) ? -90 : -180);
const travel = f => f.travelMinutes ?? (f.from.code === 'BKK' ? 90 : undefined);

function tripDays() {
  const f = flights(); if (!f.length) return list('plan').map(p => p.day);
  const end = dayKey(f.at(-1).departure), out = [];
  for (let d = new Date(dayKey(f[0].departure) + 'T12:00:00Z'); dayKey(d) <= end && out.length < 90; d = addMin(d, 1440)) out.push(dayKey(d));
  return out;
}
function cityOn(k) {
  const hotel = items('hotel').find(i => i.status === 'booked' && i.start && i.end && dayKey(i.start) <= k && k < dayKey(i.end));
  return cityIn(hotel?.place) || cityIn(flights().filter(f => dayKey(f.arrival, f.to.timeZone) <= k).at(-1)?.to.city);
}
function agenda(k) {
  const rows = [], add = (d, zone, title, detail, hot, open) => { if (dayKey(d, zone) === k) rows.push({ time: hm(d, zone), title, detail, hot, open }); };
  const note = (i, name) => i.info?.find(r => r.title === name)?.text || i.place;
  let flying = false;
  for (const f of flights()) {
    const z = f.from.timeZone, open = () => { tab = 'book'; render(); document.getElementById('flight-' + f.id)?.scrollIntoView(); };
    if (dayKey(f.departure, z) === k) flying = true;
    if (travel(f)) add(addMin(arrive(f), -travel(f)), z, 'לצאת לשדה התעופה', f.from.name, false, open);
    add(arrive(f), z, 'להיות בשדה התעופה', f.from.name + (f.from.terminal ? ', טרמינל ' + f.from.terminal : ''), false, open);
    add(f.departure, z, 'המראה ל' + f.to.city, f.airline + ' ' + f.number + (f.seat ? ', מושב ' + f.seat : ''), true, open);
    add(f.arrival, f.to.timeZone, 'נחיתה ב' + f.to.city, f.to.name, true, open);
  }
  const booked = T().items.filter(i => i.status === 'booked' && i.start), taken = new Set(booked.map(i => i.planID).filter(Boolean));
  const entries = (list('plan').find(p => p.day === k)?.entries || []).filter(e => !taken.has(e.id) && !(e.kind === 'leg' && flying));
  for (const e of entries) rows.push({ time: e.time, title: e.title, detail: e.detail, book: e.book, hot: e.book, open: () => editEntry(k, e) });
  for (const i of booked) {
    if (i.kind === 'attraction') { add(i.start, TH, i.title, i.notes || i.place, true, () => editItem(i)); continue; }
    if (dayKey(i.start) === k && !entries.some(e => e.kind === 'checkin')) rows.push({ time: '14:00', title: 'צ׳ק-אין: ' + i.title, detail: note(i, 'צ׳ק-אין'), open: () => editItem(i) });
    if (i.end && dayKey(i.end) === k && !entries.some(e => e.kind === 'checkout')) rows.push({ time: '11:00', title: 'צ׳ק-אאוט: ' + i.title, detail: note(i, 'צ׳ק-אאוט'), open: () => editItem(i) });
  }
  return rows.sort((a, b) => mins(a.time) - mins(b.time));
}

// ---------- עריכה. כל טופס בנוי מרשימת שדות
function sheet(title, fields, value, save, remove) {
  const inputs = {}, d = h('dialog', { 'aria-label': title, onclose: () => d.remove() });
  const field = f => {
    const id = 'f-' + f.k, v = value[f.k]; let e;
    if (f.type === 'check') { e = h('input', { id, type: 'checkbox', checked: !!v }); inputs[f.k] = () => e.checked || (f.keep ? false : undefined); return h('label', { class: 'tick' }, e, f.label); }
    if (f.type === 'select') { e = h('select', { id }, f.options.map(([a, b]) => h('option', { value: a, selected: a === v }, b))); inputs[f.k] = () => e.value; }
    else if (f.type === 'long') { e = h('textarea', { id, rows: 3 }); e.value = v ?? ''; inputs[f.k] = () => e.value.trim(); }
    else {
      const kind = { num: 'text', when: 'datetime-local', date: 'date', time: 'time' }[f.type] || 'text';
      e = h('input', { id, type: kind, inputmode: f.type === 'num' && 'decimal', required: !!f.must });
      e.value = f.type === 'when' ? toLocal(v) : f.type === 'date' ? (v ? dayKey(v) : '') : v ?? '';
      const before = e.value;
      inputs[f.k] = () => {
        const s = e.value.trim();
        if (f.type === 'when' || f.type === 'date') return s === before ? v : fromLocal(s);
        if (f.type !== 'num') return s || (f.opt ? undefined : '');
        if (!s) return undefined;
        const n = Number(s.replace(/,/g, ''));
        if (!Number.isFinite(n) || n < 0) { e.focus(); throw new Error('הסכום לא תקין'); }
        return n;
      };
    }
    return h('label', { for: id }, f.label, e);
  };
  const body = fields.map(field);
  let sure = false;
  d.append(h('form', { onsubmit: e => {
    e.preventDefault(); const out = {};
    try { for (const f of fields) out[f.k] = inputs[f.k](); } catch (x) { return toast(x.message); }
    d.close(); change(t => save(out, t)); toast('נשמר');
  } }, h('h2', { style: { 'margin-top': '0' } }, title), body, h('div', { class: 'row wrap', style: { 'margin-top': '20px' } },
    h('button', { class: 'btn main' }, 'שמירה'), h('button', { class: 'btn', type: 'button', onclick: () => d.close() }, 'ביטול'),
    remove && h('button', { class: 'btn bad', type: 'button', onclick: e => { if (!sure) { sure = true; e.target.textContent = 'למחוק? לחץ שוב'; return; } d.close(); change(remove); } }, 'מחיקה'))));
  document.body.append(d); d.showModal();
}
const assign = (target, out) => { for (const [k, v] of Object.entries(out)) if (v === undefined) delete target[k]; else target[k] = v; return target; };
const uuid = () => crypto.randomUUID().toUpperCase();
function record(name, title, fields, value, fresh) {
  const isNew = !value;
  sheet(title, fields, value || fresh, (out, t) => {
    t[name] ||= [];
    const at = t[name].find(x => x.id === value?.id);
    if (at) assign(at, out); else t[name].push(assign({ ...(value || fresh), id: value?.id || uuid() }, out));
  }, isNew ? undefined : t => { t[name] = t[name].filter(x => x.id !== value.id); });
}
const CUR = { k: 'currency', label: 'מטבע', type: 'select', options: [['USD', 'דולר'], ['ILS', 'שקל'], ['THB', 'בהט']] };
function editEntry(k, e) {
  sheet(e ? 'עריכת פעילות' : 'פעילות חדשה', [{ k: 'time', label: 'שעה', type: 'time', must: 1 }, { k: 'title', label: 'מה עושים', must: 1 }, { k: 'detail', label: 'פרטים', type: 'long' }, { k: 'book', label: 'להזמין מראש', type: 'check' }],
    e || { time: '12:00' }, (out, t) => {
      t.plan ||= [];
      let p = t.plan.find(x => x.day === k); if (!p) t.plan.push(p = { day: k, title: '', backup: '', entries: [] });
      const at = e && p.entries.find(x => x.id === e.id);
      if (at) assign(at, out); else p.entries.push(assign({ id: uuid(), icon: 'star.fill' }, out));
    }, e && (t => { const p = t.plan.find(x => x.day === k); p.entries = p.entries.filter(x => x.id !== e.id); }));
}
function editDay(k) {
  const p = list('plan').find(x => x.day === k) || {};
  sheet('כותרת היום', [{ k: 'title', label: 'כותרת' }, { k: 'backup', label: 'תוכנית לגשם', type: 'long' }], p, (out, t) => {
    t.plan ||= []; let q = t.plan.find(x => x.day === k); if (!q) t.plan.push(q = { day: k, entries: [] }); assign(q, out);
  });
}
function editItem(i, kind = i.kind, preset) {
  const date = kind === 'hotel' ? 'date' : 'when';
  const fields = [{ k: 'title', label: 'שם', must: 1 }, { k: 'place', label: 'מקום, כולל העיר' }, { k: 'status', label: 'מצב', type: 'select', options: [['idea', 'רעיון'], ['booked', 'הזמנתי']] },
    { k: 'start', label: kind === 'hotel' ? 'צ׳ק-אין' : 'מתי (שעון תאילנד)', type: date }, kind === 'hotel' && { k: 'end', label: 'צ׳ק-אאוט', type: date },
    { k: 'price', label: 'מחיר', type: 'num' }, CUR, { k: 'confirmation', label: 'מספר הזמנה' }, { k: 'link', label: 'קישור' }, { k: 'notes', label: 'הערות', type: 'long' }].filter(Boolean);
  record('items', i ? i.title : kind === 'hotel' ? 'מלון חדש' : 'אטרקציה חדשה', fields, i && { ...i, ...preset }, { kind, title: '', place: '', status: 'idea', confirmation: '', currency: 'THB', link: '', notes: '' });
}
const editTask = t => record('tasks', t ? 'עריכת משימה' : 'משימה חדשה', [{ k: 'title', label: 'משימה', must: 1 }, { k: 'detail', label: 'פרטים', type: 'long' }, { k: 'due', label: 'עד מתי', type: 'date' }, { k: 'link', label: 'קישור' }], t, { title: '', detail: '', link: '', done: false });
const editPack = p => record('packing', p ? 'עריכת פריט' : 'פריט חדש', [{ k: 'title', label: 'פריט', must: 1 }, { k: 'category', label: 'קטגוריה', type: 'select', options: [...new Set([...list('packing').map(x => x.category), 'שונות'])].map(c => [c, c]) }], p, { title: '', category: 'שונות', packed: false });
const editFund = f => record('funds', f ? 'עריכת סכום' : 'סכום חדש', [{ k: 'amount', label: 'סכום', type: 'num', must: 1 }, CUR, { k: 'holder', label: 'אצל מי', must: 1 }], f, { amount: 0, currency: 'ILS', holder: '' });
const editExpense = x => record('expenses', x ? 'עריכת הוצאה' : 'הוצאה חדשה', [{ k: 'title', label: 'על מה', must: 1 }, { k: 'amount', label: 'סכום', type: 'num', must: 1 }, CUR], x, { title: '', currency: 'THB' });
const editFlight = f => sheet(f.airline + ' ' + f.number, [{ k: 'gate', label: 'שער', opt: 1 }, { k: 'seat', label: 'מושב', opt: 1 }, { k: 'travelMinutes', label: 'דקות נסיעה לשדה', type: 'num' }], f,
  (out, t) => { if (out.travelMinutes !== undefined) out.travelMinutes = Math.round(out.travelMinutes); assign(t.flights.find(x => x.id === f.id), out); });

// ---------- מסכים
const link = url => { const s = (url || '').trim(); if (!s) return; try { const u = new URL(s.includes('://') ? s : 'https://' + s); if (/^https?:$/.test(u.protocol)) return h('a', { class: 'btn', href: u.href, target: '_blank', rel: 'noopener noreferrer' }, 'קישור'); } catch {} };
function info(rows) {
  return rows?.length && h('details', null, h('summary', null, `כל הפרטים (${rows.length})`), rows.map(r => {
    const short = r.copy && r.copy.length < 40 && !r.copy.includes('\n'), code = r.copy && h('bdi', null, r.secret ? '••••' : r.copy), line = r.copy && h('p', { class: 'copy', dir: short ? undefined : 'auto', style: { 'white-space': 'pre-line' } }, short ? code : code.textContent);
    return h('div', { class: 'info' }, h('h3', null, r.title), h('p', { class: 'dim' }, r.text), line,
      r.copy && h('div', { class: 'row wrap' }, r.secret && h('button', { class: 'btn', onclick: () => { code.textContent = r.copy; } }, 'הצגת הקוד'), h('button', { class: 'btn', onclick: () => copy(r.copy) }, 'העתקה')));
  }));
}
const docButtons = names => names.filter(Boolean).filter(n => state.files['docs/' + n.normalize('NFC')]).map(n => h('button', { class: 'btn', onclick: () => openDoc(n.normalize('NFC')) }, docLabel(n)));
const docLabel = n => { const s = n.replace(/\.[^.]+$/, '').split(' - '); return s.length > 1 ? s.at(-1) : 'המסמך'; };
const facts = o => h('dl', null, Object.entries(o).filter(x => x[1]).map(([a, b]) => h('div', { class: String(b).length > 12 && !String(b).includes(' ') && 'long' }, h('dt', null, a), h('dd', null, h('bdi', null, b)))));

const views = {
  plan() {
    const days = tripDays(), now = dayKey(Date.now());
    day = days.includes(day) ? day : days.includes(now) ? now : days[0];
    if (!day) return [h('p', null, 'אין עדיין תאריכים.')];
    const p = list('plan').find(x => x.day === day), c = cityOn(day), noon = day + 'T05:00:00Z';
    return [h('div', { class: 'days' }, days.map(k => h('button', { 'aria-pressed': String(k === day), 'aria-label': nice(k + 'T05:00:00Z'), style: tint(cityOn(k)), onclick: () => { day = k; render(); } },
      h('small', null, fmt(k + 'T05:00:00Z', { weekday: 'narrow' })), String(+k.slice(8))))),
      h('div', { class: 'row', style: tint(c) }, h('div', null, h('p', { class: 'city' }, nice(noon) + ' · ' + (c || 'בדרך')), h('h2', { style: { margin: '0 0 8px' } }, p?.title || 'יום פנוי')), h('button', { class: 'btn', onclick: () => editDay(day) }, 'עריכה')),
      h('div', { class: 'card', style: tint(c) }, agenda(day).map(r => h('button', { class: 'line' + (r.hot ? ' key' : ''), onclick: r.open, disabled: !r.open },
        h('time', null, r.time), h('div', null, h('h3', null, r.title), r.book && h('span', { class: 'tag' }, 'להזמין מראש'), r.detail && h('p', { class: 'dim small' }, r.detail))))),
      p?.backup && h('div', { class: 'card' }, h('h3', null, 'אם יורד גשם'), h('p', { class: 'dim' }, p.backup)),
      h('button', { class: 'btn main', onclick: () => editEntry(day) }, 'הוספת פעילות')];
  },
  book() {
    return [h('h2', null, 'טיסות'), flights().map(f => {
      const a = f.from.timeZone, b = f.to.timeZone, side = (p, d, z) => h('div', null, h('b', { class: 'num' }, hm(d, z)), d === f.arrival && dayKey(d, z) !== dayKey(f.departure, a) && h('p', { class: 'tag' }, nice(d, z)), p.city + ' ', h('bdi', null, p.code), h('p', { class: 'dim small' }, p.terminal && 'טרמינל ' + p.terminal));
      return h('div', { class: 'card', id: 'flight-' + f.id, style: { 'scroll-margin-top': '90px' } }, h('div', { class: 'row wrap' }, h('h3', null, h('bdi', null, f.airline + ' ' + f.number)), h('span', { class: 'dim date' }, nice(f.departure, a))),
        h('div', { class: 'fly' }, side(f.from, f.departure, a), h('span', { class: 'dim', 'aria-hidden': 'true' }, '←'), side(f.to, f.arrival, b)),
        facts({ 'לצאת לשדה': travel(f) && hm(addMin(arrive(f), -travel(f)), a), 'להיות בשדה': hm(arrive(f), a), 'שער': f.gate || 'יתעדכן', 'מושב': f.seat, 'כבודה': f.baggage, 'ארוחה': f.meal, 'קוד הזמנה': f.bookingCode, 'מספר כרטיס': f.ticketNumber }),
        h('div', { class: 'row wrap' }, h('button', { class: 'btn main', onclick: () => editFlight(f) }, 'שער ומושב'), f.bookingCode && h('button', { class: 'btn', onclick: () => copy(f.bookingCode) }, 'העתקת הקוד'), docButtons([f.boardingPass, f.document, f.receipt])), info(f.info));
    }), h('h2', null, 'מלונות'), items('hotel').map(i => h('div', { class: 'card', style: tint(cityIn(i.place)) }, h('h3', null, h('bdi', null, i.title)),
      h('p', { class: 'city' }, [i.place, i.start && i.end && `${fmt(i.start, { day: 'numeric', month: 'numeric' })} עד ${fmt(i.end, { day: 'numeric', month: 'numeric' })}`].filter(Boolean).join(' · ')),
      facts({ 'מצב': i.status === 'booked' ? (i.pending ? 'מחכה לאישור' : 'סגור') : 'רעיון', 'מחיר': i.price && money(i.price, i.currency), 'מספר הזמנה': i.confirmation }), i.notes && h('p', { class: 'dim' }, i.notes),
      h('div', { class: 'row wrap' }, h('button', { class: 'btn main', onclick: () => editItem(i) }, 'עריכה'), docButtons([i.document, ...(i.documents || [])]), link(i.link)), info(i.info))),
      h('button', { class: 'btn main', onclick: () => editItem(undefined, 'hotel') }, 'הוספת מלון')];
  },
  see() {
    const all = items('attraction'), entries = Object.fromEntries(list('plan').flatMap(p => p.entries).map(e => [e.id, e])), ahead = i => entries[i.planID]?.book;
    const group = (t, l) => l.length && [h('h2', null, `${t} (${l.length})`), l.map(i => h('div', { class: 'card', style: tint(cityIn(i.place)) }, h('h3', null, i.title),
      h('p', { class: 'city' }, [i.start && nice(i.start) + ', ' + hm(i.start), i.place].filter(Boolean).join(' · ')), i.price && h('p', { class: 'num' }, money(i.price, i.currency)), i.notes && h('p', { class: 'dim small' }, i.notes),
      h('div', { class: 'row wrap', style: { 'margin-top': '10px' } }, i.status === 'idea' && ahead(i) && h('button', { class: 'btn main', onclick: () => editItem(i, i.kind, { status: 'booked' }) }, 'הזמנתי'), h('button', { class: 'btn', onclick: () => editItem(i) }, 'עריכה'), docButtons([i.document, ...(i.documents || [])]), link(i.link))))];
    const ideas = all.filter(i => i.status === 'idea');
    return [group('סגור', all.filter(i => i.status === 'booked')), group('להזמין מראש', ideas.filter(ahead)), group('בלי הזמנה, פשוט מגיעים', ideas.filter(i => !ahead(i))), h('button', { class: 'btn main', onclick: () => editItem(undefined, 'attraction') }, 'הוספת אטרקציה')];
  },
  lists() {
    const check = (name, flag, x, sub, edit) => h('div', { class: 'check' + (x[flag] ? ' done' : '') }, h('input', { type: 'checkbox', checked: x[flag], 'aria-label': x.title, onchange: e => change(t => { const r = t[name].find(y => y.id === x.id); if (r) r[flag] = e.target.checked; }) }),
      h('button', { onclick: () => edit(x) }, h('span', { class: 't' }, x.title), sub && h('p', { class: 'dim small' }, sub)), name === 'tasks' && link(x.link));
    const tasks = [...list('tasks')].sort((a, b) => a.done - b.done || ((a.due || '9') < (b.due || '9') ? -1 : 1)), pack = list('packing');
    return [h('div', { class: 'row' }, h('h2', null, `הכנות (${tasks.filter(t => !t.done).length} פתוחות)`), h('button', { class: 'btn', onclick: () => editTask() }, 'הוספה')),
      h('div', { class: 'card' }, tasks.map(t => check('tasks', 'done', t, [!t.done && t.due && 'עד ' + fmt(t.due, { day: 'numeric', month: 'numeric', year: 'numeric' }), !t.done && t.detail].filter(Boolean).join('. '), editTask))),
      h('div', { class: 'row' }, h('h2', null, `ציוד (${pack.filter(p => p.packed).length} מתוך ${pack.length})`), h('button', { class: 'btn', onclick: () => editPack() }, 'הוספה')),
      [...new Set(pack.map(p => p.category))].map(c => h('div', { class: 'card' }, h('h3', null, c), pack.filter(p => p.category === c).map(p => check('packing', 'packed', p, '', editPack))))];
  },
  money() {
    const paid = [...flights().filter(f => f.price).map(f => ({ title: 'טיסות ' + f.airline, amount: f.price - (f.cashback || 0), currency: f.currency || 'USD' })),
      ...T().items.filter(i => i.status === 'booked' && i.price).map(i => ({ title: i.title, amount: i.price, currency: i.currency })), ...list('expenses').map(x => ({ ...x, edit: () => editExpense(x) }))];
    const usd = l => l.reduce((s, x) => { const r = { USD: 1, ...rates }[x.currency]; return s === undefined || !r ? undefined : s + x.amount / r; }, 0);
    const total = (t, l) => { const u = usd(l); return h('div', { class: 'card' }, h('p', { class: 'dim' }, t), h('p', { class: 'num', style: { 'font-size': '32px', 'font-weight': '700' } }, u === undefined ? 'צריך אינטרנט לשער' : money(u, 'USD')), u !== undefined && rates && h('p', { class: 'dim num' }, 'בערך ' + money(u * rates.ILS, 'ILS', 0))); };
    const rows = l => h('div', { class: 'card' }, l.length ? l.map(x => h('button', { class: 'row line', style: { display: 'flex' }, disabled: !x.edit, onclick: x.edit }, h('bdi', null, x.title), h('b', { class: 'num' }, money(x.amount, x.currency)))) : h('p', { class: 'dim' }, 'עוד ריק.'));
    const from = h('input', { id: 'baht', inputmode: 'decimal', value: baht }), out = h('p', { class: 'num', style: { 'font-size': '20px', 'font-weight': '600' } });
    const calc = () => { const n = Number(from.value.replace(/,/g, '')); out.textContent = rates && Number.isFinite(n) ? `${money(n / rates.THB * rates.ILS, 'ILS')} · ${money(n / rates.THB, 'USD')}` : ''; };
    from.addEventListener('input', () => { baht = from.value; calc(); }); calc();
    return [h('h2', null, 'שולם עד עכשיו'), total('סך הכול', paid), rows(paid), h('button', { class: 'btn main', onclick: () => editExpense() }, 'הוספת הוצאה'),
      h('h2', null, 'הכסף לטיול'), total('סך הכול', list('funds')), rows(list('funds').map(f => ({ ...f, title: 'אצל ' + f.holder, edit: () => editFund(f) }))), h('button', { class: 'btn', onclick: () => editFund() }, 'הוספת סכום'),
      rates && [h('h2', null, 'כמה זה בשקלים?'), h('div', { class: 'card' }, h('label', { for: 'baht', style: { margin: '0 0 8px' } }, 'סכום בבהט', from), out, h('p', { class: 'dim small' }, 'לפי שער מ-' + rates.date.split('-').reverse().map(Number).join('.')))]];
  },
  docs() {
    const notes = Object.fromEntries(Object.entries(T().documentNotes || {}).map(([k, v]) => [k.normalize('NFC'), v]));
    const names = Object.keys(state.files).filter(p => p.startsWith('docs/')).map(p => p.slice(5)).sort((a, b) => a.localeCompare(b, 'he'));
    const pick = h('input', { type: 'file', accept: 'image/*,.pdf', hidden: true, onchange: () => pick.files[0] && upload(pick.files[0]) });
    return [names.map(n => h('button', { class: 'card', style: { display: 'block', width: '100%', 'text-align': 'start' }, onclick: () => openDoc(n) }, h('h3', null, n.replace(/\.[^.]+$/, '')), notes[n] && h('p', { class: 'dim small' }, notes[n]))),
      !names.length && h('p', { class: 'dim' }, 'המסמכים עוד לא ירדו לטלפון.'), pick, h('button', { class: 'btn main', onclick: () => pick.click() }, 'הוספת מסמך או צילום'),
      h('p', { class: 'dim small', style: { 'margin-top': '20px' } }, 'המסמכים נשמרים בטלפון מוצפנים, וזמינים גם בלי אינטרנט.'), h('button', { class: 'btn', onclick: () => gate() }, 'נעילה עכשיו')];
  }
};
const MIME = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', md: 'text/plain', csv: 'text/csv', txt: 'text/plain' };
const inline = s => s.split(/\*\*(.+?)\*\*/).map((x, i) => i % 2 ? h('b', null, x.replace(/`/g, '')) : x.replace(/`/g, ''));
function marked(text) {
  let head;
  return text.split(/\r?\n/).map(raw => {
    const s = raw.trim(), title = s.match(/^(#+) (.*)/), dot = s.match(/^[-*] (.*)/);
    if (!s.startsWith('|')) head = undefined;
    if (!s || /^-{3,}$/.test(s) || /^\|[-| :]+\|$/.test(s)) return;
    if (title) return h(title[1].length < 3 ? 'h2' : 'h3', null, inline(title[2]));
    if (s.startsWith('|')) { if (!head) { head = true; return; } const [a, ...rest] = s.slice(1, -1).split('|').map(x => x.trim()); return h('p', { class: 'say' }, h('b', null, a), ': ', inline(rest.join(', '))); }
    return h('p', { class: 'say' + (dot ? ' dot' : '') }, inline(dot ? dot[1] : s));
  }).filter(Boolean);
}
const table = text => text.replace(/^\uFEFF/, '').split(/\r?\n/).slice(1).filter(Boolean).map(row => {
  const c = [...row.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(m => (m[1] ?? m[2] ?? '').replace(/""/g, '"'));
  return h('div', { class: 'card' }, h('h3', null, h('bdi', null, c[0])), c.slice(1).filter(Boolean).map(x => h('p', { class: 'dim small' }, h('bdi', null, x))));
});
async function openDoc(name) {
  const urls = [], ext = name.split('.').pop().toLowerCase(), sha = state.files['docs/' + name], hold = h('div', null, h('p', { class: 'dim' }, 'פותח…'));
  const url = (bytes, type) => { const u = URL.createObjectURL(new Blob([bytes], { type })); urls.push(u); return u; };
  const save = h('button', { class: 'btn', disabled: true }, 'שיתוף או שמירה');
  const d = h('dialog', { class: 'full', 'aria-label': name, onclose: () => { d.remove(); urls.forEach(URL.revokeObjectURL); } }, h('div', { class: 'sheet' }, h('div', { class: 'row' }, h('button', { class: 'btn main', onclick: () => d.close() }, 'סגירה'), save), hold));
  document.body.append(d); d.showModal();
  try {
    const bytes = await blob(sha), type = MIME[ext] || 'application/octet-stream', file = new File([bytes], name, { type });
    save.disabled = false;
    save.onclick = () => { if (navigator.canShare?.({ files: [file] })) navigator.share({ files: [file] }).catch(() => {}); else h('a', { href: url(bytes, type), download: name }).click(); };
    const pages = Object.keys(state.files).filter(p => p.startsWith(`pages/${sha}/`)).sort((a, b) => parseInt(a.split('/')[2]) - parseInt(b.split('/')[2]));
    if (type.startsWith('image/')) hold.replaceChildren(h('img', { src: url(bytes, type), alt: name }));
    else if (type.startsWith('text/')) hold.replaceChildren(...(ext === 'md' ? marked(dec.decode(bytes)) : ext === 'csv' ? table(dec.decode(bytes)) : [h('pre', { dir: 'auto' }, dec.decode(bytes))]));
    else if (pages.length) { const all = []; for (const p of pages) all.push(h('img', { src: url(await blob(state.files[p]), 'image/jpeg'), alt: 'עמוד ' + (all.length + 1) })); hold.replaceChildren(...all); }
    else hold.replaceChildren(h('p', null, 'לצפייה לחץ "שיתוף או שמירה". התצוגה כאן תופיע אחרי הסנכרון הבא במחשב.'));
  } catch { hold.replaceChildren(h('p', null, 'המסמך עוד לא ירד לטלפון. צריך אינטרנט.')); }
}
async function upload(file) {
  if (file.size > 20e6) return toast('הקובץ גדול מדי (עד 20 מ״ב)');
  const dot = file.name.lastIndexOf('.'), stem = (dot > 0 ? file.name.slice(0, dot) : file.name).replace(/[\/\\:]/g, '-').replace(/^\.+/, '').normalize('NFC') || 'מסמך', ext = dot > 0 ? file.name.slice(dot) : '';
  let name = stem + ext; for (let n = 2; state.files['docs/' + name]; n++) name = `${stem} ${n}${ext}`;
  toast('מעלה…');
  try { await api(repo('/contents/' + filePath('docs/' + name)), { method: 'PUT', slow: 180e3, body: JSON.stringify({ message: 'מסמך מהטלפון', content: b64(new Uint8Array(await file.arrayBuffer())) }) }); toast('המסמך נוסף'); sync(); }
  catch { toast('ההעלאה נכשלה. צריך אינטרנט.'); }
}
async function loadRates() {
  try { rates = JSON.parse(localStorage.getItem('rates')) || undefined; } catch {}
  try {
    const r = await (await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=ILS,THB', { referrerPolicy: 'no-referrer' })).json();
    if (r.rates?.ILS > 0 && r.rates?.THB > 0) { rates = { ...r.rates, date: r.date }; localStorage.setItem('rates', JSON.stringify(rates)); }
  } catch {}
  if (key && tab === 'money' && document.activeElement?.id !== 'baht') render();
}

const TABS = { plan: 'לוז', book: 'הזמנות', see: 'אטרקציות', lists: 'רשימות', money: 'כספים', docs: 'מסמכים' };
function render() {
  if (!key) return;
  const old = document.querySelector('main'), keep = old?.dataset.tab === tab + (day || ''), y = scrollY, opened = keep ? [...old.querySelectorAll('details')].map(d => d.open) : [], x = old?.querySelector('.days')?.scrollLeft;
  const main = h('main', null, T() ? views[tab]() : h('p', null, 'מוריד את הטיול…'));
  main.dataset.tab = tab + (day || '');
  const typing = document.activeElement?.id === 'baht' && tab === 'money';
  app.replaceChildren(h('header', null, h('h1', null, TABS[tab]), h('button', { id: 'sync', onclick: sync }, status)), main,
    h('nav', null, Object.entries(TABS).map(([k, t]) => h('button', { 'aria-current': k === tab && 'page', onclick: () => { tab = k; render(); } }, icon(ICON[k]), t))));
  main.querySelectorAll('details').forEach((d, i) => { d.open = !!opened[i]; });
  const strip = main.querySelector('.days');
  if (strip) { if (keep) strip.scrollLeft = x; else strip.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'center' }); }
  if (typing) document.getElementById('baht')?.focus({ preventScroll: true });
  scrollTo(0, keep ? y : 0);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (key && Date.now() - hiddenAt > LOCK_AFTER) gate(); else sync();
});
const fit = () => {
  const v = visualViewport, kb = Math.max(0, innerHeight - v.height - v.offsetTop), open = v.scale < 1.05 && innerHeight - v.height > 120;
  document.documentElement.style.setProperty('--vh', open ? v.height + 'px' : '100dvh');
  document.documentElement.style.setProperty('--kb', open ? kb + 'px' : '0px');
};
if (window.visualViewport) { visualViewport.addEventListener('resize', fit); visualViewport.addEventListener('scroll', fit); }
addEventListener('online', sync);
addEventListener('hashchange', () => { if (take(location.hash)) gate(); });
setInterval(() => { if (!document.hidden) sync(); }, 60e3);
if (!take(location.hash)) try { payload = localStorage.getItem('link') || undefined; } catch {}
gate();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
