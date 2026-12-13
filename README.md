# Trip Split

A phone-friendly trip expense tracker for one organiser. Log who paid what, split it any way you like, and see exactly who owes whom. Rupees (₹) only. No server, no sign-up: it is a static web page that keeps your data in your own browser and works offline after the first load.

## What it does

- **People**: add anyone at any time. Each person has a veg / non-veg flag, a drinks flag, a share weight (1 adult, 0.5 child, 2 couple), an optional UPI ID, and optional joined / left dates.
- **Expenses**: date, description, category, where it was paid, who paid, how (UPI / cash / card), notes or a receipt link.
- **Flexible splits**, per item: everyone, selected people, veg only, non-veg only, drinkers only, non-drinkers only, or custom amounts. Tick *By weight* to split unevenly by weight.
- **Restaurant bills**: one bill can have several items (shared dishes, non-veg dishes, drinks), plus a tax / service / tip amount shared in proportion to what each person ordered. A one-tap "Restaurant template" sets this up.
- **Refunds**: open an expense and tap **↩ Refund** when money comes back (a cancelled room, a returned item). Partial or full; it reduces everyone's share in proportion, or only the people you tick. Choose who received the money (the payer by default, another person, or the kitty). Edit or delete a refund with ✎. The expense then shows what it really cost.
- **Exact rounding**: money is handled in paise, so shares always add up to the bill to the last paisa.
- **Balances**: paid, share, settled and net for each person, plus a short list of suggested payments to square everyone. "Mark paid" records it, "Pay via UPI" opens your UPI app, and the plan can be shared on WhatsApp.
- **Kitty**: record money put into a common fund, pay expenses from it, and refund what is left.
- **Summary**: totals by category, day, place, payer and payment mode, each person's share by category, plus optional trip and category budgets with warnings.
- **Backup**: download / restore a JSON backup, or export expenses as CSV for Excel.

## Put it on GitHub Pages

1. Create a new repository on GitHub (for example `trip-split`) and push these files to the `main` branch.
2. In the repo: **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `/ (root)` → Save**.
3. After a minute your app is live at `https://<your-username>.github.io/<repo-name>/`.
4. Open that link on your phone and choose **Add to Home screen**.

The repository holds only the app, never your trip data. A public repo does not expose your expenses.

## Your data

Everything is stored in the browser on the device you use (localStorage). That means:

- Use one device and one browser consistently for the whole trip.
- Clearing site data or uninstalling the browser erases it. Use **More → Download backup** regularly. The app reminds you after 10 changes.
- To move to another device: download a backup, open the app there, and use **Restore from backup**.

## iPhone: run it inside the Scriptable app (optional)

The same app also runs inside [Scriptable](https://scriptable.app) (free iPhone app). Data is then kept in a file (`Files > Scriptable > TripSplit > data.json`, iCloud if Scriptable's iCloud is on) instead of the browser, a daily backup is kept, and Scriptable can show a home-screen or lock-screen widget with the total and who owes whom.

1. Publish this repository on GitHub Pages (above). Check that `https://<you>.github.io/<repo>/scriptable/TripSplit.js` opens as text.
2. In Scriptable create a new script and paste the contents of `scriptable/Install Trip Split.js` (edit the address in its first line if your user name or repo differs). Run it once. It installs a script called **Trip Split**.
3. Open **Trip Split** in Scriptable. The menu offers: Open Trip Split, Import a backup file, Preview widget, Update the app.
4. To move a trip over from the browser version: in the browser app use More > Download backup, then in Scriptable choose Import a backup file.
5. Widget: long-press the home screen > + > Scriptable, then edit the widget and choose the script Trip Split.

The browser version and the Scriptable version keep separate data. Use one of them for a trip.

`scriptable/TripSplit.js` is generated: after changing `app.js`, `core.js`, `styles.css` or `index.html`, run `node scriptable/build.js` and commit the result. Phones update with **Update the app** in the menu.

## Updating the app without losing data

Trip data is stored in the browser under the key `tripSplit.v1`, separate from the app files, so publishing a new version never touches it. Rules to keep it that way:

- Never change the storage key or the `v: 1` data format. New fields must be optional.
- The first time a device runs a newer version, the app keeps an untouched copy of the old data (`tripSplit.v1.before-revN`); **More → Recover data from before the update** restores it.
- Saved data that cannot be read is set aside (`tripSplit.v1.unreadable`) instead of being overwritten.
- The service worker (`sw.js`) caches the app files. Bump its `CACHE` name whenever you publish a change so phones pick it up. Phones update in the background: the first open after publishing may still show the old version, the next one shows the new one (newer versions show a "new version is ready" banner).

## Develop

No build step. Open `index.html` in a browser, or serve the folder with any static server.

```
node tests/core.test.js
```

runs the tests for the split and balance engine (`core.js`).
