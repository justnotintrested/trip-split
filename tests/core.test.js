'use strict';
const assert = require('assert');
const C = require('../core.js');

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };
const person = (id, o) => Object.assign({ id, name: id, diet: 'nonveg', drinks: true, weight: 1 }, o || {});
const sum = o => Object.values(o).reduce((a, b) => a + b, 0);

t('allocate always sums exactly', () => {
  for (let total = 0; total < 500; total += 7) {
    const r = C.allocate(total, { a: 100, b: 100, c: 100 });
    assert.strictEqual(sum(r), total);
  }
  assert.deepStrictEqual(C.allocate(100, { a: 1, b: 1, c: 1 }), { a: 34, b: 33, c: 33 });
  assert.strictEqual(C.allocate(100, {}), null);
  assert.strictEqual(C.allocate(100, { a: 0 }), null);
});

t('veg / non-veg / drinks restaurant bill with tax', () => {
  const people = [
    person('a', { diet: 'veg', drinks: false }),
    person('b', { diet: 'nonveg', drinks: true }),
    person('c', { diet: 'nonveg', drinks: true }),
    person('d', { diet: 'veg', drinks: true })
  ];
  const exp = {
    date: '2026-12-10', extra: 90,
    items: [
      { label: 'Shared', amount: 400, rule: 'all' },
      { label: 'Non-veg', amount: 600, rule: 'nonveg' },
      { label: 'Drinks', amount: 300, rule: 'drink' }
    ]
  };
  const r = C.expenseShares(exp, people);
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.amount, 139000);
  assert.strictEqual(sum(r.shares), 139000);
  // a: 100 shared only; b: 100+300+100 ; c same ; d: 100+100
  assert.ok(r.shares.a < r.shares.d && r.shares.d < r.shares.b);
  assert.ok(Math.abs(r.shares.b - r.shares.c) <= 1); // identical people differ by at most 1 paisa (rounding)
});

t('weights and selected people', () => {
  const people = [person('a'), person('b', { weight: 0.5 }), person('c', { weight: 2 })];
  const w = C.itemShares({ amount: 350, rule: 'all', weighted: true }, people, '2026-12-10');
  assert.deepStrictEqual(w.shares, { a: 10000, b: 5000, c: 20000 });
  const s = C.itemShares({ amount: 100, rule: 'sel', sel: ['a', 'c'] }, people, '2026-12-10');
  assert.deepStrictEqual(s.shares, { a: 5000, c: 5000 });
});

t('custom amounts must match the item total', () => {
  const people = [person('a'), person('b')];
  const bad = C.itemShares({ amount: 100, rule: 'custom', custom: { a: '60', b: '30' } }, people, '2026-12-10');
  assert.ok(bad.error);
  const ok = C.itemShares({ amount: 100, rule: 'custom', custom: { a: '60', b: '40' } }, people, '2026-12-10');
  assert.ok(!ok.error);
});

t('no match / zero amount handling', () => {
  const people = [person('a', { diet: 'nonveg' })];
  assert.ok(C.itemShares({ amount: 10, rule: 'veg' }, people, '2026-12-10').error);
  assert.deepStrictEqual(C.itemShares({ amount: 0, rule: 'veg' }, people, '2026-12-10'), { shares: {} });
});

t('attendance dates exclude people who were not there', () => {
  const people = [person('a'), person('b', { from: '2026-12-12' }), person('c', { to: '2026-12-09' })];
  const r = C.itemShares({ amount: 100, rule: 'all' }, people, '2026-12-10');
  assert.deepStrictEqual(Object.keys(r.shares), ['a']);
  const r2 = C.itemShares({ amount: 100, rule: 'all' }, people, '2026-12-12');
  assert.deepStrictEqual(Object.keys(r2.shares).sort(), ['a', 'b']);
});

t('balances, settle-up and settlements', () => {
  const people = [person('a'), person('b'), person('c')];
  const state = {
    people,
    expenses: [
      { id: 'e1', date: '2026-12-10', payer: 'a', items: [{ amount: 300, rule: 'all' }] },
      { id: 'e2', date: '2026-12-10', payer: 'b', items: [{ amount: 90, rule: 'all' }] }
    ],
    settlements: []
  };
  let L = C.compute(state);
  assert.ok(L.ok);
  assert.strictEqual(L.total, 39000);
  assert.strictEqual(L.net.a, 30000 - 13000);
  assert.strictEqual(sum(L.net), 0);
  assert.ok(L.transfers.length <= 2);
  // apply suggested transfers as settlements -> everyone at zero
  state.settlements = L.transfers.map(x => ({ from: x.from, to: x.to, amount: x.amount / 100 }));
  L = C.compute(state);
  assert.deepStrictEqual(Object.values(L.net), [0, 0, 0]);
  assert.strictEqual(L.transfers.length, 0);
});

