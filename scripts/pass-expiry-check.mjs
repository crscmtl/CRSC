/*
 * A season pass that has run out must read as run out.
 *
 * The club sells a pass per season. The fall one ran to 26 December and a
 * new winter one goes on sale in January, so on the first Saturday back
 * nobody should hold a pass. Every list already behaves that way: seats
 * stop being held and the fee stops being covered, because all of that
 * asks playerPass for a given night.
 *
 * The exec's own pass button did not ask. It read the pass with no date,
 * so last season's pass still looked live and an exec could not tell who
 * had paid for the new one. The temptation is to delete the old passes —
 * which would take the coverage off every night they already paid for,
 * turning a settled autumn back into money owed.
 *
 * So: expired reads as expired, and the nights it covered stay covered.
 */
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';

const KEY = 'crsc-demo-v7';
const LAST_FALL = '2026-12-05';   // the pass covered this one
const PASS_UNTIL = '2026-12-26';
const WINTER = '2027-01-09';      // the first Saturday of the new season

const su = (id, evId, name, order) => ({
  id, listId: evId + '-v1', name, email: 'theo@x.com', phone: '', insta: '', photo: '',
  deviceId: 'dTheo', method: 'etransfer', paid: false, checkedIn: false,
  team: null, order, createdAt: order, viaPass: true,
});
const mkEvent = (id, date) => ({
  id, title: 'S', date, status: 'open', location: 'X',
  sessions: [{ id: 's1', label: '5:30 - 7:30 PM' }],
  lists: [{ id: id + '-v1', sessionId: 's1', sport: 'volleyball', label: 'Advanced', cap: 20, level: 20, priceE: 8, priceC: 10, teamCount: 0 }],
  bundles: [], createdAt: 1,
});

const fixture = {
  settings: { signupOpenDaysBefore: 400, seasonEnd: '2027-05-29' },
  removals: [], payments: [], log: [], refunds: [],
  players: {
    dTheo: {
      deviceId: 'dTheo', name: 'Theo Gob', email: 'theo@x.com',
      battlePass: '4h', passUntil: PASS_UNTIL,
      passLists: [{ sport: 'volleyball', sessionId: 's1', label: 'Advanced' }],
    },
    // Somebody whose pass ran out a season ago, so the expired wording is
    // exercised whatever day of the year this check runs.
    dOld: {
      deviceId: 'dOld', name: 'Last Year', email: 'lastyear@x.com',
      battlePass: '2h', passUntil: '2026-01-31', passLists: [],
    },
  },
  events: [mkEvent('fall', LAST_FALL), mkEvent('winter', WINTER)],
  signups: {
    fall: [
      su('su-fall', 'fall', 'Theo Gob', 1),
      { ...su('su-old', 'fall', 'Last Year', 2), email: 'lastyear@x.com', deviceId: 'dOld', viaPass: false },
    ],
    winter: [],
  },
};

const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const pg = await b.newPage();
const errs = []; pg.on('pageerror', e => errs.push(e.message));
await pg.route('**/firebase-config.js', r => r.fulfill({ contentType: 'application/javascript', body: 'window.FIREBASE_CONFIG=null;window.MAILER=null;' }));
await pg.addInitScript(({ KEY, fixture }) => {
  if (!localStorage.getItem(KEY)) localStorage.setItem(KEY, JSON.stringify(fixture));
  localStorage.setItem('crsc-device-id', 'dExec');
  localStorage.setItem('crsc-profile', JSON.stringify({ name: 'Juan', email: 'juan@x.com', deviceId: 'dExec' }));
  sessionStorage.setItem('crsc-exec', '1');
}, { KEY, fixture });

const fail = [];

/* ---- 1. The autumn night the pass paid for stays paid for. */
await pg.goto('http://localhost:8099/#/event/fall', { waitUntil: 'networkidle' });
await pg.waitForTimeout(1500);
const fallRow = await pg.evaluate(() => {
  const r = document.querySelector('[data-signup="su-fall"]');
  return r ? r.textContent.replace(/\s+/g, ' ').trim() : '';
});
const stillCovered = /4H|pass/i.test(fallRow) && !/unpaid/i.test(fallRow);
console.log('the last fall Saturday, which the pass covered:');
console.log('    row reads      :', JSON.stringify(fallRow));
console.log('    still covered  :', stillCovered);
if (!stillCovered) fail.push('the night the pass paid for no longer reads as covered');

/* ---- 2. On the first winter Saturday the pass holds nothing. */
await pg.goto('http://localhost:8099/#/event/winter', { waitUntil: 'networkidle' });
await pg.waitForTimeout(1600);
const seated = await pg.evaluate(KEY => {
  const db = JSON.parse(localStorage.getItem(KEY));
  return (db.signups.winter || []).map(s => s.name);
}, KEY);
console.log('the first winter Saturday:');
console.log('    seats held by the old pass :', seated.length ? seated.join(', ') : '(none)');
if (seated.length) fail.push('an expired pass still held ' + seated.length + ' spot(s) in the new season');

/* ---- 3. And the exec sheet says the pass has run out, rather than
 *         showing it as though they had paid for the new season. */
await pg.goto('http://localhost:8099/#/event/fall', { waitUntil: 'networkidle' });
await pg.waitForTimeout(1400);
await pg.evaluate(() => document.querySelector('[data-signup="su-fall"]')?.click());
await pg.waitForTimeout(600);
const btn = await pg.evaluate(() => {
  const el = document.querySelector('#pa-pass');
  return el ? { text: el.textContent.replace(/\s+/g, ' ').trim(), live: el.className.includes('btn-exec') } : null;
});
console.log('what the exec sheet says about the pass, today:');
console.log('   ', btn ? JSON.stringify(btn.text) : '(no button)', btn ? `live=${btn.live}` : '');
if (!btn) fail.push('the pass button is missing');
else {
  // Today is before the pass runs out, so it should still read as live.
  if (!btn.live) fail.push('a pass that has not run out yet reads as expired');
  if (!/4H/i.test(btn.text)) fail.push('the button does not name the pass type');
}

/* ---- 4. And somebody whose pass ran out says so on the same button. */
await pg.evaluate(() => document.querySelector('.modal-overlay [data-close], #pa-done')?.click());
await pg.waitForTimeout(400);
await pg.evaluate(() => document.querySelector('[data-signup="su-old"]')?.click());
await pg.waitForTimeout(600);
const old = await pg.evaluate(() => {
  const el = document.querySelector('#pa-pass');
  return el ? { text: el.textContent.replace(/\s+/g, ' ').trim(), live: el.className.includes('btn-exec') } : null;
});
console.log('a pass that ran out last January:');
console.log('   ', old ? JSON.stringify(old.text) : '(no button)', old ? `live=${old.live}` : '');
if (!old) fail.push('the pass button is missing for the expired holder');
else {
  if (old.live) fail.push('an expired pass still reads as live on the exec sheet');
  if (!/ran out|échue/i.test(old.text)) fail.push('the button does not say the pass ran out: ' + old.text);
  if (!/2H/i.test(old.text)) fail.push('the button does not name which pass ran out');
}

if (errs.length) { console.log('page errors:'); errs.forEach(e => console.log('   ', e)); fail.push(errs.length + ' page error(s)'); }

await b.close();
if (fail.length) {
  console.log('\nFAIL');
  fail.forEach(f => console.log('  -', f));
  process.exit(1);
}
console.log('\nPASS — last season stays paid for, and it holds nothing in the new one.');
