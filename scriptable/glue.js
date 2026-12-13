// ------------------------------------------------------------------ files
// Everything lives in Scriptable's own folder: Files app > Scriptable > TripSplit
// Special characters are built from code numbers so this file stays plain ASCII.
const RS = String.fromCharCode(0x20B9);      // rupee sign
const ARROW = String.fromCharCode(0x2192);   // right arrow
const DOT = String.fromCharCode(0xB7);       // middle dot
const TICK = String.fromCharCode(0x2713);    // check mark

function pickFM() {
  try {
    const ic = FileManager.iCloud();
    if (ic.isFileStoredIniCloud(module.filename)) return ic;
  } catch (e) { /* iCloud not available: use the local folder */ }
  return FileManager.local();
}
const fm = pickFM();
const DIR = fm.joinPath(fm.documentsDirectory(), 'TripSplit');
const F = {
  data: fm.joinPath(DIR, 'data.json'),
  tmp: fm.joinPath(DIR, 'data.json.tmp'),
  prev: fm.joinPath(DIR, 'data.prev.json'),
  backups: fm.joinPath(DIR, 'backups'),
  exports: fm.joinPath(DIR, 'exports')
};

function two(n) { return (n < 10 ? '0' : '') + n; }
function stampNow() { const d = new Date(); return d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds()); }
function dayNow() { const d = new Date(); return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()); }
function clock() { const d = new Date(); return two(d.getHours()) + ':' + two(d.getMinutes()); }
function sleep(ms) { return new Promise(function (resolve) { Timer.schedule(ms, false, resolve); }); }

function ensureDirs() {
  [DIR, F.backups, F.exports].forEach(function (d) { if (!fm.fileExists(d)) fm.createDirectory(d, true); });
}
async function readText(path) {
  if (!fm.fileExists(path)) return null;
  try { if (fm.isFileStoredIniCloud(path) && !fm.isFileDownloaded(path)) await fm.downloadFileFromiCloud(path); } catch (e) { /* read anyway */ }
  return fm.readString(path);
}
// Returns the parsed trip data, or null when the text is not a Trip Split save.
function parseTrip(text) {
  try {
    const j = JSON.parse(text);
    if (j && j.v === 1 && Array.isArray(j.people) && Array.isArray(j.expenses)) return j;
  } catch (e) { /* not valid */ }
  return null;
}
function describe(j) { return j.expenses.length + ' expenses, ' + j.people.length + ' people'; }

// Write to a temporary file, then swap it in, so a crash mid-write cannot leave half a file.
function atomicWrite(path, text) {
  const tmp = path + '.tmp';
  try {
    fm.writeString(tmp, text);
    if (fm.fileExists(path)) fm.remove(path);
    fm.move(tmp, path);
  } catch (e) {
    fm.writeString(path, text);
    try { if (fm.fileExists(tmp)) fm.remove(tmp); } catch (e2) { /* ignore */ }
  }
}

// Keep the state as it was when the app was opened, plus one backup per day (the last 14 days).
function snapshot(raw) {
  try {
    fm.writeString(F.prev, raw);
    const today = fm.joinPath(F.backups, 'data-' + dayNow() + '.json');
    if (!fm.fileExists(today)) fm.writeString(today, raw);
    const old = fm.listContents(F.backups).filter(function (n) { return /^data-\d{4}-\d{2}-\d{2}\.json$/.test(n); }).sort();
    while (old.length > 14) fm.remove(fm.joinPath(F.backups, old.shift()));
  } catch (e) { console.error('snapshot: ' + e); }
}

// Opening: returns { raw, notice }. raw is the saved data (or null for a brand new trip).
async function loadData() {
  ensureDirs();
  let notice = '';
  const main = await readText(F.data);
  if (main !== null && parseTrip(main)) { snapshot(main); return { raw: main, notice: notice }; }

  // The file is missing or unreadable. Look for an interrupted save, then the previous copy.
  const pending = await readText(F.tmp);
  if (main !== null) {
    const aside = fm.joinPath(DIR, 'data.unreadable-' + stampNow() + '.json');
    fm.writeString(aside, main);
    notice = 'Your data file could not be read. A copy was kept as ' + aside.split('/').pop() + '. ';
  }
  if (pending !== null && parseTrip(pending)) {
    atomicWrite(F.data, pending);
    return { raw: pending, notice: notice + 'Recovered from an interrupted save.' };
  }
  const prev = await readText(F.prev);
  if (prev !== null && parseTrip(prev)) {
    atomicWrite(F.data, prev);
    return { raw: prev, notice: notice + 'Restored from the previous copy.' };
  }
  if (main !== null) return { raw: null, notice: notice + 'Starting empty. Use "Import a backup file" if you have a backup.' };
  return { raw: null, notice: notice };
}