t('kitty: contributions, kitty-paid expenses and refunds', () => {
  const people = [person('a'), person('b')];
  const state = {
    people,
    expenses: [{ id: 'e1', date: '2026-12-10', payer: 'kitty', items: [{ amount: 800, rule: 'all' }] }],
    settlements: [
      { from: 'a', to: 'kitty', amount: 500 },
      { from: 'b', to: 'kitty', amount: 500 }
    ]
  };
  let L = C.compute(state);
  assert.strictEqual(L.kitty.balance, 20000);
  assert.deepStrictEqual(L.transfers.map(x => [x.from, x.to, x.amount]).sort(), [['kitty', 'a', 10000], ['kitty', 'b', 10000]]);
  state.settlements.push({ from: 'kitty', to: 'a', amount: 100 }, { from: 'kitty', to: 'b', amount: 100 });
  L = C.compute(state);
  assert.strictEqual(L.kitty.balance, 0);
  assert.deepStrictEqual(Object.values(L.net), [0, 0]);
});

t('integrity flag catches a deleted payer', () => {
  const state = { people: [person('a')], expenses: [{ id: 'e', date: '2026-12-10', payer: 'zzz', items: [{ amount: 10, rule: 'all' }] }], settlements: [] };
  assert.strictEqual(C.compute(state).ok, false);
});

t('fuzz: shares sum to bills, nets sum to kitty balance, transfers settle everyone', () => {
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  for (let iter = 0; iter < 300; iter++) {
    const people = [];
    for (let i = 0; i < ri(2, 8); i++) people.push(person('p' + i, { diet: rnd() < 0.4 ? 'veg' : 'nonveg', drinks: rnd() < 0.6, weight: [0.5, 1, 1, 2][ri(0, 3)] }));
    const rules = ['all', 'veg', 'nonveg', 'drink', 'nodrink', 'sel'];
    const expenses = [];
    for (let e = 0; e < ri(1, 12); e++) {
      const items = [];
      for (let k = 0; k < ri(1, 3); k++) {
        const rule = rules[ri(0, rules.length - 1)];
        items.push({ amount: (ri(1, 500000) / 100).toFixed(2), rule, weighted: rnd() < 0.3, sel: people.filter(() => rnd() < 0.5).map(p => p.id) });
      }
      const exp = { id: 'e' + e, date: '2026-12-10', payer: rnd() < 0.2 ? 'kitty' : people[ri(0, people.length - 1)].id, extra: rnd() < 0.5 ? (ri(0, 20000) / 100).toFixed(2) : '', items };
      // keep only expenses that are valid (a rule may match nobody; the app blocks those at save time)
      if (C.expenseShares(exp, people).errors.length === 0) expenses.push(exp);
    }
    const settlements = [];
    if (rnd() < 0.5) settlements.push({ from: people[0].id, to: 'kitty', amount: ri(1, 5000) });
    const state = { people, expenses, settlements };
    const L = C.compute(state);
    assert.ok(L.ok, 'books must balance');
    const netSum = sum(L.net);
    assert.strictEqual(netSum, L.kitty.balance);
    // apply suggested transfers -> all nodes zero
    const nodes = Object.assign({}, L.net);
    if (L.kitty.used) nodes.kitty = -L.kitty.balance;
    L.transfers.forEach(x => { nodes[x.from] += x.amount; nodes[x.to] -= x.amount; });
    Object.values(nodes).forEach(v => assert.strictEqual(v, 0));
    assert.ok(L.transfers.length <= Object.keys(nodes).length - 1 || L.transfers.length === 0);
  }
});

t('summarize and CSV', () => {
  const state = {
    people: [person('a', { name: 'Asha' }), person('b', { name: 'Ben' })],
    expenses: [{ id: 'e1', date: '2026-12-10', desc: '=cmd', place: 'Goa', category: 'Food', payer: 'a', mode: 'UPI', note: 'say "hi"', items: [{ amount: 100, rule: 'all' }] }],
    settlements: []
  };
  const L = C.compute(state);
  const S = C.summarize(state, L);
  assert.strictEqual(S.cat.Food, 10000);
  assert.strictEqual(S.matrix.a.Food, 5000);
  const csv = C.toCSV(state, L);
  assert.ok(csv.includes("\"'=cmd\""));       // formula injection neutralised
  assert.ok(csv.includes('"say ""hi"""'));    // quotes escaped
  assert.ok(csv.includes('Share: Asha'));
});

