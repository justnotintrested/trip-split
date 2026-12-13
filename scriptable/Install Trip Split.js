// Run this ONCE in Scriptable. It downloads Trip Split from your GitHub page into Scriptable.
const URL_OF_APP = 'https://justnotintrested.github.io/trip-split/scriptable/TripSplit.js';

async function say(title, message) {
  const a = new Alert();
  a.title = title;
  a.message = message;
  a.addAction('OK');
  await a.presentAlert();
}

try {
  const req = new Request(URL_OF_APP + '?t=' + Date.now());
  const code = await req.loadString();
  if (req.response.statusCode !== 200) throw new Error('GitHub answered ' + req.response.statusCode + '. Has the update been published yet?');
  if (code.indexOf('Trip Split for Scriptable') < 0) throw new Error('The download was not the Trip Split script.');
  let fm = FileManager.local();
  try { const ic = FileManager.iCloud(); if (ic.isFileStoredIniCloud(module.filename)) fm = ic; } catch (e) { /* use local */ }
  fm.writeString(fm.joinPath(fm.documentsDirectory(), 'Trip Split.js'), code);
  await say('Installed', 'Trip Split is now in your Scriptable scripts. Go back to the script list and open it.');
} catch (e) {
  await say('Could not install', String(e.message || e));
}