// Saving: text is the new data, or null when the page erased everything. Returns true when written.
function writeData(text) {
  ensureDirs();
  if (text === null) return false;
  const next = parseTrip(text);
  if (!next) return false;
  // Never silently lose a trip: when a non-empty trip becomes empty, keep the old one aside first.
  try {
    if (fm.fileExists(F.data)) {
      const cur = parseTrip(fm.readString(F.data));
      if (cur && (cur.people.length + cur.expenses.length) > 0 && (next.people.length + next.expenses.length) === 0) {
        fm.writeString(fm.joinPath(DIR, 'data.erased-' + stampNow() + '.json'), JSON.stringify(cur));
      }
    }
  } catch (e) { /* best effort */ }
  atomicWrite(F.data, text);
  return true;
}

// ------------------------------------------------------------------ the app screen
// The calculation engine is only needed by the widget, so it is built on first use: a problem there can never stop the app screen.
let coreCache = null;
function getCore() {
  if (!coreCache) {
    const m = { exports: {} };
    (new Function('module', 'exports', CORE_SRC))(m, m.exports);
    coreCache = m.exports;
  }
  return coreCache;
}

function hostScript(raw) {
  const store = raw ? { 'tripSplit.v1': raw } : {};
  const json = JSON.stringify(store).replace(/</g, '\\u003c');   // data must never be able to close the script tag
  // Errors inside the page are collected and also drawn on the screen, so a failure is never just a black screen.
  const errors = 'window.__tsErrors=[];function tsShow(m){window.__tsErrors.push(m);try{var d=document.createElement("pre");' +
    'd.style.cssText="position:fixed;left:8px;right:8px;top:8px;z-index:99;background:#fee;color:#900;padding:8px;font:12px monospace;white-space:pre-wrap;border-radius:8px";' +
    'd.textContent="Trip Split error: "+m;(document.body||document.documentElement).appendChild(d);}catch(x){}}' +
    'window.addEventListener("error",function(e){tsShow((e.message||"error")+" ("+String(e.filename||"").split("/").pop()+":"+e.lineno+")");});' +
    'window.addEventListener("unhandledrejection",function(e){tsShow("promise: "+(e.reason&&e.reason.message||e.reason));});';
  return errors + 'window.__TS_HOST=(function(){var h={store:' + json + ',seq:0,sent:0,latest:undefined,cmds:[],waiter:null};' +
    'function poke(){if(h.waiter){var w=h.waiter;h.waiter=null;w();}}' +
    'h.changed=function(v){h.latest=v;h.seq++;poke();};' +
    'h.command=function(c){h.cmds.push(c);h.seq++;poke();};' +
    'h.take=function(){h.sent=h.seq;var m={seq:h.seq,cmds:h.cmds};if(h.latest!==undefined){m.data=h.latest;}h.cmds=[];return JSON.stringify(m);};' +
    'h.wait=function(done){if(h.sent!==h.seq){done(h.take());}else{h.waiter=function(){done(h.take());};}};' +
    'return h;})();';
}
function buildHTML(raw) {
  const host = hostScript(raw);
  return PAGE_SRC.replace('/*__HOST__*/', function () { return host; });
}

const POLL_MS = 1500;   // while the screen is open, check for changes this often
const FINAL_JS = 'window.__TS_HOST.take();';
const PROBE_JS = 'JSON.stringify({errs:window.__tsErrors||[],alive:!!document.querySelector("#hdr h1"),state:document.readyState,w:window.innerWidth,h:window.innerHeight,kids:document.body?document.body.children.length:-1,len:document.documentElement.outerHTML.length})';

async function runCommand(c) {
  try {
    if (c.t === 'copy') {
      Pasteboard.copyString(String(c.text));
    } else if (c.t === 'export') {
      ensureDirs();
      const name = String(c.name).replace(/[^A-Za-z0-9._-]/g, '_');
      fm.writeString(fm.joinPath(F.exports, name), String(c.text));
    } else if (c.t === 'open') {
      const u = String(c.url);
      if (/^(https?|whatsapp|upi|tel|mailto):/i.test(u)) Safari.open(u);
    }
  } catch (e) { console.error('command ' + c.t + ': ' + e); }
}

async function handleMessage(wv, text, ctx) {
  let m = null;
  try { m = JSON.parse(text); } catch (e) { return; }
  if (m.data !== undefined && m.data !== ctx.written) {
    if (writeData(m.data)) {
      ctx.written = m.data;
      if (wv) {
        const stamp = clock();
        try { await Promise.race([wv.evaluateJavaScript('window.__tsAck&&window.__tsAck(' + JSON.stringify(stamp) + ')', false), sleep(1500)]); } catch (e) { /* ignore */ }
      }
    }
  }
  const cmds = m.cmds || [];
  for (let i = 0; i < cmds.length; i++) await runCommand(cmds[i]);
}