/* ---------------- refunds ---------------- */
const mk = (people, exp) => ({ people, expenses: [Object.assign({ id: 'e', date: '2026-12-10' }, exp)], settlements: [] });

t('refund: partial refund shrinks shares in proportion; payer keeps only the net cash', () => {
  const people = [person('a'), person('b'), person('c')];
  const exp = { payer: 'a', items: [{ amount: 300, rule: 'all' }], refunds: [{ id: 'r1', amount: 90 }] };
  const r = C.expenseShares(exp, people);
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.gross, 30000);
  assert.strictEqual(r.refunded, 9000);
  assert.strictEqual(r.amount, 21000);
  assert.deepStrictEqual(r.shares, { a: 7000, b: 7000, c: 7000 });
  const L = C.compute(mk(people, exp));
  assert.ok(L.ok);
  assert.strictEqual(L.total, 21000);
  assert.strictEqual(L.paid.a, 21000);        // paid 300, got 90 back
  assert.strictEqual(L.net.a, 14000);
  assert.strictEqual(L.net.b, -7000);
});

t('refund: a full refund cancels the expense completely', () => {
  const people = [person('a'), person('b')];
  const L = C.compute(mk(people, { payer: 'a', items: [{ amount: 500, rule: 'all' }], refunds: [{ id: 'r', amount: 500 }] }));
  assert.ok(L.ok);
  assert.strictEqual(L.total, 0);
  assert.deepStrictEqual(Object.values(L.net), [0, 0]);
  assert.strictEqual(L.transfers.length, 0);
});

t('refund: money can come back to another person or to the kitty', () => {
  const people = [person('a'), person('b'), person('c')];
  // refund landed with b
  let L = C.compute(mk(people, { payer: 'a', items: [{ amount: 300, rule: 'all' }], refunds: [{ id: 'r', amount: 90, to: 'b' }] }));
  assert.ok(L.ok);
  assert.strictEqual(L.net.a, 23000);
  assert.strictEqual(L.net.b, -16000);        // owes his 70 plus the 90 he is holding
  assert.strictEqual(L.net.c, -7000);
  // refund went into the kitty
  L = C.compute(mk(people, { payer: 'a', items: [{ amount: 300, rule: 'all' }], refunds: [{ id: 'r', amount: 90, to: 'kitty' }] }));
  assert.ok(L.ok);
  assert.strictEqual(L.kitty.balance, 9000);
  assert.strictEqual(L.net.a, 23000);
  const nodes = Object.assign({}, L.net, { kitty: -L.kitty.balance });
  L.transfers.forEach(x => { nodes[x.from] += x.amount; nodes[x.to] -= x.amount; });
  Object.values(nodes).forEach(v => assert.strictEqual(v, 0));
  // paid from the kitty, refund back to the kitty (default receiver is the payer)
  L = C.compute(mk(people, { payer: 'kitty', items: [{ amount: 300, rule: 'all' }], refunds: [{ id: 'r', amount: 300 }] }));
  assert.ok(L.ok);
  assert.strictEqual(L.kitty.balance, 0);
});

t('refund: only for selected people (e.g. one person did not go)', () => {
  const people = [person('a'), person('b'), person('c')];
  const exp = { payer: 'a', items: [{ amount: 300, rule: 'all' }], refunds: [{ id: 'r', amount: 60, mode: 'sel', sel: ['b'] }] };
  const r = C.expenseShares(exp, people);
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.shares, { a: 10000, b: 4000, c: 10000 });
  // more than b's share is refused
  const bad = C.expenseShares(Object.assign({}, exp, { refunds: [{ id: 'r', amount: 150, mode: 'sel', sel: ['b'] }] }), people);
  assert.ok(bad.errors.length);
  assert.strictEqual(bad.refunded, 0);
});

t('refund: invalid refunds are flagged and ignored, never silently applied', () => {
  const people = [person('a'), person('b')];
  const over = C.compute(mk(people, { payer: 'a', items: [{ amount: 100, rule: 'all' }], refunds: [{ id: 'r', amount: 150 }] }));
  assert.strictEqual(over.ok, false);
  assert.strictEqual(over.total, 10000);
  const zero = C.expenseShares({ payer: 'a', date: '2026-12-10', items: [{ amount: 100, rule: 'all' }], refunds: [{ id: 'r', amount: 0 }] }, people);
  assert.ok(zero.errors.length);
  const gone = C.compute(mk(people, { payer: 'a', items: [{ amount: 100, rule: 'all' }], refunds: [{ id: 'r', amount: 10, to: 'zzz' }] }));
  assert.strictEqual(gone.ok, false);
});

