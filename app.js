(function () {
  'use strict';
  const C = window.Core;
  const KEY = 'tripSplit.v1';   // never change: it is where every device already keeps its data
  const APP_REV = 2;            // 2 = refunds. Data format is unchanged (still v1); new fields are optional.
  const PRE_KEY = KEY + '.before-rev' + APP_REV;
  const MODES = ['UPI', 'Cash', 'Card', 'Other'];
  const DEFAULT_CATS = ['Food', 'Drinks', 'Stay', 'Transport', 'Fuel & tolls', 'Activities', 'Tickets', 'Shopping', 'Misc'];
  const RULE_LABEL = Object.fromEntries(C.RULES);

  // When this page runs inside another app (the Scriptable iPhone app), that app sets window.__TS_HOST and keeps the
  // data in a file. In a normal browser HOST is null and everything works exactly as before, using localStorage.
  const HOST = window.__TS_HOST || null;
  const store = HOST
    ? (() => {
      const mem = Object.assign({}, HOST.store || {});
      return {
        get: k => (k in mem ? mem[k] : null),
        set: (k, v) => { mem[k] = String(v); if (k === KEY) HOST.changed(mem[k]); },
        remove: k => { delete mem[k]; if (k === KEY) HOST.changed(null); }
      };
    })()
    : { get: k => localStorage.getItem(k), set: (k, v) => localStorage.setItem(k, v), remove: k => localStorage.removeItem(k) };

  /* ---------- helpers ---------- */
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inr = p => (p < 0 ? '-' : '') + '₹' + (Math.abs(p) / 100).toLocaleString('en-IN', { minimumFractionDigits: p % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 });
  const todayStr = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
  const fmtDay = d => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  const fmtShort = d => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  const linkify = s => esc(s).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
  let tt;
  function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('show'), 2800); }
  // confirm()/alert() do not work in every host (the Scriptable web view), so there we show our own dialog instead.
  function dialog(msg, buttons) {
    const el = document.createElement('div');
    el.className = 'dlg';
    el.innerHTML = '<div class="back"></div><div class="box"><p></p><div class="row gap"></div></div>';
    el.querySelector('p').textContent = msg;
    const row = el.querySelector('.row');
    buttons.forEach(b => {
      const x = document.createElement('button');
      x.className = 'btn' + (b[2] ? ' pri' : '');
      x.textContent = b[0];
      x.addEventListener('click', () => { el.remove(); if (b[1]) b[1](); });
      row.appendChild(x);
    });
    document.body.appendChild(el);
  }
  function ask(msg, yes) { if (HOST) dialog(msg, [['Cancel', null], ['OK', yes, true]]); else if (confirm(msg)) yes(); }
  function tell(msg) { if (HOST) dialog(msg, [['OK', null, true]]); else alert(msg); }

  /* ---------- state ---------- */
  function defaults() {
    return { v: 1, trip: { name: 'My Trip', budget: '' }, categories: DEFAULT_CATS.slice(), budgets: {}, people: [], expenses: [], settlements: [], lastPayer: '', lastBackup: null, changes: 0, appRev: APP_REV };
  }
  // Fill in anything an older save does not have, without touching what it does have.
  function hydrate(j) {
    const d = defaults();
    const s = Object.assign(d, j);
    ['people', 'expenses', 'settlements', 'categories'].forEach(k => { if (!Array.isArray(s[k])) s[k] = defaults()[k]; });
    s.trip = Object.assign({ name: 'My Trip', budget: '' }, s.trip || {});
    s.budgets = s.budgets || {};
    s.expenses.forEach(e => { if (!Array.isArray(e.refunds)) e.refunds = []; });
    return s;
  }
  function hasPre() { try { return !!store.get(PRE_KEY); } catch (e) { return false; } }
  function load() {
    let raw = null;
    try { raw = store.get(KEY); } catch (e) { return defaults(); }
    if (!raw) return defaults();
    let j = null;
    try { j = JSON.parse(raw); } catch (e) { /* handled below */ }
    if (!j || j.v !== 1 || !Array.isArray(j.people) || !Array.isArray(j.expenses)) {
      // Never let a save we cannot read be silently replaced by an empty trip: keep a copy aside.
      try { store.set(KEY + '.unreadable', raw); } catch (e) { /* ignore */ }
      setTimeout(() => toast('⚠ Saved data could not be read. A copy was kept on this device.'), 300);
      return defaults();
    }
    // First time this device runs a newer version: keep an untouched copy of the data as it was.
    if ((j.appRev || 1) < APP_REV) {
      try { if (!store.get(PRE_KEY)) store.set(PRE_KEY, raw); } catch (e) { /* ignore */ }
    }
    return hydrate(j);
  }
  let S = load(), L = null, view = 'expenses';
  const filt = { q: '', cat: '', payer: '' };
  const expanded = new Set();
  let draft = null, editingId = null, rdraft = null, updateReady = false, savedAt = '';

  function persist() {
    try { S.appRev = APP_REV; store.set(KEY, JSON.stringify(S)); return true; }
    catch (e) { toast('⚠ Could not save on this device. Export a backup now.'); return false; }
  }
  function save() { S.changes = (S.changes || 0) + 1; persist(); render(); }
  function saveQuiet() { S.changes = (S.changes || 0) + 1; persist(); L = C.compute(S); $('#hdr').innerHTML = headerHTML(); }

  const pname = id => id === 'kitty' ? 'Kitty' : ((S.people.find(p => p.id === id) || {}).name || '(removed)');
  const personOpts = sel => S.people.map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const kittyOpt = sel => `<option value="kitty" ${sel === 'kitty' ? 'selected' : ''}>Kitty (common fund)</option>`;

  /* ---------- rendering ---------- */
  function render() {
    L = C.compute(S);
    $('#hdr').innerHTML = headerHTML();
    $('#view').innerHTML = ({ expenses: vExpenses, balances: vBalances, summary: vSummary, people: vPeople, more: vMore })[view]();
    document.querySelectorAll('nav [data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === view));
    $('#fab').style.display = view === 'expenses' && S.people.length ? '' : 'none';
  }
  function headerHTML() {
    const n = S.changes || 0;
    const upd = updateReady ? '<div class="banner">✨ A new version is ready <button class="btn sm" data-a="reloadapp">Reload</button></div>' : '';
    const banner = upd + (n >= 10 && !HOST ? `<div class="banner">⚠ ${n} changes since your last backup <button class="btn sm" data-a="exportjson">Back up now</button></div>` : '');
    return `<div class="hrow"><div><h1>${esc(S.trip.name)}</h1><small>${S.expenses.length} expenses · ${S.people.length} people${HOST && savedAt ? ' · ✓ saved ' + esc(savedAt) : ''}</small></div><div class="tot">${inr(L.total)}<small>total spent</small></div></div>${banner}`;
  }
  function emptyState(icon, title, text, btn, action) {
    return `<div class="empty"><div class="big">${icon}</div><h3>${esc(title)}</h3><p>${esc(text)}</p>${btn ? `<button class="btn pri" data-a="${action}">${esc(btn)}</button>` : ''}</div>`;
  }

  /* ----- expenses ----- */
  function vExpenses() {
    if (!S.people.length) return emptyState('👥', 'Add your travellers first', 'Add everyone on the trip, then you can log expenses.', 'Add people', 'gopeople');
    const cats = S.categories.map(c => `<option ${filt.cat === c ? 'selected' : ''}>${esc(c)}</option>`).join('');
    return `<div class="filters"><input type="search" id="q" placeholder="Search expenses…" value="${esc(filt.q)}">
      <select id="fcat"><option value="">All categories</option>${cats}</select>
      <select id="fpay"><option value="">Anyone paid</option>${personOpts(filt.payer)}${kittyOpt(filt.payer)}</select></div>
      <div id="list">${listHTML()}</div>`;
  }
  function refreshList() { const l = $('#list'); if (l) l.innerHTML = listHTML(); }
  function listHTML() {
    let ex = S.expenses.map((e, i) => ({ e, i }));
    const q = filt.q.trim().toLowerCase();
    if (q) ex = ex.filter(({ e }) => [e.desc, e.place, e.category, e.note, pname(e.payer)].join(' ').toLowerCase().indexOf(q) >= 0);
    if (filt.cat) ex = ex.filter(({ e }) => e.category === filt.cat);
    if (filt.payer) ex = ex.filter(({ e }) => e.payer === filt.payer);
    if (!ex.length) {
      return `<div class="empty"><div class="big">🧾</div><h3>${S.expenses.length ? 'No matches' : 'No expenses yet'}</h3><p>${S.expenses.length ? 'Try clearing the filters.' : 'Tap + to add the first one.'}</p></div>`;
    }
    ex.sort((a, b) => a.e.date < b.e.date ? 1 : a.e.date > b.e.date ? -1 : b.i - a.i);
    const dayTotal = {};
    ex.forEach(({ e }) => { dayTotal[e.date] = (dayTotal[e.date] || 0) + L.results[e.id].amount; });
    let out = '', day = null;
    ex.forEach(({ e }) => {
      if (e.date !== day) { day = e.date; out += `<div class="daybar"><span>${fmtDay(day)}</span><span>${inr(dayTotal[day])}</span></div>`; }
      out += expCard(e);
    });
    return out;
  }
  function ruleText(it) {
    if (it.rule === 'sel') return 'Only ' + (it.sel || []).map(pname).join(', ');
    return (RULE_LABEL[it.rule] || it.rule) + (it.weighted ? ' (by weight)' : '');
  }
  function expCard(e) {
    const r = L.results[e.id], open = expanded.has(e.id);
    const payerOk = e.payer === 'kitty' || S.people.some(p => p.id === e.payer);
    const bad = r.errors.length > 0 || !payerOk;
    const amtHTML = r.refunded > 0
      ? `<div class="amt" style="text-align:right">${inr(r.amount)}<div class="meta"><s>${inr(r.gross)}</s> · ${r.amount === 0 ? 'fully refunded' : '↩ ' + inr(r.refunded)}</div></div>`
      : `<div class="amt">${inr(r.amount)}</div>`;
    let d = '';
    if (open) {
      const rows = (e.items || []).map(it => `<div class="row"><span class="grow">${esc(it.label || 'Item')} <span class="muted">· ${esc(ruleText(it))}</span></span><b>${inr(C.P(it.amount))}</b></div>`).join('');
      const extra = C.P(e.extra) > 0 ? `<div class="row"><span class="grow">Tax / service / tip <span class="muted">· shared in proportion</span></span><b>${inr(C.P(e.extra))}</b></div>` : '';
      const chips = S.people.filter(p => r.shares[p.id] > 0).map(p => `<span class="chip s">${esc(p.name)} ${inr(r.shares[p.id])}</span>`).join('');
      const rfRows = (e.refunds || []).map(f => {
        const who = f.mode === 'sel' ? ' · for ' + (f.sel || []).map(pname).join(', ') : '';
        return `<div class="row"><span class="grow">↩ Refund${f.date ? ' · ' + fmtShort(f.date) : ''} <span class="muted">· back to ${esc(pname(f.to || e.payer))}${esc(who)}${f.note ? ' · ' + esc(f.note) : ''}</span></span><b class="gain">−${inr(C.P(f.amount))}</b><button class="x" data-a="editrefund" data-id="${e.id}" data-rid="${esc(f.id)}" aria-label="Edit refund">✎</button></div>`;
      }).join('');
      d = `<div style="margin-top:8px">${rows}${extra}${rfRows}<h4>Each person's share</h4><div class="chips">${chips || '<span class="muted">—</span>'}</div>
        ${r.errors.length ? `<div class="err">${r.errors.map(esc).join('<br>')}</div>` : ''}
        ${!payerOk ? '<div class="err">The person who paid was removed. Edit this expense and choose a payer.</div>' : ''}
        ${e.note ? `<div class="meta">📝 ${linkify(e.note)}</div>` : ''}
        <div class="row gap">${r.amount > 0 ? `<button class="btn sm" data-a="newrefund" data-id="${e.id}">↩ Refund</button>` : ''}<button class="btn sm" data-a="editexp" data-id="${e.id}">Edit</button><button class="btn sm" data-a="dupexp" data-id="${e.id}">Duplicate</button><button class="btn sm danger" data-a="delexp" data-id="${e.id}">Delete</button></div></div>`;
    }
    return `<article class="card exp ${bad ? 'bad' : ''}"><div class="row" data-a="toggle" data-id="${e.id}"><div class="grow"><b>${esc(e.desc)}</b>${bad ? ' ⚠' : ''}
      <div class="meta">${esc(e.category)}${e.place ? ' · ' + esc(e.place) : ''} · paid by ${esc(pname(e.payer))} · ${esc(e.mode || '')}</div></div>
      ${amtHTML}</div>${d}</article>`;
  }

  /* ----- balances ----- */
  const netChip = n => n > 0 ? `<span class="badge pos">gets ${inr(n)}</span>` : n < 0 ? `<span class="badge neg">owes ${inr(-n)}</span>` : '<span class="badge">settled</span>';
  const upiLink = (p, amt) => `upi://pay?pa=${encodeURIComponent(p.upi)}&pn=${encodeURIComponent(p.name)}&am=${(amt / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent(S.trip.name)}`;

  function vBalances() {
    if (!S.people.length) return emptyState('👥', 'No people yet', 'Add the travellers to see who owes what.', 'Add people', 'gopeople');
    const rows = S.people.map(p => `<tr><td>${esc(p.name)}</td><td>${inr(L.paid[p.id])}</td><td>${inr(L.share[p.id])}</td><td>${inr(L.sent[p.id] - L.recv[p.id])}</td><td>${netChip(L.net[p.id])}</td></tr>`).join('');
    const K = L.kitty;
    const kitty = K.used ? `<div class="card"><b>Kitty (common fund)</b><div class="meta">Collected ${inr(K.in)} · spent ${inr(K.paid)} · refunded ${inr(K.out)}</div>
      <div style="margin-top:4px">${K.balance >= 0 ? 'Cash left in kitty' : 'Kitty overspent by'}: <b>${inr(Math.abs(K.balance))}</b></div></div>` : '';
    const tr = L.transfers.map(x => {
      const to = S.people.find(p => p.id === x.to);
      const upi = to && to.upi && x.from !== 'kitty' ? `<a class="btn sm" href="${esc(upiLink(to, x.amount))}">Pay via UPI</a>` : '';
      return `<div class="card row"><div class="grow"><b>${esc(pname(x.from))}</b> pays <b>${esc(pname(x.to))}</b><div class="amt">${inr(x.amount)}</div></div>${upi}
        <button class="btn sm" data-a="markpaid" data-from="${x.from}" data-to="${x.to}" data-amt="${x.amount}">Mark paid</button></div>`;
    }).join('');
    const log = S.settlements.slice().sort((a, b) => a.date < b.date ? 1 : -1).map(s =>
      `<div class="card row"><div class="grow">${esc(pname(s.from))} → ${esc(pname(s.to))} <b>${inr(C.P(s.amount))}</b><div class="meta">${fmtDay(s.date)}${s.note ? ' · ' + esc(s.note) : ''}</div></div><button class="x" data-a="delpay" data-id="${s.id}" aria-label="Delete">🗑</button></div>`).join('');
    return `<div class="card scroll"><table><thead><tr><th>Person</th><th>Paid</th><th>Share</th><th>Settled</th><th>Net</th></tr></thead><tbody>${rows}</tbody></table></div>${S.expenses.some(e => (e.refunds || []).length) ? '<p class="hint">"Paid" is after any refunds that person received.</p>' : ''}
      <div class="${L.ok ? 'ok' : 'err'}">${L.ok ? '✓ All shares add up exactly to the bills.' : '⚠ Some expenses have split errors (marked red on the Expenses tab). Balances may be off until fixed.'}</div>
      ${kitty}
      <h2>Settle up</h2>
      ${tr || '<div class="card muted">Everyone is square. 🎉</div>'}
      <div class="row gap"><button class="btn sm" data-a="wasummary">Share on WhatsApp</button><button class="btn sm" data-a="copysummary">Copy text</button><button class="btn sm" data-a="newpay">+ Record payment / kitty</button></div>
      <p class="hint">Suggested payments clear every balance with at most one fewer payment than there are people involved.</p>
      ${log ? `<h2>Payments recorded</h2>${log}` : ''}`;
  }

  /* ----- summary ----- */
  function bars(map, o) {
    o = o || {};
    const rows = Object.entries(map);
    rows.sort(o.byKey ? (a, b) => a[0] < b[0] ? -1 : 1 : (a, b) => b[1] - a[1]);
    const max = Math.max(1, ...rows.map(r => r[1]));
    return rows.map(([k, v]) => `<div class="bar"><div class="bl">${esc(o.label ? o.label(k) : k)}</div><div class="bt"><i style="width:${(v / max * 100).toFixed(1)}%"></i></div><div class="bv">${inr(v)}</div></div>`).join('') || '<p class="muted">Nothing yet</p>';
  }
  function budgetBar(label, spent, budget) {
    const pct = budget > 0 ? spent / budget : 0;
    const cls = pct > 1 ? 'over' : pct > 0.8 ? 'warn' : '';
    return `<div class="bar"><div class="bl">${esc(label)}</div><div class="bt"><i class="${cls}" style="width:${Math.min(100, pct * 100).toFixed(1)}%"></i></div><div class="bv">${inr(spent)} / ${inr(budget)}</div></div>`;
  }
  function vSummary() {
    if (!S.expenses.length) return emptyState('📊', 'Nothing to summarise yet', 'Add some expenses and the breakdowns will show up here.');
    const M = C.summarize(S, L);
    const days = Object.keys(M.day).length;
    const tb = C.P(S.trip.budget);
    const budgets = S.categories.filter(c => C.P(S.budgets[c]) > 0).map(c => budgetBar(c, M.cat[c] || 0, C.P(S.budgets[c]))).join('');
    const cats = Object.keys(M.cat).sort((a, b) => M.cat[b] - M.cat[a]);
    const head = cats.map(c => `<th>${esc(c)}</th>`).join('');
    const mrows = S.people.map(p => `<tr><td>${esc(p.name)}</td>${cats.map(c => `<td>${inr((M.matrix[p.id] || {})[c] || 0)}</td>`).join('')}<td><b>${inr(L.share[p.id])}</b></td></tr>`).join('');
    return `<div class="card"><div class="row"><div class="grow"><div class="muted">Total spent</div><div style="font-size:24px;font-weight:700">${inr(L.total)}</div></div>
      <div class="grow"><div class="muted">Per day (avg over ${days} day${days > 1 ? 's' : ''})</div><div style="font-size:20px;font-weight:700">${inr(Math.round(L.total / days))}</div></div></div>
      ${tb > 0 ? `<div style="margin-top:8px">${budgetBar('Trip budget', L.total, tb)}</div>` : ''}</div>
      ${budgets ? `<h2>Category budgets</h2><div class="card">${budgets}</div>` : ''}
      <h2>By category</h2><div class="card">${bars(M.cat)}</div>
      <h2>By day</h2><div class="card">${bars(M.day, { byKey: true, label: fmtDay })}</div>
      <h2>By place</h2><div class="card">${bars(M.place)}</div>
      <h2>Who paid</h2><div class="card">${bars(M.payer, { label: pname })}</div>
      <h2>Paid via</h2><div class="card">${bars(M.mode)}</div>
      <h2>Each person's share by category</h2><div class="card scroll"><table><thead><tr><th>Person</th>${head}<th>Total</th></tr></thead><tbody>${mrows}</tbody></table></div>`;
  }

  /* ----- people ----- */
  function vPeople() {
    const cards = S.people.map(p => `<div class="card row"><div class="grow"><b>${esc(p.name)}</b>
      <div class="meta" style="margin-top:3px"><span class="badge">${p.diet === 'veg' ? '🥦 Veg' : '🍗 Non-veg'}</span><span class="badge">${p.drinks ? '🍺 Drinks' : '🥤 No drinks'}</span><span class="badge">weight ${esc(p.weight)}</span>${p.from ? `<span class="badge">from ${fmtShort(p.from)}</span>` : ''}${p.to ? `<span class="badge">until ${fmtShort(p.to)}</span>` : ''}${p.upi ? '<span class="badge">UPI ✓</span>' : ''}</div></div>
      <button class="btn sm" data-a="editperson" data-id="${p.id}">Edit</button></div>`).join('');
    return `<div class="row" style="margin-top:6px"><h2 class="grow" style="margin:0">People</h2><button class="btn pri sm" data-a="newperson">+ Add person</button></div>
      ${cards || emptyState('👥', 'Nobody yet', 'Add everyone who is on the trip.', 'Add person', 'newperson')}
      <p class="hint">Veg / non-veg and drinks flags drive the "Veg only", "Non-veg only", "Drinkers only" and "Non-drinkers only" splits. You can add people at any time.</p>`;
  }

  /* ----- more / settings ----- */
  function vMore() {
    const cats = S.categories.map(c => `<div class="crow"><span>${esc(c)}</span><input type="number" inputmode="decimal" min="0" placeholder="Budget ₹" data-s="catbudget" data-cat="${esc(c)}" value="${esc(S.budgets[c] || '')}"><button class="x" data-a="delcat" data-cat="${esc(c)}" aria-label="Remove">🗑</button></div>`).join('');
    const lb = S.lastBackup ? new Date(S.lastBackup).toLocaleString('en-IN') : 'never';
    return `<h2>Trip</h2><div class="card"><label class="f">Trip name<input type="text" data-s="tripname" value="${esc(S.trip.name)}"></label>
      <label class="f" style="margin-top:8px">Overall budget (₹, optional)<input type="number" inputmode="decimal" min="0" data-s="tripbudget" value="${esc(S.trip.budget)}"></label></div>
      <h2>Categories &amp; budgets</h2><div class="card">${cats}<div class="row gap"><input type="text" id="newcat" placeholder="New category" class="grow"><button class="btn sm" data-a="addcat">Add</button></div></div>
      <h2>Backup &amp; export</h2><div class="card">${HOST ? `
        <p class="hint" style="margin-top:0">Your data is saved automatically in the Scriptable folder on this iPhone (Files app › Scriptable › TripSplit › data.json), and a daily backup copy is kept. To restore a backup file, run the script from Scriptable and choose "Import a backup".</p>
        <div class="row gap"><button class="btn sm pri" data-a="exportjson">Save a backup copy to Files</button><button class="btn sm" data-a="exportcsv">Export expenses (CSV for Excel)</button></div></div>` : `
        <p class="hint" style="margin-top:0">Your data lives only in this browser on this device. Back it up regularly. Last backup: <b>${esc(lb)}</b></p>
        <div class="row gap"><button class="btn sm pri" data-a="exportjson">Download backup</button><button class="btn sm" data-a="importjson">Restore from backup</button><button class="btn sm" data-a="exportcsv">Export expenses (CSV for Excel)</button></div></div>
      <h2>Install on your phone</h2><div class="card hint">Open this page in Chrome (Android) or Safari (iPhone), then use <b>Add to Home screen</b>. After the first load it works without internet.</div>`}
      <h2>Danger zone</h2><div class="card"><button class="btn danger sm" data-a="reset">Erase everything on this device</button></div>
      ${hasPre() && !HOST ? '<div class="card"><div class="hint" style="margin-top:0">A safety copy of your data from before the last update is kept on this device.</div><button class="btn sm" data-a="restorepre">Recover data from before the update</button></div>' : ''}
      <p class="hint" style="text-align:center">Trip Split · version ${APP_REV}${HOST ? ' · Scriptable' : ''}</p>`;
  }

  /* ---------- modal ---------- */
  function showModal(html, sticky) {
    const m = $('#modal');
    m.innerHTML = `<div class="back" ${sticky ? '' : 'data-a="close"'}></div><div class="sheet">${html}</div>`;
    m.classList.add('open');
    document.body.classList.add('noscroll');
  }
  function closeModal() {
    const m = $('#modal');
    m.classList.remove('open'); m.innerHTML = ''; draft = null; editingId = null; rdraft = null;
    document.body.classList.remove('noscroll');
  }

  /* ---------- expense editor ---------- */
  const newItem = (rule, label) => ({ label: label || '', amount: '', rule: rule || 'all', weighted: false, sel: [], custom: {} });
  function newDraft() {
    return { date: todayStr(), desc: '', place: '', category: S.categories[0] || 'Misc', payer: S.lastPayer || (S.people[0] ? S.people[0].id : ''), mode: 'UPI', note: '', extra: '', items: [newItem()] };
  }
  function toDraft(e) {
    return {
      date: e.date, desc: e.desc, place: e.place || '', category: e.category, payer: e.payer, mode: e.mode || 'UPI', note: e.note || '', extra: e.extra ? String(e.extra) : '',
      items: (e.items || []).map(it => ({
        label: it.label || '', amount: String(it.amount), rule: it.rule, weighted: !!it.weighted, sel: (it.sel || []).slice(),
        custom: Object.fromEntries(Object.entries(it.custom || {}).map(([k, v]) => [k, String(v)]))
      }))
    };
  }
  function openEditor(src, asNew) {
    editingId = src && !asNew ? src.id : null;
    draft = src ? toDraft(src) : newDraft();
    if (src && asNew) draft.date = todayStr();
    showModal(editorHTML(), true);
    refreshPreview();
  }
  function itemHTML(it, i) {
    const multi = draft.items.length > 1;
    let body;
    if (it.rule === 'sel') {
      body = `<div class="chips">${S.people.map(p => `<label class="chip ${it.sel.indexOf(p.id) >= 0 ? 'on' : ''}"><input type="checkbox" data-i="${i}" data-sel="${p.id}" ${it.sel.indexOf(p.id) >= 0 ? 'checked' : ''}>${esc(p.name)}</label>`).join('')}</div>`;
    } else if (it.rule === 'custom') {
      body = S.people.map(p => `<div class="crow"><span>${esc(p.name)}</span><input type="number" inputmode="decimal" step="0.01" min="0" placeholder="₹" data-i="${i}" data-cu="${p.id}" value="${esc(it.custom[p.id] == null ? '' : it.custom[p.id])}"></div>`).join('') + `<div class="hint" id="rem${i}"></div>`;
    } else {
      const el = C.eligible(it.rule, it, S.people, draft.date);
      body = `<div class="hint">Split among: ${el.length ? el.map(p => esc(p.name)).join(', ') : '<b class="red">nobody</b>'}</div>`;
    }
    return `<div class="item">
      <div class="row gap"><input type="text" class="grow" placeholder="${multi ? 'What? e.g. Non-veg mains' : 'Item (optional)'}" data-i="${i}" data-k="label" value="${esc(it.label)}">
        <input type="number" inputmode="decimal" step="0.01" min="0" class="amt-in" placeholder="₹ Amount" data-i="${i}" data-k="amount" value="${esc(it.amount)}">
        ${multi ? `<button class="x" data-a="delitem" data-i="${i}" aria-label="Remove item">🗑</button>` : ''}</div>
      <div class="row gap"><select data-i="${i}" data-k="rule" style="flex:1">${C.RULES.map(([k, v]) => `<option value="${k}" ${it.rule === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        ${it.rule !== 'custom' ? `<label class="chip ${it.weighted ? 'on' : ''}"><input type="checkbox" data-i="${i}" data-k="weighted" ${it.weighted ? 'checked' : ''}>By weight</label>` : ''}</div>
      ${body}</div>`;
  }
  function editorHTML() {
    const d = draft;
    const cats = S.categories.indexOf(d.category) >= 0 ? S.categories : S.categories.concat([d.category]);
    const places = Array.from(new Set(S.expenses.map(e => (e.place || '').trim()).filter(Boolean)));
    return `<div class="sh-h"><b>${editingId ? 'Edit expense' : 'New expense'}</b><button class="x" data-a="close" aria-label="Close">✕</button></div>
      <div class="sh-b" id="shb">
        <div class="grid2">
          <label class="f span2">Description<input type="text" data-f="desc" value="${esc(d.desc)}" placeholder="e.g. Dinner at Cafe Zoe" autocomplete="off"></label>
          <label class="f">Date<input type="date" data-f="date" value="${esc(d.date)}"></label>
          <label class="f">Paid by<select data-f="payer">${personOpts(d.payer)}${kittyOpt(d.payer)}</select></label>
          <label class="f">Category<select data-f="category">${cats.map(c => `<option ${c === d.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
          <label class="f">Paid via<select data-f="mode">${MODES.map(m => `<option ${m === d.mode ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
          <label class="f span2">Where it was paid<input type="text" data-f="place" list="places" value="${esc(d.place)}" placeholder="Restaurant / hotel / pump / city" autocomplete="off"></label>
        </div>
        <datalist id="places">${places.map(p => `<option value="${esc(p)}">`).join('')}</datalist>
        <h4>How is it split?</h4>
        <div id="items">${d.items.map(itemHTML).join('')}</div>
        <div class="row gap"><button class="btn sm" data-a="additem">+ Add another item</button><button class="btn sm" data-a="template">🍽 Restaurant template</button></div>
        <p class="hint">One bill often needs several lines: shared dishes for everyone, non-veg only for the non-veg people, drinks for drinkers.</p>
        <label class="f">Tax / service charge / tip (₹), shared in proportion to each person's items<input type="number" inputmode="decimal" step="0.01" min="0" data-f="extra" value="${esc(d.extra)}"></label>
        <label class="f" style="margin-top:8px">Notes or receipt link<input type="text" data-f="note" value="${esc(d.note)}" placeholder="optional"></label>
        <div id="prev"></div><div id="ferr"></div>
      </div>
      <div class="sh-f"><div class="grow muted">Total <b id="tot" style="color:var(--ink)">₹0</b></div><button class="btn pri" data-a="saveexp">Save expense</button></div>`;
  }
  const sumCustom = it => Object.values(it.custom || {}).reduce((a, v) => a + Math.max(0, C.P(v)), 0);
  function refreshPreview() {
    if (!draft || !$('#prev')) return;
    const r = C.expenseShares(draft, S.people);
    $('#tot').textContent = inr(r.amount);
    const chips = S.people.filter(p => r.shares[p.id] > 0).map(p => `<span class="chip s">${esc(p.name)} ${inr(r.shares[p.id])}</span>`).join('');
    $('#prev').innerHTML = `<h4>Who pays what</h4>${chips ? `<div class="chips">${chips}</div>` : '<div class="hint">Enter an amount to see the split.</div>'}${r.errors.length ? `<div class="err">${r.errors.map(esc).join('<br>')}</div>` : ''}`;
    $('#ferr').innerHTML = '';
    draft.items.forEach((it, i) => {
      const el = $('#rem' + i);
      if (!el) return;
      const left = C.P(it.amount) - sumCustom(it);
      el.textContent = left === 0 ? '✓ Adds up to the item amount' : left > 0 ? inr(left) + ' still to assign' : 'Over by ' + inr(-left);
    });
  }
  function rerenderForm() {
    const sb = $('#shb'), top = sb ? sb.scrollTop : 0;
    $('#modal .sheet').innerHTML = editorHTML();
    $('#shb').scrollTop = top;
    refreshPreview();
  }
  function apply(t) {
    const d = t.dataset;
    if (d.f !== undefined) { draft[d.f] = t.value; return; }
    if (d.i === undefined) return;
    const it = draft.items[+d.i];
    if (!it) return;
    if (d.k) {
      it[d.k] = t.type === 'checkbox' ? t.checked : t.value;
      if (d.k === 'rule' && t.value === 'sel' && !it.sel.length) it.sel = S.people.filter(p => C.present(p, draft.date)).map(p => p.id);
    } else if (d.sel) {
      const k = it.sel.indexOf(d.sel);
      if (t.checked && k < 0) it.sel.push(d.sel);
      if (!t.checked && k >= 0) it.sel.splice(k, 1);
    } else if (d.cu !== undefined) {
      it.custom[d.cu] = t.value;
    }
  }
  const numCustom = c => { const o = {}; Object.keys(c || {}).forEach(k => { const v = parseFloat(c[k]); if (v > 0) o[k] = v; }); return o; };
  function saveExpense() {
    const d = draft, errs = [];
    if (!d.desc.trim()) errs.push('Add a short description.');
    if (!d.payer) errs.push('Choose who paid.');
    if (!d.date) errs.push('Pick a date.');
    const items = d.items.filter(it => C.P(it.amount) > 0);
    if (!items.length) errs.push('Enter an amount.');
    const exp = {
      id: editingId || uid(), date: d.date, desc: d.desc.trim(), place: d.place.trim(), category: d.category, payer: d.payer, mode: d.mode, note: d.note.trim(),
      extra: Math.max(0, parseFloat(d.extra) || 0),
      refunds: editingId ? ((S.expenses.find(x => x.id === editingId) || {}).refunds || []) : [], // editing must never drop refunds
      items: items.map(it => ({ label: it.label.trim(), amount: parseFloat(it.amount) || 0, rule: it.rule, weighted: !!it.weighted && it.rule !== 'custom', sel: it.rule === 'sel' ? it.sel.slice() : [], custom: it.rule === 'custom' ? numCustom(it.custom) : {} }))
    };
    if (!errs.length) C.expenseShares(exp, S.people).errors.forEach(x => errs.push(x));
    if (errs.length) {
      $('#ferr').innerHTML = `<div class="err">${errs.map(esc).join('<br>')}</div>`;
      $('#ferr').scrollIntoView({ block: 'nearest' });
      return;
    }
    const i = S.expenses.findIndex(x => x.id === exp.id);
    if (i >= 0) S.expenses[i] = exp; else S.expenses.push(exp);
    S.lastPayer = d.payer;
    closeModal(); save(); toast('Saved');
  }

  /* ---------- people editor ---------- */
  function usedBy(id) {
    return S.expenses.some(e => e.payer === id || (e.items || []).some(it => (it.sel || []).indexOf(id) >= 0 || (it.custom && it.custom[id] != null))) ||
      S.expenses.some(e => (e.refunds || []).some(f => f.to === id || (f.sel || []).indexOf(id) >= 0)) ||
      S.settlements.some(s => s.from === id || s.to === id) || L.share[id] > 0;
  }
  function openPerson(id) {
    const p = id ? S.people.find(x => x.id === id) : { name: '', diet: 'nonveg', drinks: true, weight: 1, from: '', to: '', upi: '' };
    if (!p) return;
    const isNew = !id;
    const radio = (name, val, cur, label) => `<label class="chip ${String(cur) === String(val) ? 'on' : ''}"><input type="radio" name="${name}" value="${val}" ${String(cur) === String(val) ? 'checked' : ''}>${label}</label>`;
    showModal(`<div class="sh-h"><b>${isNew ? 'Add person' : 'Edit person'}</b><button class="x" data-a="close" aria-label="Close">✕</button></div>
      <div class="sh-b">
        <label class="f">Name<input type="text" id="p-name" value="${esc(p.name)}" autocomplete="off"></label>
        <h4>Food &amp; drinks</h4>
        <div class="radio">${radio('p-diet', 'veg', p.diet === 'veg' ? 'veg' : 'nonveg', '🥦 Veg')}${radio('p-diet', 'nonveg', p.diet === 'veg' ? 'veg' : 'nonveg', '🍗 Non-veg')}</div>
        <div class="radio">${radio('p-drinks', '1', p.drinks ? '1' : '0', '🍺 Drinks')}${radio('p-drinks', '0', p.drinks ? '1' : '0', "🥤 Doesn't drink")}</div>
        <label class="f" style="margin-top:8px">Share weight<input type="number" step="0.5" min="0" id="p-weight" value="${esc(p.weight)}"></label>
        <div class="hint">1 = adult, 0.5 = child, 2 = couple. Only used when an item is split "By weight".</div>
        <label class="f">UPI ID (optional, powers the "Pay via UPI" button)<input type="text" id="p-upi" value="${esc(p.upi || '')}" autocomplete="off"></label>
        <h4>On the trip</h4>
        <div class="grid2"><label class="f">Joined on<input type="date" id="p-from" value="${esc(p.from || '')}"></label><label class="f">Left on<input type="date" id="p-to" value="${esc(p.to || '')}"></label></div>
        <div class="hint">Leave blank if they are there for the whole trip. Everyone / veg / drinks splits skip a person on days outside this range.</div>
        ${isNew && S.expenses.length ? `<label class="f" style="margin-top:8px">Should they share expenses already logged?<select id="p-past"><option value="">Choose…</option><option value="yes">Yes, share all earlier expenses too</option><option value="no">No, only expenses dated today or later</option></select><span class="hint">Joined later today or tomorrow? Pick a "Joined on" date above instead.</span></label>` : ''}
        <div id="ferr"></div>
      </div>
      <div class="sh-f">${isNew ? '' : `<button class="btn danger sm" data-a="delperson" data-id="${p.id}">Delete</button>`}<div class="grow"></div><button class="btn pri" data-a="saveperson" data-id="${id || ''}">Save</button></div>`);
    setTimeout(() => { const n = $('#p-name'); if (n && isNew) n.focus(); }, 50);
  }
  function savePerson(id) {
    const err = m => { $('#ferr').innerHTML = `<div class="err">${esc(m)}</div>`; };
    const name = $('#p-name').value.trim();
    if (!name) return err('Enter a name.');
    if (S.people.some(p => p.id !== id && p.name.toLowerCase() === name.toLowerCase())) return err('Someone with that name already exists. Add a surname or initial.');
    const from = $('#p-from').value, to = $('#p-to').value;
    if (from && to && to < from) return err('"Left on" is before "Joined on".');
    let w = parseFloat($('#p-weight').value); if (!(w >= 0)) w = 1;
    const rec = { name, diet: (document.querySelector('input[name=p-diet]:checked') || {}).value === 'veg' ? 'veg' : 'nonveg', drinks: (document.querySelector('input[name=p-drinks]:checked') || {}).value !== '0', weight: w, from, to, upi: $('#p-upi').value.trim() };
    if (!id) {
      const past = $('#p-past');
      if (S.expenses.length && !from) {
        if (!past.value) return err('Choose whether they share the expenses already logged.');
        if (past.value === 'no') rec.from = todayStr();
      }
      rec.id = uid();
      S.people.push(rec);
    } else {
      Object.assign(S.people.find(p => p.id === id), rec);
    }
    closeModal(); save();
  }
  function deletePerson(id) {
    const p = S.people.find(x => x.id === id);
    if (usedBy(id)) { tell(p.name + ' already has expenses or payments recorded, so they cannot be deleted. Set a "Left on" date instead.'); return; }
    ask('Delete ' + p.name + '?', () => { S.people = S.people.filter(x => x.id !== id); closeModal(); save(); });
  }

  /* ---------- payments / kitty ---------- */
  function openPay(pre) {
    pre = pre || {};
    const opts = sel => personOpts(sel) + kittyOpt(sel);
    showModal(`<div class="sh-h"><b>Record a payment</b><button class="x" data-a="close" aria-label="Close">✕</button></div>
      <div class="sh-b">
        <p class="hint" style="margin-top:0">Use this when someone pays someone back, puts money into the kitty, or takes money out of it.</p>
        <div class="grid2">
          <label class="f">From<select id="s-from">${opts(pre.from)}</select></label>
          <label class="f">To<select id="s-to">${opts(pre.to)}</select></label>
          <label class="f">Amount (₹)<input type="number" inputmode="decimal" step="0.01" min="0" id="s-amt" value="${pre.amount ? (pre.amount / 100).toFixed(2) : ''}"></label>
          <label class="f">Date<input type="date" id="s-date" value="${todayStr()}"></label>
          <label class="f span2">Note (optional)<input type="text" id="s-note" placeholder="e.g. UPI, cash"></label>
        </div><div id="ferr"></div>
      </div>
      <div class="sh-f"><div class="grow"></div><button class="btn pri" data-a="savepay">Save payment</button></div>`);
    if (!pre.to) { const t = $('#s-to'); if (t && t.options.length > 1) t.selectedIndex = 1; }
  }
  function savePay() {
    const err = m => { $('#ferr').innerHTML = `<div class="err">${esc(m)}</div>`; };
    const from = $('#s-from').value, to = $('#s-to').value, amount = parseFloat($('#s-amt').value);
    if (from === to) return err('From and To must be different.');
    if (!(amount > 0)) return err('Enter an amount.');
    S.settlements.push({ id: uid(), from, to, amount, date: $('#s-date').value || todayStr(), note: $('#s-note').value.trim() });
    closeModal(); save(); toast('Payment recorded');
  }

  /* ---------- refunds ---------- */
  const refundBase = (e, withoutId) => Object.assign({}, e, { refunds: (e.refunds || []).filter(x => x.id !== withoutId) });
  function openRefund(expId, refundId) {
    const e = S.expenses.find(x => x.id === expId);
    if (!e) return;
    const old = refundId ? (e.refunds || []).find(x => x.id === refundId) : null;
    const base = C.expenseShares(refundBase(e, refundId), S.people);
    rdraft = { expId, refundId: old ? old.id : null, room: base.amount };
    const mode = old && old.mode === 'sel' ? 'sel' : 'all';
    const sel = mode === 'sel' ? (old.sel || []) : [];
    const holders = S.people.filter(p => base.shares[p.id] > 0);
    const to = old ? (old.to || e.payer) : e.payer;
    const radio = (val, label) => `<label class="chip ${mode === val ? 'on' : ''}"><input type="radio" name="r-mode" value="${val}" ${mode === val ? 'checked' : ''}>${label}</label>`;
    showModal(`<div class="sh-h"><b>${old ? 'Edit refund' : 'Refund'} · ${esc(e.desc)}</b><button class="x" data-a="close" aria-label="Close">✕</button></div>
      <div class="sh-b" id="rf">
        <p class="hint" style="margin-top:0">Paid ${inr(base.gross)}. Up to ${inr(base.amount)} can still be refunded.</p>
        <div class="grid2">
          <label class="f">Refund amount (₹)<input type="number" inputmode="decimal" step="0.01" min="0" id="r-amt" value="${old ? esc(old.amount) : ''}"></label>
          <label class="f">Date<input type="date" id="r-date" value="${esc((old && old.date) || todayStr())}"></label>
          <div class="span2"><button class="btn sm" type="button" data-a="fullrefund">Refund everything left (${inr(base.amount)})</button></div>
          <label class="f span2">The money came back to<select id="r-to">${personOpts(to)}${kittyOpt(to)}</select></label>
        </div>
        <h4>Whose share does it reduce?</h4>
        <div class="radio">${radio('all', 'Everyone, in proportion')}${radio('sel', 'Only some people')}</div>
        <div id="rsel" class="chips" style="${mode === 'sel' ? '' : 'display:none'}">${holders.map(p => `<label class="chip ${sel.indexOf(p.id) >= 0 ? 'on' : ''}"><input type="checkbox" data-rsel="${p.id}" ${sel.indexOf(p.id) >= 0 ? 'checked' : ''}>${esc(p.name)}</label>`).join('')}</div>
        <label class="f" style="margin-top:8px">Note (optional)<input type="text" id="r-note" value="${esc((old && old.note) || '')}" placeholder="e.g. cancelled two rooms"></label>
        <div id="rprev"></div><div id="ferr"></div>
      </div>
      <div class="sh-f">${old ? '<button class="btn danger sm" data-a="delrefund">Delete refund</button>' : ''}<div class="grow"></div><button class="btn pri" data-a="saverefund">Save refund</button></div>`, true);
    refreshRefund();
  }
  function readRefund() {
    const mode = (document.querySelector('input[name=r-mode]:checked') || {}).value === 'sel' ? 'sel' : 'all';
    return {
      id: rdraft.refundId || uid(), amount: parseFloat($('#r-amt').value) || 0, date: $('#r-date').value || todayStr(), to: $('#r-to').value, mode,
      sel: mode === 'sel' ? Array.from(document.querySelectorAll('input[data-rsel]:checked')).map(x => x.dataset.rsel) : [], note: $('#r-note').value.trim()
    };
  }
  function refundCheck(e, rf) {
    const baseExp = refundBase(e, rdraft.refundId);
    const before = C.expenseShares(baseExp, S.people);
    const after = C.expenseShares(Object.assign({}, baseExp, { refunds: baseExp.refunds.concat([rf]) }), S.people);
    return { before, after, errs: after.errors.filter(x => before.errors.indexOf(x) < 0) };
  }
  function refreshRefund() {
    if (!rdraft || !$('#rprev')) return;
    const e = S.expenses.find(x => x.id === rdraft.expId);
    if (!e) return;
    const rf = readRefund();
    $('#rsel').style.display = rf.mode === 'sel' ? '' : 'none';
    if (!(rf.amount > 0)) { $('#rprev').innerHTML = '<div class="hint">Enter the refund amount to see whose share it reduces.</div>'; return; }
    const c = refundCheck(e, rf);
    const chips = S.people.map(p => [p, (c.before.shares[p.id] || 0) - (c.after.shares[p.id] || 0)]).filter(x => x[1] > 0)
      .map(x => `<span class="chip s">${esc(x[0].name)} −${inr(x[1])}</span>`).join('');
    $('#rprev').innerHTML = `<h4>Shares reduced</h4>${chips ? `<div class="chips">${chips}</div>` : ''}` +
      (c.errs.length ? `<div class="err">${c.errs.map(esc).join('<br>')}</div>` : `<div class="hint">The expense will then cost ${inr(c.after.amount)}.</div>`);
  }
  function saveRefund() {
    const e = S.expenses.find(x => x.id === rdraft.expId);
    if (!e) return closeModal();
    const rf = readRefund();
    const fail = m => { $('#ferr').innerHTML = `<div class="err">${esc(m)}</div>`; };
    if (!(rf.amount > 0)) return fail('Enter the refund amount.');
    if (rf.mode === 'sel' && !rf.sel.length) return fail('Tick at least one person, or choose "Everyone, in proportion".');
    const c = refundCheck(e, rf);
    if (c.errs.length) return fail(c.errs.join(' '));
    const list = e.refunds || [];
    const i = list.findIndex(x => x.id === rf.id);
    if (i >= 0) list[i] = rf; else list.push(rf);
    e.refunds = list;
    expanded.add(e.id);
    closeModal(); save(); toast('Refund recorded');
  }
  function deleteRefund() {
    const eid = rdraft.expId, rid = rdraft.refundId;
    const e = S.expenses.find(x => x.id === eid);
    if (!e) return;
    ask('Delete this refund? The expense goes back to its earlier cost.', () => {
      e.refunds = (e.refunds || []).filter(x => x.id !== rid);
      closeModal(); save(); toast('Refund deleted');
    });
  }
  function restorePre() {
    let j = null;
    try {
      j = JSON.parse(store.get(PRE_KEY));
      if (!j || !Array.isArray(j.people) || !Array.isArray(j.expenses)) throw new Error('bad');
    } catch (err) { toast('Could not read the safety copy'); return; }
    ask('Replace what is on this device now with the copy from before the update (' + j.expenses.length + ' expenses)? Anything added since then will be lost.',
      () => { S = hydrate(j); persist(); view = 'expenses'; render(); toast('Recovered'); });
  }

  /* ---------- export / import / share ---------- */
  function download(name, text, type) {
    if (HOST) { HOST.command({ t: 'export', name, text }); toast('Saved in Files › Scriptable › TripSplit › exports'); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  }
  function summaryText() {
    let t = `*${S.trip.name}* – settle-up\nTotal spent: ${inr(L.total)}\n`;
    t += L.transfers.length ? '\nTo settle:\n' + L.transfers.map(x => `• ${pname(x.from)} → ${pname(x.to)}: ${inr(x.amount)}`).join('\n') : '\nEveryone is settled ✓';
    return t;
  }
  function copyText(txt) {
    if (HOST) { HOST.command({ t: 'copy', text: txt }); toast('Copied'); return; }
    const fallback = () => { const ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); toast('Copied'); } catch (e) { prompt('Copy this text:', txt); } ta.remove(); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(() => toast('Copied'), fallback); else fallback();
  }

  /* ---------- actions ---------- */
  const A = {
    tab: t => { view = t.dataset.v; window.scrollTo(0, 0); render(); },
    gopeople: () => { view = 'people'; render(); },
    newexp: () => { if (!S.people.length) { toast('Add people first'); view = 'people'; render(); return; } openEditor(null); },
    editexp: t => openEditor(S.expenses.find(e => e.id === t.dataset.id)),
    dupexp: t => openEditor(S.expenses.find(e => e.id === t.dataset.id), true),
    delexp: t => { const e = S.expenses.find(x => x.id === t.dataset.id); if (e) ask('Delete "' + e.desc + '"?', () => { S.expenses = S.expenses.filter(x => x.id !== e.id); save(); toast('Deleted'); }); },
    toggle: t => { const id = t.dataset.id; if (expanded.has(id)) expanded.delete(id); else expanded.add(id); refreshList(); },
    newrefund: t => openRefund(t.dataset.id, null),
    editrefund: t => openRefund(t.dataset.id, t.dataset.rid),
    fullrefund: () => { if (rdraft) { $('#r-amt').value = (rdraft.room / 100).toFixed(2); refreshRefund(); } },
    saverefund: () => saveRefund(),
    delrefund: () => deleteRefund(),
    restorepre: () => restorePre(),
    reloadapp: () => location.reload(),
    close: () => closeModal(),
    additem: () => { draft.items.push(newItem()); rerenderForm(); },
    delitem: t => { draft.items.splice(+t.dataset.i, 1); rerenderForm(); },
    template: () => {
      const blank = draft.items.every(i => !C.P(i.amount));
      if (blank) draft.items = [];
      draft.items.push(newItem('all', 'Shared & veg dishes'), newItem('nonveg', 'Non-veg dishes'), newItem('drink', 'Drinks'));
      if (draft.category === S.categories[0] || !draft.category) draft.category = S.categories.indexOf('Food') >= 0 ? 'Food' : draft.category;
      rerenderForm();
    },
    saveexp: () => saveExpense(),
    newperson: () => openPerson(null),
    editperson: t => openPerson(t.dataset.id),
    saveperson: t => savePerson(t.dataset.id || null),
    delperson: t => deletePerson(t.dataset.id),
    markpaid: t => openPay({ from: t.dataset.from, to: t.dataset.to, amount: +t.dataset.amt }),
    newpay: () => { if (S.people.length < 1) return toast('Add people first'); openPay({}); },
    savepay: () => savePay(),
    delpay: t => { const id = t.dataset.id; ask('Delete this recorded payment?', () => { S.settlements = S.settlements.filter(s => s.id !== id); save(); }); },
    addcat: () => { const el = $('#newcat'), v = el.value.trim(); if (!v) return; if (S.categories.some(c => c.toLowerCase() === v.toLowerCase())) return toast('That category exists'); S.categories.push(v); save(); },
    delcat: t => { const c = t.dataset.cat; ask('Remove category "' + c + '"? Existing expenses keep it.', () => { S.categories = S.categories.filter(x => x !== c); delete S.budgets[c]; save(); }); },
    exportjson: () => { download('trip-split-backup-' + todayStr() + '.json', JSON.stringify(S, null, 1), 'application/json'); S.changes = 0; S.lastBackup = new Date().toISOString(); persist(); render(); if (!HOST) toast('Backup downloaded'); },
    importjson: () => { $('#importfile').click(); },
    exportcsv: () => download('trip-expenses-' + todayStr() + '.csv', C.toCSV(S, L), 'text/csv;charset=utf-8'),
    copysummary: () => copyText(summaryText()),
    wasummary: () => { if (HOST) HOST.command({ t: 'open', url: 'whatsapp://send?text=' + encodeURIComponent(summaryText()) }); else window.open('https://wa.me/?text=' + encodeURIComponent(summaryText()), '_blank', 'noopener'); },
    reset: () => ask('Erase ALL trip data on this device?', () => ask('Really erase everything? This cannot be undone unless you have a backup.', () => {
      try { store.remove(KEY); } catch (e) { /* ignore */ }
      S = defaults(); view = 'expenses'; persist(); render(); toast('All data erased');
    }))
  };

  document.addEventListener('click', ev => {
    const t = ev.target.closest('[data-a]');
    if (!t) return;
    const f = A[t.dataset.a];
    if (f) f(t, ev);
  });

  // expense-editor bindings
  const modal = $('#modal');
  modal.addEventListener('input', e => {
    if (rdraft) { if (e.target.closest('#rf')) refreshRefund(); return; }
    if (!draft) return;
    const t = e.target;
    if (t.matches('input[type=text],input[type=number],textarea')) { apply(t); refreshPreview(); }
  });
  modal.addEventListener('change', e => {
    const t = e.target;
    if (t.type === 'radio') { document.querySelectorAll('input[name="' + t.name + '"]').forEach(r => r.closest('.chip').classList.toggle('on', r.checked)); if (rdraft) refreshRefund(); return; }
    if (rdraft) { if (t.type === 'checkbox') t.closest('.chip').classList.toggle('on', t.checked); refreshRefund(); return; }
    if (!draft) return;
    if (t.matches('select,input[type=checkbox],input[type=date]')) { apply(t); rerenderForm(); }
  });

  // list filters & settings
  document.addEventListener('input', e => { if (e.target.id === 'q') { filt.q = e.target.value; refreshList(); } });
  document.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'fcat') { filt.cat = t.value; refreshList(); }
    else if (t.id === 'fpay') { filt.payer = t.value; refreshList(); }
    else if (t.dataset && t.dataset.s) {
      if (t.dataset.s === 'tripname') S.trip.name = t.value.trim() || 'My Trip';
      else if (t.dataset.s === 'tripbudget') S.trip.budget = t.value;
      else if (t.dataset.s === 'catbudget') { if (t.value) S.budgets[t.dataset.cat] = t.value; else delete S.budgets[t.dataset.cat]; }
      saveQuiet();
    }
  });
  $('#importfile').addEventListener('change', e => {
    const f = e.target.files[0];
    if (!f) return;
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const j = JSON.parse(rd.result);
        if (!j || j.v !== 1 || !Array.isArray(j.people) || !Array.isArray(j.expenses)) throw new Error('bad');
        ask('Replace everything on this device with the backup (' + j.expenses.length + ' expenses, ' + j.people.length + ' people)?',
          () => { S = hydrate(j); persist(); view = 'expenses'; render(); toast('Backup restored'); });
      } catch (err) { toast('That file is not a Trip Split backup'); }
    };
    rd.readAsText(f);
    e.target.value = '';
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#modal').classList.contains('open') && !draft) closeModal(); });

  /* ---------- start ---------- */
  render();
  if (HOST) {
    window.__tsAck = t => { savedAt = t; $('#hdr').innerHTML = headerHTML(); };   // the host confirms each save
    // Links cannot navigate inside the host's web view: hand them to the host to open.
    document.addEventListener('click', ev => {
      const a = ev.target.closest('a[href]');
      if (a) { ev.preventDefault(); HOST.command({ t: 'open', url: a.href }); }
    });
  }
  if (!HOST && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if (!HOST && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    // When a newer version takes over, offer a reload instead of yanking the page (an open form would be lost).
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !updateReady) { updateReady = true; $('#hdr').innerHTML = headerHTML(); } });
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