async function info(title, message) {
  const a = new Alert();
  a.title = title;
  a.message = message || '';
  a.addAction('OK');
  await a.presentAlert();
}

async function openTracker() {
  const state = await loadData();
  if (state.notice) await info('Trip Split', state.notice);
  const wv = new WebView();
  await wv.loadHTML(buildHTML(state.raw));
  const ctx = { written: state.raw, report: null };
  let busy = false;
  let ticks = 0;
  // While the screen is open, look at it regularly and write any change to the file straight away.
  const timer = Timer.schedule(POLL_MS, true, async function () {
    if (busy) return;
    busy = true;
    try {
      ticks++;
      if (ticks === 1) {
        try { ctx.report = JSON.parse(await wv.evaluateJavaScript(PROBE_JS, false)); } catch (e) { ctx.report = { errs: ['could not look inside the page: ' + e] }; }
      }
      const last = await wv.evaluateJavaScript(FINAL_JS, false);
      if (typeof last === 'string') await handleMessage(wv, last, ctx);
    } catch (e) { console.error('live save: ' + e); }
    busy = false;
  });
  await wv.present(true);
  timer.invalidate();
  // Final save when the screen is closed, so nothing is lost even if saving while open did not work.
  try {
    const last = await wv.evaluateJavaScript(FINAL_JS, false);
    if (typeof last === 'string') await handleMessage(null, last, ctx);
  } catch (e) { console.error('final save: ' + e); }
  // If the screen had trouble, say what was seen, so it can be fixed instead of leaving a mystery.
  const r = ctx.report;
  if (r && ((r.errs && r.errs.length) || r.alive === false)) {
    await info('Trip Split screen problem', (r.errs && r.errs.length ? r.errs.join('\n') + '\n' : '') + JSON.stringify(r));
  }
}

// A plain page with no app code, to check that Scriptable can show web pages on this phone at all.
async function testScreen() {
  const wv = new WebView();
  await wv.loadHTML('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="font:20px -apple-system,sans-serif;padding:24px;background:#ffffff;color:#000000"><h1>Screen test</h1>' +
    '<p>If you can read this, Scriptable can show web pages.</p><p id="t">JavaScript is off.</p>' +
    '<script>document.getElementById("t").textContent="JavaScript works. Screen "+window.innerWidth+" x "+window.innerHeight;</script></body></html>');
  await wv.present(true);
}

// ------------------------------------------------------------------ import / update
async function importBackup() {
  let picked = null;
  try { picked = await DocumentPicker.open(['public.json', 'public.text', 'public.plain-text']); } catch (e) { return; }
  if (!picked || !picked.length) return;
  const text = FileManager.local().readString(picked[0]);
  const backup = parseTrip(text);
  if (!backup) { await info('Not a Trip Split backup', 'That file could not be read as a Trip Split backup. Use a file made with "Download backup" or "Save a backup copy".'); return; }
  ensureDirs();
  const now = await readText(F.data);
  const cur = now !== null ? parseTrip(now) : null;
  const a = new Alert();
  a.title = 'Replace your trip data?';
  a.message = 'Backup file: ' + describe(backup) + '.\n' + (cur ? 'On this iPhone now: ' + describe(cur) + '.\nYour current data is kept as a backup file first.' : 'Nothing is saved on this iPhone yet.');
  a.addDestructiveAction('Replace');
  a.addCancelAction('Cancel');
  const choice = await a.presentAlert();
  if (choice !== 0) return;
  if (now !== null) fm.writeString(fm.joinPath(DIR, 'data.before-import-' + stampNow() + '.json'), now);
  atomicWrite(F.data, text);
  await info('Imported', 'Your backup is in place. Choose "Open Trip Split" to continue.');
}

async function updateApp() {
  try {
    const req = new Request(UPDATE_URL + '?t=' + Date.now());
    const code = await req.loadString();
    if (req.response && req.response.statusCode !== 200) throw new Error('server answered ' + req.response.statusCode);
    if (code.indexOf('Trip Split for Scriptable') < 0 || code.length < 20000) throw new Error('unexpected download');
    const m = code.match(/const VERSION = '([^']+)'/);
    fm.writeString(module.filename, code);
    await info('Updated', 'Now on version ' + (m ? m[1] : '?') + '. Run Trip Split again to use it.');
  } catch (e) {
    await info('Could not update', String(e.message || e) + '\nYour data was not touched.');
  }
}