t('refund: several refunds and awkward rounding stay exact', () => {
  const people = [person('a'), person('b'), person('c')];
  const exp = { payer: 'a', items: [{ amount: 100, rule: 'all' }], refunds: [{ id: '1', amount: 33.33 }, { id: '2', amount: 0.01 }, { id: '3', amount: 10.5 }] };
  const r = C.expenseShares(exp, people);
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.refunded, 3333 + 1 + 1050);
  assert.strictEqual(sum(r.shares), 10000 - r.refunded);
  assert.ok(C.compute(mk(people, exp)).ok);
});

t('refund: expenses saved before refunds existed give identical results', () => {
  const people = [person('a'), person('b', { diet: 'veg' })];
  const old = { payer: 'a', items: [{ amount: 250.5, rule: 'veg' }, { amount: 99, rule: 'all' }], extra: 12 };
  const withEmpty = Object.assign({}, old, { refunds: [] });
  const r1 = C.expenseShares(Object.assign({ date: '2026-12-10' }, old), people);
  const r2 = C.expenseShares(Object.assign({ date: '2026-12-10' }, withEmpty), people);
  assert.deepStrictEqual(r1.shares, r2.shares);
  assert.strictEqual(r1.amount, r2.amount);
  assert.strictEqual(r1.gross, r1.amount);
  assert.strictEqual(r1.refunded, 0);
});

t('fuzz with refunds: books always balance and settle-up clears everyone', () => {
  let seed = 987;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  let refundCount = 0;
  for (let iter = 0; iter < 300; iter++) {
    const people = [];
    for (let i = 0; i < ri(2, 7); i++) people.push(person('p' + i, { diet: rnd() < 0.4 ? 'veg' : 'nonveg', drinks: rnd() < 0.6 }));
    const rules = ['all', 'veg', 'nonveg', 'drink', 'nodrink'];
    const expenses = [];
    for (let e = 0; e < ri(1, 10); e++) {
      const items = [];
      for (let k = 0; k < ri(1, 3); k++) items.push({ amount: (ri(1, 400000) / 100).toFixed(2), rule: rules[ri(0, rules.length - 1)], weighted: rnd() < 0.3 });
      const exp = { id: 'e' + e, date: '2026-12-10', payer: rnd() < 0.2 ? 'kitty' : people[ri(0, people.length - 1)].id, extra: rnd() < 0.4 ? (ri(0, 15000) / 100).toFixed(2) : '', items, refunds: [] };
      const base = C.expenseShares(exp, people);
      if (base.errors.length) continue;
      let left = base.amount;
      for (let k = 0; k < ri(0, 3) && left > 0; k++) {
        const paise = ri(1, left); left -= paise; refundCount++;
        exp.refunds.push({ id: 'r' + k, amount: paise / 100, to: rnd() < 0.3 ? 'kitty' : people[ri(0, people.length - 1)].id });
      }
      expenses.push(exp);
    }
    const L = C.compute({ people, expenses, settlements: rnd() < 0.4 ? [{ from: people[0].id, to: 'kitty', amount: ri(1, 3000) }] : [] });
    assert.ok(L.ok, 'books must balance');
    assert.strictEqual(sum(L.net), L.kitty.balance);
    const nodes = Object.assign({}, L.net);
    if (L.kitty.used) nodes.kitty = -L.kitty.balance;
    L.transfers.forEach(x => { nodes[x.from] += x.amount; nodes[x.to] -= x.amount; });
    Object.values(nodes).forEach(v => assert.strictEqual(v, 0));
  }
  assert.ok(refundCount > 100, 'fuzz should actually exercise refunds');
});

t('CSV shows paid, refunded and net cost', () => {
  const state = mk([person('a', { name: 'Asha' }), person('b', { name: 'Ben' })], { desc: 'Hotel', place: 'Goa', category: 'Stay', payer: 'a', mode: 'UPI', items: [{ amount: 1000, rule: 'all' }], refunds: [{ id: 'r', amount: 400 }] });
  const csv = C.toCSV(state, C.compute(state));
  assert.ok(csv.includes('Refunded (INR)'));
  assert.ok(csv.includes('"1000.00","400.00","600.00"'));
});

console.log('\n' + n + ' test groups passed');
