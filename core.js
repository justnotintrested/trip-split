/* Trip Split – core engine. All money is handled in integer paise so shares always add up exactly. */
(function (root) {
  'use strict';

  const P = x => Math.round((parseFloat(x) || 0) * 100); // rupees (string/number) -> paise
  const RULES = [
    ['all', 'Everyone'],
    ['sel', 'Selected people'],
    ['veg', 'Veg people only'],
    ['nonveg', 'Non-veg people only'],
    ['drink', 'Drinkers only'],
    ['nodrink', 'Non-drinkers only'],
    ['custom', 'Custom amounts']
  ];
  const fmt = p => (p / 100).toFixed(2);

  // Split `total` paise across integer weights using the largest-remainder method.
  function allocate(total, weights) {
    const ids = Object.keys(weights);
    let W = 0;
    ids.forEach(id => { W += weights[id]; });
    if (!ids.length || W <= 0) return null;
    const out = {};
    let used = 0;
    const rem = [];
    ids.forEach(id => {
      const n = total * weights[id];
      const f = Math.floor(n / W);
      out[id] = f;
      used += f;
      rem.push([id, n % W]);
    });
    rem.sort((a, b) => b[1] - a[1]);
    for (let i = 0; i < total - used; i++) out[rem[i % rem.length][0]]++;
    return out;
  }

  const present = (p, date) => (!p.from || date >= p.from) && (!p.to || date <= p.to);

  function eligible(rule, item, people, date) {
    if (rule === 'sel') return people.filter(p => (item.sel || []).indexOf(p.id) >= 0);
    const test = {
      all: () => true,
      veg: p => p.diet === 'veg',
      nonveg: p => p.diet === 'nonveg',
      drink: p => !!p.drinks,
      nodrink: p => !p.drinks
    }[rule];
    if (!test) return [];
    return people.filter(p => test(p) && present(p, date));
  }

  const weightOf = p => { const w = parseFloat(p.weight); return Number.isFinite(w) && w >= 0 ? w : 1; };

  function itemShares(item, people, date) {
    const amt = P(item.amount);
    if (item.rule === 'custom') {
      const shares = {};
      let sum = 0;
      Object.keys(item.custom || {}).forEach(id => {
        const v = P(item.custom[id]);
        if (v > 0) { shares[id] = v; sum += v; }
      });
      if (sum !== amt) return { shares, error: 'Custom amounts add up to ₹' + fmt(sum) + ' but the item is ₹' + fmt(amt) };
      return { shares };
    }
    if (amt === 0) return { shares: {} };
    const el = eligible(item.rule, item, people, date);
    if (!el.length) return { shares: {}, error: 'Nobody matches this split rule' };
    const w = {};
    el.forEach(p => { w[p.id] = item.weighted ? Math.round(weightOf(p) * 100) : 1; });
    const shares = allocate(amt, w);
    if (!shares) return { shares: {}, error: 'Total weight is zero' };
    return { shares };
  }

  // Refunds: money that came back for an expense. Each refund reduces people's shares in proportion
  // to what they currently owe on that expense (or only for the selected people), and the person (or
  // kitty) that received the money is debited from "paid" so the books stay balanced.
  function applyRefunds(exp, base, people, errors) {
    const shares = Object.assign({}, base);
    const out = [];
    let refunded = 0;
    const valid = id => id === 'kitty' || people.some(p => p.id === id);
    (exp.refunds || []).forEach((rf, i) => {
      const label = 'Refund ' + (i + 1);
      const amt = P(rf.amount);
      if (amt <= 0) { errors.push(label + ': enter an amount'); return; }
      const w = {};
      let cap = 0;
      const pool = rf.mode === 'sel' ? (rf.sel || []) : Object.keys(shares);
      pool.forEach(id => { if (shares[id] > 0) { w[id] = shares[id]; cap += shares[id]; } });
      if (!cap) { errors.push(label + ': nobody has a share left to refund'); return; }
      if (amt > cap) { errors.push(label + ': ₹' + fmt(amt) + ' is more than the ₹' + fmt(cap) + ' that can still be refunded'); return; }
      const a = allocate(amt, w);
      Object.keys(a).forEach(id => { shares[id] -= a[id]; });
      refunded += amt;
      const to = rf.to || exp.payer;
      if (!valid(to)) errors.push(label + ': the person who received it was removed');
      out.push({ id: rf.id, to, amount: amt });
    });
    return { shares, refunds: out, refunded };
  }

  function expenseShares(exp, people) {
    const errors = [];
    const shares = {};
    let itemsSum = 0;
    (exp.items || []).forEach((it, i) => {
      const r = itemShares(it, people, exp.date);
      if (r.error) errors.push((it.label || 'Item ' + (i + 1)) + ': ' + r.error);
      Object.keys(r.shares).forEach(id => { shares[id] = (shares[id] || 0) + r.shares[id]; });
      itemsSum += P(it.amount);
    });
    const extra = P(exp.extra);
    if (extra > 0) {
      let base = Object.assign({}, shares);
      let ex = Object.keys(base).length ? allocate(extra, base) : null;
      if (!ex) { // nothing to be proportional to -> share equally among people present that day
        const w = {};
        people.filter(p => present(p, exp.date)).forEach(p => { w[p.id] = 1; });
        ex = allocate(extra, w);
      }
      if (!ex) errors.push('Tax/extra charges: nobody to share them');
      else Object.keys(ex).forEach(id => { shares[id] = (shares[id] || 0) + ex[id]; });
    }
    Object.keys(shares).forEach(id => { if (shares[id] <= 0) delete shares[id]; });
    const gross = itemsSum + extra;
    const rr = applyRefunds(exp, shares, people, errors);
    Object.keys(rr.shares).forEach(id => { if (rr.shares[id] <= 0) delete rr.shares[id]; });
    return { shares: rr.shares, amount: gross - rr.refunded, gross, refunded: rr.refunded, refunds: rr.refunds, errors };
  }

  // Greedy settle-up: at most (n-1) payments.
  function transfers(nets) {
    const cr = [], de = [];
    Object.keys(nets).forEach(id => {
      if (nets[id] > 0) cr.push([id, nets[id]]);
      else if (nets[id] < 0) de.push([id, -nets[id]]);
    });
    cr.sort((a, b) => b[1] - a[1]);
    de.sort((a, b) => b[1] - a[1]);
    const out = [];
    let i = 0, j = 0;
    while (i < cr.length && j < de.length) {
      const a = Math.min(cr[i][1], de[j][1]);
      out.push({ from: de[j][0], to: cr[i][0], amount: a });
      cr[i][1] -= a; de[j][1] -= a;
      if (!cr[i][1]) i++;
      if (!de[j][1]) j++;
    }
    return out;
  }

  function compute(state) {
    const people = state.people;
    const results = {}, paid = {}, share = {}, sent = {}, recv = {};
    people.forEach(p => { paid[p.id] = 0; share[p.id] = 0; sent[p.id] = 0; recv[p.id] = 0; });
    let total = 0, kittyPaid = 0, kittyIn = 0, kittyOut = 0, kittyUsed = false, problems = 0, shareSum = 0;

    state.expenses.forEach(e => {
      const r = expenseShares(e, people);
      results[e.id] = r;
      total += r.amount; // what the trip really cost, after refunds
      if (r.errors.length) problems++;
      if (e.payer === 'kitty') { kittyPaid += r.gross; kittyUsed = true; }
      else if (e.payer in paid) paid[e.payer] += r.gross;
      else problems++; // payer no longer exists
      r.refunds.forEach(f => {
        if (f.to === 'kitty') { kittyPaid -= f.amount; kittyUsed = true; }
        else if (f.to in paid) paid[f.to] -= f.amount;
        else problems++; // refund receiver no longer exists
      });
      Object.keys(r.shares).forEach(id => {
        if (id in share) { share[id] += r.shares[id]; shareSum += r.shares[id]; }
      });
    });

    (state.settlements || []).forEach(s => {
      const a = P(s.amount);
      if (s.to === 'kitty') { kittyIn += a; kittyUsed = true; if (s.from in sent) sent[s.from] += a; }
      else if (s.from === 'kitty') { kittyOut += a; kittyUsed = true; if (s.to in recv) recv[s.to] += a; }
      else { if (s.from in sent) sent[s.from] += a; if (s.to in recv) recv[s.to] += a; }
    });

    const net = {};
    people.forEach(p => { net[p.id] = paid[p.id] - share[p.id] + sent[p.id] - recv[p.id]; });
    const kittyBal = kittyIn - kittyPaid - kittyOut;
    const nodes = Object.assign({}, net);
    if (kittyUsed) nodes.kitty = -kittyBal;

    return {
      results, paid, share, sent, recv, net, total,
      kitty: { used: kittyUsed, paid: kittyPaid, in: kittyIn, out: kittyOut, balance: kittyBal },
      transfers: transfers(nodes),
      ok: problems === 0 && shareSum === total
    };
  }

  function summarize(state, ledger) {
    const cat = {}, day = {}, place = {}, payer = {}, mode = {}, matrix = {};
    const add = (m, k, v) => { m[k] = (m[k] || 0) + v; };
    state.expenses.forEach(e => {
      const r = ledger.results[e.id];
      const c = e.category || 'Other';
      add(cat, c, r.amount);
      add(day, e.date, r.amount);
      add(place, (e.place || '').trim() || '—', r.amount);
      add(payer, e.payer, r.amount);
      add(mode, e.mode || 'Other', r.amount);
      Object.keys(r.shares).forEach(id => { matrix[id] = matrix[id] || {}; add(matrix[id], c, r.shares[id]); });
    });
    return { cat, day, place, payer, mode, matrix, total: ledger.total };
  }

  function toCSV(state, ledger) {
    const q = v => {
      let s = String(v == null ? '' : v);
      if (/^[=+\-@]/.test(s)) s = "'" + s;
      return '"' + s.replace(/"/g, '""') + '"';
    };
    const names = state.people.map(p => p.name);
    const rows = [['Date', 'Description', 'Place', 'Category', 'Paid by', 'Paid via', 'Paid (INR)', 'Refunded (INR)', 'Net cost (INR)']
      .concat(names.map(n => 'Share: ' + n)).concat(['Notes'])];
    const nameOf = id => id === 'kitty' ? 'Kitty' : ((state.people.find(p => p.id === id) || {}).name || '(removed)');
    state.expenses.slice().sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0).forEach(e => {
      const r = ledger.results[e.id];
      rows.push([e.date, e.desc, e.place, e.category, nameOf(e.payer), e.mode, fmt(r.gross), fmt(r.refunded), fmt(r.amount)]
        .concat(state.people.map(p => fmt(r.shares[p.id] || 0))).concat([e.note]));
    });
    return '\uFEFF' + rows.map(r => r.map(q).join(',')).join('\r\n');
  }

  const api = { P, RULES, allocate, present, eligible, itemShares, expenseShares, transfers, compute, summarize, toCSV };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Core = api;
})(typeof window !== 'undefined' ? window : globalThis);