// ------------------------------------------------------------------ widget
function money(p) {
  const neg = p < 0;
  p = Math.abs(p);
  const whole = String(Math.floor(p / 100));
  const cents = p % 100;
  let s = whole;
  if (whole.length > 3) {
    const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    s = rest + ',' + whole.slice(-3);
  }
  return (neg ? '-' : '') + RS + s + (cents ? '.' + (cents < 10 ? '0' : '') + cents : '');
}
function shortMoney(p) {
  const r = Math.abs(p) / 100;
  if (r >= 100000) return RS + (r / 100000).toFixed(r >= 1000000 ? 0 : 1).replace(/\.0$/, '') + 'L';
  if (r >= 1000) return RS + (r / 1000).toFixed(r >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return RS + Math.round(r);
}

async function buildWidget(family) {
  const raw = await readText(F.data);
  const trip = raw !== null ? parseTrip(raw) : null;
  const w = new ListWidget();
  w.url = 'scriptable:///run/' + encodeURIComponent(Script.name()) + '?action=open';
  w.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);
  const bg = Color.dynamic(new Color('#ffffff'), new Color('#16201d'));
  const ink = Color.dynamic(new Color('#18201d'), new Color('#e8efeb'));
  const dim = Color.dynamic(new Color('#65726c'), new Color('#9aa8a1'));
  const accent = Color.dynamic(new Color('#0f766e'), new Color('#2dd4bf'));
  w.backgroundColor = bg;
  const add = function (text, size, bold, color, lines) {
    const t = w.addText(text);
    t.font = bold ? Font.boldSystemFont(size) : Font.systemFont(size);
    t.textColor = color;
    t.lineLimit = lines || 1;
    t.minimumScaleFactor = 0.6;
    return t;
  };
  if (!trip) {
    add('Trip Split', 14, true, accent);
    add('Open the app to start your trip.', 12, false, dim, 3);
    return w;
  }
  const L = getCore().compute(trip);
  const nameOf = function (id) {
    if (id === 'kitty') return 'Kitty';
    const p = trip.people.find(function (x) { return x.id === id; });
    return p ? p.name : '?';
  };
  const lines = L.transfers.map(function (x) { return nameOf(x.from) + ' ' + ARROW + ' ' + nameOf(x.to) + '  ' + money(x.amount); });
  const tripName = (trip.trip && trip.trip.name) || 'Trip';
  const fam = family || 'medium';

  if (fam === 'accessoryInline') {
    add(money(L.total) + (lines.length ? ' ' + DOT + ' ' + lines.length + ' to settle' : ' ' + DOT + ' settled'), 12, false, ink);
    return w;
  }
  if (fam === 'accessoryCircular') {
    add(shortMoney(L.total), 16, true, ink).centerAlignText();
    return w;
  }
  if (fam === 'accessoryRectangular') {
    add(tripName, 12, true, ink);
    add(money(L.total) + ' spent', 12, false, ink);
    add(lines.length ? lines[0] : 'All settled ' + TICK, 11, false, ink);
    return w;
  }
  const max = fam === 'small' ? 2 : fam === 'large' ? 9 : 4;
  add(tripName, 12, true, accent);
  add(money(L.total), fam === 'small' ? 24 : 28, true, ink);
  add('spent so far', 11, false, dim);
  w.addSpacer(6);
  if (!lines.length) {
    add(trip.expenses.length ? 'All settled ' + TICK : 'No expenses yet', 13, true, ink);
  } else {
    lines.slice(0, max).forEach(function (t) { add(t, fam === 'small' ? 11 : 13, false, ink); });
    if (lines.length > max) add('+' + (lines.length - max) + ' more', 11, false, dim);
  }
  w.addSpacer();
  return w;
}

// ------------------------------------------------------------------ start
async function showMenu() {
  const a = new Alert();
  a.title = 'Trip Split';
  a.message = 'Version ' + VERSION + '\nData: Files app > Scriptable > TripSplit';
  a.addAction('Open Trip Split');
  a.addAction('Import a backup file');
  a.addAction('Preview widget');
  a.addAction('Update the app');
  a.addAction('Test the screen (troubleshooting)');
  a.addCancelAction('Close');
  const i = await a.presentSheet();
  if (i === 0) await openTracker();
  else if (i === 1) await importBackup();
  else if (i === 2) { const w = await buildWidget('medium'); await w.presentMedium(); }
  else if (i === 3) await updateApp();
  else if (i === 4) await testScreen();
}

async function main() {
  if (config.runsInWidget) {
    let w;
    try {
      w = await buildWidget(config.widgetFamily);
    } catch (e) {
      w = new ListWidget();
      const t = w.addText('Trip Split widget problem: ' + String((e && e.message) || e));
      t.font = Font.systemFont(11);
      t.minimumScaleFactor = 0.5;
    }
    Script.setWidget(w);
    Script.complete();
    return;
  }
  const q = args.queryParameters || {};
  if (q.action === 'open') { await openTracker(); return; }
  await showMenu();
}
await main();
