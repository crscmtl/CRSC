/*
 * What the exec home screen loads before anybody asks it to.
 *
 * It used to open a listener on every past Saturday's sign-ups, every
 * single load. Ten finished Saturdays in December was about a thousand
 * documents; by the end of May, with the winter season in the calendar,
 * it would have been nearer three thousand — for a screen that shows a
 * row of totals per night and a refund count.
 *
 * The cost of opening the app has to stay flat as the season grows, and
 * nothing an exec can see may change: the older weeks still have to be
 * reachable, with their real totals, and the ledger still has to add up.
 *
 * A loaded week shows its player count; one that has not been fetched
 * says so. Counting those rows is the honest measure of what the screen
 * asked for, and it is also exactly what an exec sees.
 */
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';

const KEY = 'crsc-demo-v7';
const PER_NIGHT = 20;
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const mk = (id, date) => ({
  id, title: 'S', date, status: 'open', location: 'X',
  sessions: [{ id: 's1', label: '5:30 - 7:30 PM' }],
  lists: [{ id: id + '-v1', sessionId: 's1', sport: 'volleyball', label: 'Advanced', cap: 30, level: 20, priceE: 8, priceC: 10, teamCount: 0 }],
  bundles: [], createdAt: 1,
});
const person = (evId, n) => ({
  id: `${evId}-su${n}`, listId: evId + '-v1', name: `Player ${n}`,
  email: `p${n}@x.com`, phone: '', insta: '', photo: '', deviceId: 'd' + n,
  method: 'etransfer', paid: n % 2 === 0, checkedIn: false, team: null,
  order: n, createdAt: n,
});

/* A season of finished Saturdays, plus the one coming up. */
function build(pastWeeks) {
  const events = [], signups = {};
  const lastSat = new Date();
  lastSat.setDate(lastSat.getDate() - ((lastSat.getDay() + 1) % 7) - 1);
  for (let i = pastWeeks; i >= 1; i--) {
    const d = new Date(lastSat);
    d.setDate(d.getDate() - (i - 1) * 7);
    const id = 'past' + i;
    events.push(mk(id, iso(d)));
    signups[id] = Array.from({ length: PER_NIGHT }, (_, n) => person(id, n));
  }
  const next = new Date(lastSat);
  next.setDate(next.getDate() + 7);
  events.push(mk('soon', iso(next)));
  signups.soon = Array.from({ length: PER_NIGHT }, (_, n) => person('soon', n));
  return {
    // Make the demo store behave like the real one: a night's sign-ups
    // are readable only once something asks for that night.
    settings: { signupOpenDaysBefore: 6, __lazySignups: true },
    removals: [], payments: [], log: [], refunds: [], players: {},
    events, signups,
  };
}

const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const fail = [];

async function openHome(pastWeeks) {
  const fixture = build(pastWeeks);
  const pg = await browser.newPage();
  const errs = []; pg.on('pageerror', e => errs.push(e.message));
  await pg.route('**/firebase-config.js', r => r.fulfill({ contentType: 'application/javascript', body: 'window.FIREBASE_CONFIG=null;window.MAILER=null;' }));
  await pg.addInitScript(({ KEY, fixture }) => {
    if (!localStorage.getItem(KEY)) localStorage.setItem(KEY, JSON.stringify(fixture));
    localStorage.setItem('crsc-device-id', 'dExec');
    localStorage.setItem('crsc-profile', JSON.stringify({ name: 'Juan', email: 'juan@x.com', deviceId: 'dExec' }));
    sessionStorage.setItem('crsc-exec', '1');
  }, { KEY, fixture });
  await pg.goto('http://localhost:8099/#/', { waitUntil: 'networkidle' });
  await pg.waitForTimeout(1700);
  return { pg, errs };
}

const rowState = pg => pg.evaluate(() => {
  const rows = [...document.querySelectorAll('.record-row')];
  return {
    rows: rows.length,
    loaded: rows.filter(r => /\d+\s+player/i.test(r.textContent)).length,
    deferred: rows.filter(r => /tap to open|toucher/i.test(r.textContent)).length,
    loading: rows.filter(r => /loading|chargement/i.test(r.textContent)).length,
  };
});

/* ---- 1. A short season and a long one must cost the same to open. */
const shortRun = await openHome(5);
const s = await rowState(shortRun.pg);
const longRun = await openHome(28);
const l = await rowState(longRun.pg);
console.log('finished Saturdays whose sign-ups the home screen fetched:');
console.log(`    5-week season  : ${s.loaded} of ${s.rows} rows  (${s.loaded * PER_NIGHT} sign-ups)`);
console.log(`    28-week season : ${l.loaded} of ${l.rows} rows  (${l.loaded * PER_NIGHT} sign-ups)`);
if (l.loaded > s.loaded + 1) fail.push(`a longer season costs more to open: ${s.loaded} -> ${l.loaded} nights`);
if (l.loaded > 8) fail.push(`${l.loaded} nights of sign-ups fetched on one home screen is too many`);
if (l.rows !== 28) fail.push(`every finished Saturday should still be listed; found ${l.rows} of 28`);
if (!l.deferred) fail.push('nothing was deferred, so nothing was saved');
if (l.loading) fail.push(`${l.loading} row(s) claim to be loading when nothing is fetching them`);

/* ---- 2. The older weeks are one tap away, with their real totals. */
const pg = longRun.pg;
await pg.evaluate(() => document.querySelector('#btn-load-weeks')?.click());
await pg.waitForTimeout(3000);
const after = await rowState(pg);
console.log('after asking for the earlier weeks:');
console.log(`    ${after.loaded} of ${after.rows} rows show their totals, ${after.deferred + after.loading} still waiting`);
if (after.deferred + after.loading) fail.push(`${after.deferred + after.loading} week(s) never arrived`);
if (after.loaded !== after.rows) fail.push('some weeks came back without their totals');

/* ---- 3. The money has to be the same money. Every night here has ten
 * of its twenty players unpaid at 8$, so the season owes a known sum. */
const expected = 28 * (PER_NIGHT / 2) * 8;
await pg.evaluate(() => document.querySelector('#btn-ledger')?.click());
await pg.waitForTimeout(2500);
const ledger = await pg.evaluate(() => {
  const ov = document.querySelector('.modal-overlay');
  if (!ov) return null;
  const nums = (ov.textContent.match(/(\d[\d\s,.]*)\s*\$/g) || [])
    .map(x => parseFloat(x.replace(/[^\d.]/g, '')) || 0);
  return { max: nums.length ? Math.max(...nums) : 0, people: ov.querySelectorAll('.owe-row, .ledger-row, .summary-row').length };
});
console.log('the season ledger:');
console.log(`    largest figure on it : ${ledger ? ledger.max : '(no ledger)'}$   expected total ${expected}$`);
if (!ledger) fail.push('the season ledger did not open');
else if (ledger.max < expected) {
  fail.push(`the ledger totals ${ledger.max}$ against ${expected}$ owed — weeks are missing from it`);
}

const errs = [...shortRun.errs, ...longRun.errs];
if (errs.length) { console.log('page errors:'); errs.forEach(e => console.log('   ', e)); fail.push(errs.length + ' page error(s)'); }

await browser.close();
if (fail.length) {
  console.log('\nFAIL');
  fail.forEach(f => console.log('  -', f));
  process.exit(1);
}
console.log('\nPASS — opening the app costs the same in May as in December, and the season still adds up.');
